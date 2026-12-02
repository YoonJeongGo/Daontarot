import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createHarness, digest, readPrivateJson } from "./isolated-harness.mjs";

const kinds = ["return", "flash_trial"];
const localTime = (iso) =>
  new Date(new Date(iso).getTime() + 9 * 3600000).toISOString().slice(0, 16);
const capture = (request) => ({
  url: request.url(),
  body: request.postData(),
  headers: Object.fromEntries(
    Object.entries(request.headers()).filter(([key]) =>
      ["content-type", "x-tsr-redirect", "x-tsr-serverfn"].includes(key.toLowerCase()),
    ),
  ),
});

// Keep timestamp comparison inside PostgreSQL: JS Date truncates its microseconds.
export async function nextScheduledCounselorAlertRun(sql, firstRunId) {
  const [next] = await sql`
    SELECT r.id,r.started_at::text AS started_at_exact,r.finished_at::text AS finished_at_exact,
      r.processed,r.delivered,r.failed,d.jobid::text AS cron_job_id,d.runid::text AS cron_run_id,
      d.start_time::text AS cron_started_at_exact,d.end_time::text AS cron_finished_at_exact
    FROM private.counselor_alert_runs r
    JOIN cron.job j ON j.jobname='daon-counselor-alerts-v1'
    JOIN cron.job_run_details d ON d.jobid=j.jobid AND d.status='succeeded'
      AND d.start_time<=r.started_at AND d.end_time>=r.finished_at
    WHERE r.id<>${firstRunId}::uuid AND r.started_at>(
      SELECT started_at FROM private.counselor_alert_runs WHERE id=${firstRunId}::uuid
    ) AND r.finished_at IS NOT NULL AND r.failed=0
    ORDER BY r.started_at,d.runid LIMIT 1`;
  return next;
}

/** Executed by root only: actual local Auth/application UI, real vacation gate, and
 * naturally scheduled pg_cron. No direct DB writes, provider calls, clock changes, or fixtures. */
export async function runCounselorSubscriptions(h) {
  const { ensure, expect, ok, rpc, step, visit } = h;
  const fixture = readPrivateJson(h.config.subscriptionFixtureFile);
  ensure(
    fixture.schemaVersion === 1 &&
      fixture.projectId === h.target.projectId &&
      fixture.syntheticOnly === true &&
      fixture.ownedNewFixture === true &&
      fixture.newProfileConfirmed === true &&
      fixture.ownerRole === "assigned_counselor",
    "OWNED_SUBSCRIPTION_FIXTURE_REQUIRED",
  );
  ensure(
    /^[0-9a-f-]{36}$/.test(fixture.counselorId) &&
      /^\d{4}-\d{2}-\d{2}$/.test(fixture.bookingProbe?.bookingDate) &&
      /^\d{2}:\d{2}$/.test(fixture.bookingProbe?.bookingTime) &&
      fixture.bookingProbe?.durationMin === 30,
    "OWNED_FUTURE_SLOT_REQUIRED",
  );
  const cid = fixture.counselorId,
    owner = fixture.ownerRole,
    customer = "customer_a";
  const statePath = path.join(
    h.config.outputDirectory,
    "counselor-subscription-owned-flow.local-secret.json",
  );
  const initialState = !fs.existsSync(statePath);
  const state = initialState
    ? {
        schemaVersion: 1,
        projectId: h.target.projectId,
        counselorId: cid,
        syntheticOnly: true,
        marker: "합성 관심 알림 " + h.runId.slice(0, 19),
        records: {},
        completed: false,
      }
    : readPrivateJson(statePath);
  ensure(
    state.schemaVersion === 1 &&
      state.projectId === h.target.projectId &&
      state.counselorId === cid &&
      state.syntheticOnly === true,
    "SUBSCRIPTION_STATE_MISMATCH",
  );
  const probeAt = new Date(
    `${fixture.bookingProbe.bookingDate}T${fixture.bookingProbe.bookingTime}:00+09:00`,
  ).getTime();
  const startsAt = new Date(probeAt - 60000).toISOString(),
    endsAt = new Date(probeAt + 60000).toISOString();
  for (const kind of kinds) {
    state.records[kind] ??= {
      id: null,
      title: state.marker + " " + kind,
      kind,
      startsAt,
      endsAt,
      capture: null,
      published: false,
    };
    if (!state.records[kind].id) {
      state.records[kind].startsAt = startsAt;
      state.records[kind].endsAt = endsAt;
    } else
      ensure(
        state.records[kind].startsAt === startsAt && state.records[kind].endsAt === endsAt,
        "OWNED_EVENT_TIMES_MUST_NOT_BE_REPLACED",
      );
  }
  const saveState = () =>
    fs.writeFileSync(statePath, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
  saveState();
  const proof = (h.proof.counselorSubscriptions = {
    originalRequirementIds: ["CM-0081-02", "CM-0075-03"],
    initialState,
    counselorId: cid,
    actualVacationDomain: true,
    flashSalesDomain: "NOT_IMPLEMENTED",
    trialFlashOnly: true,
    externalDeliveries: 0,
    providerCalls: 0,
    newAccounts: 0,
    createdProfilesByHarness: 0,
    directDatabaseWrites: 0,
    clockChanged: false,
    notRun: [],
    applicationRequests: [],
    layout: [],
    reusedRecords: [],
    physicalDevice: "NOT_RUN",
  });
  const notRun = (scenario, reason) => proof.notRun.push({ scenario, status: "NOT_RUN", reason });
  const blocked = (code) => {
    throw Object.assign(new Error(code), { safeCode: code, blocked: true });
  };
  const appRequest = (request) =>
    request.method() === "POST" &&
    new URL(request.url()).origin === h.target.appOrigin &&
    new URL(request.url()).pathname.startsWith("/_server");
  const strictReject = (result, code) =>
    ensure(
      !result.ok &&
        ![401, 429].includes(result.status) &&
        (result.data?.message === code || result.data?.code === code),
      "EXACT_DOMAIN_DENIAL_REQUIRED_" + code,
    );
  const getRows = async () =>
    await h.handle.sql`SELECT id,to_jsonb(b) data FROM public.bookings b ORDER BY id`;
  const originalBookings = await getRows();
  const originalAvailability = digest(
    (
      await h.handle
        .sql`SELECT COALESCE(jsonb_agg(to_jsonb(a) ORDER BY id),'[]'::jsonb) data FROM public.tarotist_availability a`
    )[0].data,
  );
  let setupReady = false;
  const needSetup = () => {
    if (!setupReady) blocked("SUBSCRIPTION_PREFLIGHT_INCOMPLETE");
  };
  const subs = async (role) =>
    ok(
      await rpc(role, "counselor_subscription_list", { _counselor_id: cid }),
      "SUBSCRIPTIONS_READ_REQUIRED",
    );
  const currentSub = async (role, kind) =>
    (await subs(role)).items.find((item) => item.kind === kind) ?? { revision: 0, active: false };
  const managed = async () =>
    ok(await rpc(owner, "counselor_alert_management"), "ALERT_MANAGER_REQUIRED");
  const eventRow = async (kind) =>
    (await managed()).items.find((item) => item.id === state.records[kind].id);
  const expectUnavailableView = async (event) => {
    await h.fresh(customer, "unavailable_subscription_event_view");
    const page = await visit(customer, "/counselor-events/" + event.id);
    await expect(page.getByRole("alert")).toContainText("지금 볼 수 없는 알림이에요.");
    await expect(page.getByTestId("counselor-event-detail")).toHaveCount(0);
    await expect(page.getByRole("link", { name: "예약 시간 보기", exact: true })).toHaveCount(0);
    ensure(
      !(await page.locator("body").innerText()).includes(event.title),
      "UNAVAILABLE_TARGET_MUST_NOT_LEAK_TITLE",
    );
  };
  const row = (page, id) => page.locator(`[data-testid="managed-alert"][data-event-id="${id}"]`);
  const subRow = (page, kind) => page.getByTestId(`subscription-${cid}-${kind}`);
  const notifications = async (kind) =>
    await h.handle
      .sql`SELECT id,user_id,read_at,created_at,event_key,destination FROM public.notifications WHERE event_key=${"counselor-alert:" + state.records[kind].id} ORDER BY user_id`;
  const slots = async () =>
    ok(
      await rpc(customer, "get_available_booking_slots", {
        _tarotist_id: cid,
        _booking_date: fixture.bookingProbe.bookingDate,
        _duration_min: 30,
      }),
      "ACTUAL_SLOT_READ_REQUIRED",
    );
  const targetSlot = async () =>
    (await slots()).find(
      (slot) => String(slot.time).slice(0, 5) === fixture.bookingProbe.bookingTime,
    );
  async function toggle(role, kind, active) {
    const current = await currentSub(role, kind);
    if (current.active === active) return null;
    const page = await visit(role, "/counselors/" + cid);
    await expect(subRow(page, kind)).toBeVisible();
    const pending = page.waitForRequest(
      (request) =>
        appRequest(request) &&
        request.postData()?.includes(cid) &&
        request.postData()?.includes('"active"') &&
        request.postData()?.includes(kind),
    );
    await subRow(page, kind)
      .getByRole("button", { name: active ? "알림 신청" : "알림 해제", exact: true })
      .click();
    const request = await pending,
      response = await request.response();
    ensure(response?.ok(), "ACTUAL_SUBSCRIPTION_SAVE_FAILED");
    await response.finished();
    await expect(subRow(page, kind).getByTestId("subscription-state")).toHaveText(
      active ? "신청 중" : "신청 안 함",
    );
    ensure((await currentSub(role, kind)).active === active, "SUBSCRIPTION_UI_DB_MISMATCH");
    proof.applicationRequests.push({
      action: active ? "subscribe" : "unsubscribe",
      role,
      kind,
      status: response.status(),
    });
    return capture(request);
  }
  async function replay(role, request, expectedMessage) {
    ensure(
      request &&
        new URL(request.url).origin === h.target.appOrigin &&
        new URL(request.url).pathname.startsWith("/_server"),
      "OWNED_APPLICATION_CAPTURE_REQUIRED",
    );
    await h.fresh(role, "subscription_application_permission_check");
    const response = await fetch(request.url, {
      method: "POST",
      headers: { ...request.headers, authorization: "Bearer " + h.sessions.get(role).token },
      body: request.body,
      redirect: "error",
      signal: AbortSignal.timeout(20000),
    });
    h.proof.applicationRequests++;
    const body = await response.text();
    ensure(
      ![401, 429].includes(response.status) && body.includes(expectedMessage),
      "APPLICATION_PERMISSION_DOMAIN_REQUIRED",
    );
    return response.status;
  }

  await step(
    "subscriptions_preflight_actual_time_new_profile_slot_and_private_cron",
    owner,
    async () => {
      const [profile] = await h.handle
        .sql`SELECT user_id,is_active FROM public.tarotists WHERE id=${cid}`;
      ensure(
        profile?.user_id === h.actorId(owner) && profile.is_active,
        "OWNED_SYNTHETIC_PROFILE_IDENTITY_MISMATCH",
      );
      const [time] = await h.handle.sql`SELECT now() server_time`;
      proof.serverTime = time.server_time;
      ensure(
        originalBookings.every((item) => item.data.tarotist_id !== cid),
        "NEW_PROFILE_MUST_HAVE_NO_EXISTING_BOOKINGS",
      );
      const jobs = await h.handle
        .sql`SELECT jobid,schedule,command,username,active FROM cron.job WHERE jobname='daon-counselor-alerts-v1'`;
      ensure(
        jobs.length === 1 &&
          jobs[0].active &&
          jobs[0].schedule === "* * * * *" &&
          jobs[0].command === "SELECT private.dispatch_counselor_alerts();",
        "EXACT_LOCAL_CRON_REGISTRATION_REQUIRED",
      );
      proof.schedulerRegistration = { ...jobs[0], executionProof: false };
      if (kinds.some((kind) => !state.records[kind].id)) {
        ensure(
          new Date(startsAt).getTime() - new Date(time.server_time).getTime() >= 90000,
          "FUTURE_PROBE_REQUIRED",
        );
        ensure(
          new Date(endsAt).getTime() - new Date(time.server_time).getTime() <= 9 * 60000,
          "BOUNDED_NATURAL_WAIT_REQUIRED",
        );
        const target = await targetSlot();
        ensure(
          target?.available && !target.past && !target.booked,
          "ACTUAL_OPEN_BASELINE_SLOT_REQUIRED",
        );
        proof.slotBeforePublication = {
          time: fixture.bookingProbe.bookingTime,
          available: target.available,
          past: target.past,
          booked: target.booked,
        };
      } else proof.reusedRecords = kinds.map((kind) => ({ kind, id: state.records[kind].id }));
      setupReady = true;
    },
  );
  if (state.completed) {
    await step(
      "subscriptions_completed_owned_flow_rechecked_without_fabricating_new_delivery",
      customer,
      async () => {
        for (const kind of kinds) {
          ensure((await notifications(kind)).length === 1, "OWNED_DELIVERY_DEDUPE_CHANGED");
          ensure(!(await currentSub(customer, kind)).active, "OWNED_SUBSCRIPTION_CLEANUP_CHANGED");
          strictReject(
            await rpc(customer, "counselor_alert_get", { _id: state.records[kind].id }),
            "ALERT_UNAVAILABLE",
          );
          await expectUnavailableView(state.records[kind]);
        }
      },
    );
    notRun(
      "fresh_scheduled_delivery",
      "This owned flow already completed. Existing events and prior delivery are reused; no new event or fresh scheduler success is claimed.",
    );
    return proof;
  }
  await step(
    "subscriptions_actual_manager_UI_creates_two_drafts_without_publication",
    owner,
    async () => {
      needSetup();
      for (const kind of kinds) {
        const record = state.records[kind];
        if (record.id) {
          ensure(await eventRow(kind), "OWNED_EVENT_MISSING");
          continue;
        }
        const page = await visit(owner, "/counselor-alerts"),
          form = page.getByTestId("alert-editor");
        await form.getByRole("combobox", { name: "선생님", exact: true }).selectOption(cid);
        await form.getByRole("combobox", { name: "종류", exact: true }).selectOption(kind);
        await form.getByLabel("제목", { exact: true }).fill(record.title);
        await form.getByLabel("시작", { exact: true }).fill(localTime(record.startsAt));
        await form.getByLabel("종료", { exact: true }).fill(localTime(record.endsAt));
        await expect(form.getByLabel("합성 시험 일정", { exact: true })).toBeChecked();
        const pending = page.waitForRequest(
          (request) => appRequest(request) && request.postData()?.includes(record.title),
        );
        await form.getByRole("button", { name: "일정 저장", exact: true }).click();
        const request = await pending,
          response = await request.response();
        ensure(response?.ok(), "ACTUAL_MANAGER_SAVE_FAILED");
        await response.finished();
        const found = (await managed()).items.filter(
          (item) => item.title === record.title && item.counselorId === cid,
        );
        ensure(
          found.length === 1 && found[0].isTest && !found[0].published,
          "OWNED_DRAFT_NOT_SAVED_ONCE",
        );
        record.id = found[0].id;
        record.capture = capture(request);
        saveState();
        await expect(row(page, record.id)).toContainText("미게시");
        strictReject(
          await rpc(customer, "counselor_alert_get", { _id: record.id }),
          "ALERT_UNAVAILABLE",
        );
        await expectUnavailableView(record);
        proof.applicationRequests.push({
          action: "draft",
          kind,
          status: response.status(),
          eventId: record.id,
        });
      }
    },
  );
  await step(
    "subscriptions_explicit_consent_revoke_restore_CAS_and_owner_isolation",
    customer,
    async () => {
      needSetup();
      for (const kind of kinds) await toggle(customer, kind, true);
      await toggle("customer_b", "return", true);
      await toggle("customer_b", "return", false);
      const before = await currentSub(customer, "return");
      const attempts = await Promise.all([
        rpc(customer, "counselor_subscription_set", {
          _counselor_id: cid,
          _kind: "return",
          _active: false,
          _revision: before.revision,
          _request_id: randomUUID(),
        }),
        rpc(customer, "counselor_subscription_set", {
          _counselor_id: cid,
          _kind: "return",
          _active: false,
          _revision: before.revision,
          _request_id: randomUUID(),
        }),
      ]);
      ensure(
        attempts.filter((result) => result.ok).length === 1,
        "SUBSCRIPTION_CAS_NOT_SERIALIZED",
      );
      strictReject(
        attempts.find((result) => !result.ok),
        "ALERT_CONFLICT",
      );
      await toggle(customer, "return", true);
      for (const role of ["admin", "ops_viewer", "unrelated_counselor"])
        ensure((await subs(role)).items.length === 0, "OTHER_OWNER_SUBSCRIPTIONS_EXPOSED");
      const forged = await rpc("customer_b", "counselor_subscription_set", {
        _owner_id: h.actorId(customer),
        _counselor_id: cid,
        _kind: "return",
        _active: false,
        _revision: before.revision,
        _request_id: randomUUID(),
      });
      strictReject(forged, "PGRST202");
      const page = await visit(customer, "/subscriptions");
      for (const kind of kinds) await expect(subRow(page, kind)).toContainText("신청 중");
      await page.reload({ waitUntil: "domcontentloaded" });
      for (const kind of kinds) await expect(subRow(page, kind)).toContainText("신청 중");
      await h.login(customer, h.sessions.get(customer));
      await visit(customer, "/subscriptions");
      for (const kind of kinds) await expect(subRow(page, kind)).toContainText("신청 중");
    },
  );
  await step(
    "subscriptions_manager_permissions_publication_and_actual_vacation_slot_gate",
    owner,
    async () => {
      needSetup();
      for (const role of ["customer_a", "customer_b", "unrelated_counselor", "ops_viewer"]) {
        const v = await eventRow("return");
        ensure(v, "OWNED_VACATION_DRAFT_REQUIRED");
        strictReject(
          await rpc(role, "counselor_alert_publish", {
            _id: v.id,
            _publish: true,
            _revision: v.revision,
            _request_id: randomUUID(),
          }),
          "ALERT_FORBIDDEN",
        );
        await replay(role, state.records.return.capture, "이 작업을 할 권한이 없어요.");
      }
      for (const kind of kinds) {
        const v = await eventRow(kind);
        ensure(v, "OWNED_EVENT_REQUIRED");
        if (!v.published) {
          const page = await visit(owner, "/counselor-alerts"),
            target = row(page, v.id);
          await target.getByRole("checkbox").check();
          const pending = page.waitForRequest(
            (request) =>
              appRequest(request) &&
              request.postData()?.includes(v.id) &&
              request.postData()?.includes('"publish"'),
          );
          await target.getByRole("button", { name: "게시", exact: true }).click();
          const request = await pending,
            response = await request.response();
          ensure(response?.ok(), "ACTUAL_PUBLICATION_FAILED");
          await response.finished();
          await expect(target).toContainText("게시 중");
          state.records[kind].published = true;
          saveState();
        }
        ensure(
          ok(await rpc(customer, "counselor_alert_get", { _id: v.id }), "PUBLISHED_TARGET_READ")
            .event.published,
          "PUBLISHED_TARGET_NOT_VISIBLE",
        );
      }
      const gated = await targetSlot();
      ensure(!gated || !gated.available, "VACATION_DID_NOT_BLOCK_ACTUAL_BOOKING_SLOT");
      const [clock] = await h.handle.sql`SELECT now() server_time`;
      ensure(
        new Date(clock.server_time).getTime() < new Date(endsAt).getTime(),
        "VACATION_ALREADY_ENDED_BEFORE_GATE_CHECK",
      );
      proof.slotDuringVacation = {
        time: fixture.bookingProbe.bookingTime,
        rowReturned: !!gated,
        available: gated?.available ?? false,
      };
      const page = await visit(customer, "/counselors/" + cid);
      await expect(
        page.getByTestId("counselor-upcoming-alert").filter({ hasText: "휴가 일정" }),
      ).toHaveCount(1);
    },
  );
  await step(
    "subscriptions_actual_account_switch_and_other_tab_logout_mask_old_choices",
    customer,
    async () => {
      needSetup();
      const session = h.sessions.get(customer),
        page = await visit(customer, "/subscriptions");
      await expect(subRow(page, "flash_trial")).toContainText("신청 중");
      await h.fresh("customer_b", "subscription_existing_other_session");
      const tokens = await h.sessions.get("customer_b").page.evaluate(async () => {
        const { supabase } = await import("/src/integrations/supabase/client.ts");
        const { data } = await supabase.auth.getSession();
        return data.session
          ? { access_token: data.session.access_token, refresh_token: data.session.refresh_token }
          : null;
      });
      ensure(tokens, "EXISTING_OTHER_SESSION_REQUIRED");
      try {
        const id = await page.evaluate(async (value) => {
          const { supabase } = await import("/src/integrations/supabase/client.ts");
          const result = await supabase.auth.setSession(value);
          return result.error ? null : (await supabase.auth.getUser()).data.user?.id;
        }, tokens);
        ensure(id === h.actorId("customer_b"), "ACTUAL_ACCOUNT_SWITCH_FAILED");
        await expect(subRow(page, "flash_trial")).toHaveCount(0);
        await expect(subRow(page, "return")).toContainText("신청 안 함");
      } finally {
        await h.login(customer, session);
      }
      await visit(customer, "/subscriptions");
      const tab = await session.context.newPage();
      try {
        await tab.goto(h.target.appOrigin + "/subscriptions", { waitUntil: "domcontentloaded" });
        const loggedOut = await tab.evaluate(async () => {
          const { supabase } = await import("/src/integrations/supabase/client.ts");
          const current = await supabase.auth.getUser();
          if (!current.data.user) return false;
          return !(await supabase.auth.signOut({ scope: "local" })).error;
        });
        ensure(loggedOut, "ACTUAL_OTHER_TAB_LOGOUT_REQUIRED");
        for (const kind of kinds) await expect(subRow(page, kind)).toHaveCount(0);
        await expect(page.getByRole("link", { name: "로그인", exact: true }).first()).toBeVisible();
      } finally {
        await tab.close();
        await h.login(customer, session);
      }
      proof.accountIsolation = {
        actualSessionSwitch: true,
        actualOtherTabLogout: true,
        previousChoicesMasked: true,
      };
    },
  );
  await step(
    "subscriptions_real_pg_cron_after_natural_time_one_delivery_per_consenting_owner",
    customer,
    async () => {
      needSetup();
      for (const kind of kinds)
        ensure((await eventRow(kind))?.published, "PUBLISHED_OWNED_EVENTS_REQUIRED");
      const [clock] = await h.handle.sql`SELECT now() server_time`;
      const remaining = new Date(endsAt).getTime() - new Date(clock.server_time).getTime();
      if (remaining > 9 * 60000) blocked("BOUNDED_NATURAL_WAIT_REQUIRED");
      if (remaining > 0)
        for (const kind of kinds)
          ensure((await notifications(kind)).length === 0, "NOTIFICATION_SENT_EARLY");
      await expect
        .poll(
          async () => {
            const counts = await Promise.all(
              kinds.map(async (kind) => (await notifications(kind)).length),
            );
            return counts.every((count) => count === 1);
          },
          { timeout: Math.max(90000, remaining + 90000), intervals: [1000, 3000, 5000] },
        )
        .toBe(true);
      for (const kind of kinds) {
        const [note] = await notifications(kind);
        ensure(
          note.user_id === h.actorId(customer) &&
            new Date(note.created_at).getTime() >= new Date(endsAt).getTime(),
          "WRONG_RECIPIENT_OR_PREMATURE_DELIVERY",
        );
        ensure(
          note.destination === "/counselor-events/" + state.records[kind].id,
          "WRONG_NOTIFICATION_DESTINATION",
        );
        const visible = ok(
          await h.api(
            "customer_b",
            "/rest/v1/notifications?event_key=eq." + encodeURIComponent(note.event_key),
          ),
          "OTHER_OWNER_NOTIFICATION_READ",
        );
        ensure(visible.length === 0, "REVOKED_OWNER_RECEIVED_NOTIFICATION");
        state.records[kind].notificationId = note.id;
        saveState();
      }
      const runs = await h.handle
        .sql`SELECT r.id,r.started_at,r.finished_at,r.execution_role,r.processed,r.delivered,r.failed,r.last_error_code FROM private.counselor_alert_runs r WHERE r.started_at>=${endsAt}::timestamptz AND r.processed>0 ORDER BY r.started_at`;
      ensure(
        runs.length > 0 && runs.every((run) => run.failed === 0),
        "SCHEDULER_RUN_RECEIPT_REQUIRED",
      );
      const cron = await h.handle
        .sql`SELECT d.status,d.start_time,d.end_time FROM cron.job_run_details d JOIN cron.job j USING(jobid) WHERE j.jobname='daon-counselor-alerts-v1' AND d.start_time>=${endsAt}::timestamptz AND d.status='succeeded' ORDER BY d.start_time`;
      ensure(cron.length > 0, "ACTUAL_PG_CRON_COMPLETION_REQUIRED");
      proof.schedulerExecution = { runs, cron, manualDispatchCalls: 0, naturalClock: true };
      proof.schedulerRegistration.executionProof = true;
    },
  );
  await step(
    "subscriptions_notification_UI_destination_read_reload_relogin",
    customer,
    async () => {
      for (const kind of kinds) {
        const record = state.records[kind];
        ensure(record.notificationId, "SCHEDULED_NOTIFICATION_REQUIRED");
        const page = await visit(customer, "/subscriptions");
        await page.getByRole("button", { name: /^알림(?: \(읽지 않음 \d+개\))?$/ }).click();
        const link = page.locator(`a[href="/counselor-events/${record.id}"]`);
        await link.focus();
        await expect.poll(async () => (await notifications(kind))[0]?.read_at != null).toBe(true);
        await link.click();
        await expect(page.getByTestId("counselor-event-detail")).toContainText(record.title);
        if (kind === "flash_trial") {
          await expect(page.getByTestId("counselor-event-detail")).toContainText(
            "실제 판매나 할인은 시작되지 않았어요",
          );
          await expect(page.getByRole("link", { name: "예약 시간 보기", exact: true })).toHaveCount(
            0,
          );
        }
        await expect.poll(async () => (await notifications(kind))[0]?.read_at != null).toBe(true);
        await page.reload({ waitUntil: "domcontentloaded" });
        await expect(page.getByTestId("counselor-event-detail")).toContainText(record.title);
      }
      await h.login(customer, h.sessions.get(customer));
      const page = await visit(customer, "/counselor-events/" + state.records.return.id);
      await expect(page.getByTestId("counselor-event-detail")).toContainText("종료된 일정이에요");
    },
  );
  await step("subscriptions_360_390_768_1365_large_text_layout", customer, async () => {
    const page = await visit(customer, "/subscriptions");
    for (const view of [
      { width: 360, height: 800, font: 100 },
      { width: 390, height: 844, font: 100 },
      { width: 768, height: 1024, font: 100 },
      { width: 1365, height: 900, font: 100 },
      { width: 390, height: 844, font: 200 },
    ]) {
      await page.setViewportSize({ width: view.width, height: view.height });
      await page.evaluate((font) => {
        document.documentElement.style.fontSize = font + "%";
      }, view.font);
      await expect(subRow(page, "return")).toBeVisible();
      await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth))
        .toBeLessThanOrEqual(1);
      await h.screenshot(customer, `subscriptions-${view.width}-${view.font}`);
      proof.layout.push({ ...view, physicalDevice: false, visuallyReviewed: false });
    }
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "";
    });
  });
  await step(
    "subscriptions_next_scheduled_run_does_not_duplicate_deliveries",
    customer,
    async () => {
      const first = proof.schedulerExecution?.runs?.[0];
      ensure(first, "FIRST_ACTUAL_SCHEDULER_RECEIPT_REQUIRED");
      let second;
      await expect
        .poll(
          async () => {
            second = await nextScheduledCounselorAlertRun(h.handle.sql, first.id);
            return !!second;
          },
          { timeout: 90000, intervals: [1000, 3000, 5000] },
        )
        .toBe(true);
      ensure(second.id !== first.id, "DISTINCT_SCHEDULED_RUN_REQUIRED");
      const [publication] = await h.handle.sql`
        SELECT count(*)::int AS events,bool_and(e.published) AS still_published,
          (SELECT count(*)::int FROM private.counselor_alert_audit a
            WHERE a.event_id IN(${state.records.return.id},${state.records.flash_trial.id})
              AND a.action='withdraw'
              AND a.created_at>=(SELECT started_at FROM private.counselor_alert_runs WHERE id=${first.id}::uuid)
              AND a.created_at<=(SELECT finished_at FROM private.counselor_alert_runs WHERE id=${second.id}::uuid)
          ) AS withdrawals_between_runs
        FROM private.counselor_alert_events e
        WHERE e.id IN(${state.records.return.id},${state.records.flash_trial.id})`;
      ensure(
        publication.events === 2 &&
          publication.still_published &&
          publication.withdrawals_between_runs === 0,
        "SAME_EVENTS_MUST_REMAIN_PUBLISHED_THROUGH_SECOND_RUN",
      );
      for (const kind of kinds)
        ensure((await notifications(kind)).length === 1, "REPEATED_CRON_DUPLICATED_NOTIFICATION");
      const audit = await h.handle
        .sql`SELECT event_id,count(*)::int n FROM private.counselor_alert_audit WHERE event_id IN(${state.records.return.id},${state.records.flash_trial.id}) AND action='dispatch' GROUP BY event_id`;
      ensure(
        audit.length === 2 && audit.every((item) => item.n === 1),
        "REPEATED_DISPATCH_AUDIT_DUPLICATE",
      );
      proof.schedulerReplayDedupe = {
        naturallyScheduledSecondRun: true,
        firstRunId: first.id,
        secondRun: second,
        publication,
        notificationCountPerEvent: 1,
        manualDispatchCalls: 0,
      };
    },
  );
  await step(
    "subscriptions_withdraw_preserves_notification_but_revalidates_target_and_revokes_consent",
    owner,
    async () => {
      for (const kind of kinds) {
        const event = await eventRow(kind);
        ensure(event?.dispatchedAt, "DISPATCHED_EVENT_REQUIRED");
        if (event.published) {
          const page = await visit(owner, "/counselor-alerts"),
            target = row(page, event.id);
          await target.getByRole("button", { name: "게시 중단", exact: true }).click();
          await expect(target).toContainText("미게시");
        }
        strictReject(
          await rpc(customer, "counselor_alert_get", { _id: event.id }),
          "ALERT_UNAVAILABLE",
        );
        await expectUnavailableView(event);
        await toggle(customer, kind, false);
        ensure((await notifications(kind)).length === 1, "WITHDRAWAL_DELETED_NOTIFICATION_HISTORY");
      }
      const [counts] = await h.handle
        .sql`SELECT count(*)::int n FROM private.counselor_alert_deliveries WHERE event_id IN(${state.records.return.id},${state.records.flash_trial.id})`;
      ensure(counts.n === 2, "DELIVERY_LEDGER_NOT_DEDUPLICATED");
    },
  );
  await step(
    "subscriptions_preserve_all_preexisting_bookings_and_availability",
    owner,
    async () => {
      ensure(digest(await getRows()) === digest(originalBookings), "EXISTING_BOOKING_CHANGED");
      ensure(
        digest(
          (
            await h.handle
              .sql`SELECT COALESCE(jsonb_agg(to_jsonb(a) ORDER BY id),'[]'::jsonb) data FROM public.tarotist_availability a`
          )[0].data,
        ) === originalAvailability,
        "EXISTING_AVAILABILITY_CHANGED",
      );
      proof.preservedBookings = originalBookings.length;
    },
  );
  notRun(
    "real_flash_sale_reopening",
    "No actual flash product/inventory/sales domain exists. Only explicit trial subscription and trial internal notification were exercised.",
  );
  if (h.proof.checks.every((check) => check.status === "PASS")) {
    state.completed = true;
    state.completedAt = new Date().toISOString();
    saveState();
  }
  return proof;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  let h;
  try {
    const i = process.argv.indexOf("--config");
    h = await createHarness({
      configPath: i >= 0 ? process.argv[i + 1] : process.argv[2],
      label: "counselor-subscriptions",
      minimumSql: 137,
    });
    await h.ready();
    await runCounselorSubscriptions(h);
  } catch (error) {
    if (h)
      await h.step("subscriptions_unexpected", "admin", async () => {
        throw error;
      });
    else
      console.log(
        JSON.stringify({
          status: "NOT_RUN",
          code: error.safeCode ?? error.code ?? "HARNESS_PREFLIGHT_FAILED",
          secretsPrinted: false,
        }),
      );
    process.exitCode = 1;
  } finally {
    if (h) {
      const result = await h.finish();
      process.exitCode = result.status === "PASS" ? 0 : 1;
    }
  }
}
