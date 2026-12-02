import fs from "node:fs";
import path from "node:path";
import { createHarness, digest, readPrivateJson } from "./isolated-harness.mjs";
import { nextScheduledCounselorAlertRun } from "./counselor-subscription-flows.mjs";

const localTime = (iso) =>
  new Date(new Date(iso).getTime() + 9 * 3600000).toISOString().slice(0, 16);

/** Root executes sequentially with the existing six synthetic accounts. One new owned
 * flash_trial remains published across two distinct natural cron runs. No direct writes,
 * manual dispatch, existing event edits, new profiles/accounts, or clock changes. */
export async function runCounselorSubscriptionDedupe(h) {
  const { ensure, expect, ok, rpc, step, visit } = h;
  const owner = "assigned_counselor",
    customer = "customer_a",
    kind = "flash_trial";
  const fixture = readPrivateJson(h.config.subscriptionFixtureFile);
  const originalState = readPrivateJson(
    path.join(h.config.outputDirectory, "counselor-subscription-owned-flow.local-secret.json"),
  );
  const statePath = path.join(
    h.config.outputDirectory,
    "counselor-subscription-dedupe-owned-flow.local-secret.json",
  );
  const cid = fixture.counselorId;
  ensure(
    fixture.schemaVersion === 1 &&
      fixture.projectId === h.target.projectId &&
      fixture.syntheticOnly === true &&
      fixture.ownedNewFixture === true &&
      fixture.newProfileConfirmed === true &&
      fixture.ownerRole === owner &&
      originalState.projectId === h.target.projectId &&
      originalState.syntheticOnly === true &&
      originalState.counselorId === cid &&
      originalState.records?.return?.id &&
      originalState.records?.flash_trial?.id,
    "EXISTING_OWNED_PROFILE_AND_FLOW_REQUIRED",
  );
  let state = fs.existsSync(statePath) ? readPrivateJson(statePath) : null;
  if (state)
    ensure(
      state.schemaVersion === 1 &&
        state.projectId === h.target.projectId &&
        state.counselorId === cid &&
        state.syntheticOnly === true &&
        state.kind === kind,
      "OWNED_DEDUPE_STATE_MISMATCH",
    );
  const proof = (h.proof.counselorSubscriptionDedupe = {
    originalRequirementIds: ["CM-0075-03", "CM-0081-02"],
    purpose:
      "Supplement invalid historical second-run assertion; same published trial event across distinct natural cron executions",
    actualFlashSale: false,
    trialFlashOnly: true,
    originalVacationUntouched: true,
    newAccounts: 0,
    newProfiles: 0,
    directDatabaseWrites: 0,
    manualDispatchCalls: 0,
    externalDeliveries: 0,
    clockChanged: false,
    applicationActions: [],
    notRun: [],
  });
  const saveState = () =>
    fs.writeFileSync(statePath, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
  const blocked = (code) => {
    throw Object.assign(new Error(code), { safeCode: code, blocked: true });
  };
  let setupReady = false,
    runBaseline;
  const requireSetup = () => {
    if (!setupReady) blocked("DEDUPE_PREFLIGHT_REQUIRED");
  };
  const managed = async () =>
    ok(await rpc(owner, "counselor_alert_management"), "ACTUAL_MANAGER_READ_REQUIRED");
  const eventRow = async () => (await managed()).items.find((item) => item.id === state?.eventId);
  const ownSubscription = async () => {
    const list = ok(
      await rpc(customer, "counselor_subscription_list", { _counselor_id: cid }),
      "ACTUAL_SUBSCRIPTION_READ_REQUIRED",
    );
    return list.items.find((item) => item.kind === kind) ?? { active: false, revision: 0 };
  };
  const managedCard = (page) =>
    page.locator(`[data-testid="managed-alert"][data-event-id="${state.eventId}"]`);
  const appRequest = (request) =>
    request.method() === "POST" &&
    new URL(request.url()).origin === h.target.appOrigin &&
    new URL(request.url()).pathname.startsWith("/_server");
  const confirmRequest = async (pending, action) => {
    const request = await pending,
      response = await request.response();
    ensure(response?.ok(), "ACTUAL_APPLICATION_WRITE_FAILED");
    await response.finished();
    proof.applicationActions.push({ action, status: response.status() });
  };
  const baseline = async () => {
    const [rows] = await h.handle.sql`
      SELECT (SELECT COALESCE(jsonb_agg(to_jsonb(b) ORDER BY id),'[]'::jsonb) FROM public.bookings b) AS bookings,
        (SELECT COALESCE(jsonb_agg(to_jsonb(a) ORDER BY id),'[]'::jsonb) FROM public.tarotist_availability a) AS availability,
        (SELECT COALESCE(jsonb_agg(to_jsonb(e) ORDER BY id),'[]'::jsonb) FROM private.counselor_alert_events e
          WHERE id IN(${originalState.records.return.id}::uuid,${originalState.records.flash_trial.id}::uuid)) AS original_events`;
    return {
      bookings: digest(rows.bookings),
      availability: digest(rows.availability),
      originalEvents: digest(rows.original_events),
    };
  };
  const eventEvidence = async () => {
    ensure(state?.eventId, "OWNED_EVENT_REQUIRED");
    const [row] = await h.handle.sql`
      SELECT e.id,e.published,e.kind,e.is_test,e.ends_at::text AS ends_at_exact,e.dispatched_at::text AS dispatched_at_exact,
        (SELECT count(*)::int FROM public.notifications n WHERE n.event_key='counselor-alert:'||e.id::text) AS notifications,
        (SELECT count(*)::int FROM public.notifications n WHERE n.event_key='counselor-alert:'||e.id::text AND n.user_id=${h.actorId(customer)}::uuid) AS customer_notifications,
        (SELECT count(*)::int FROM private.counselor_alert_deliveries d WHERE d.event_id=e.id) AS deliveries,
        (SELECT count(*)::int FROM private.counselor_alert_audit a WHERE a.event_id=e.id AND a.action='dispatch') AS dispatch_audits
      FROM private.counselor_alert_events e WHERE e.id=${state.eventId}::uuid`;
    return row;
  };
  const toggleConsent = async (active) => {
    if ((await ownSubscription()).active === active) return;
    const page = await visit(customer, "/counselors/" + cid);
    const target = page.getByTestId(`subscription-${cid}-${kind}`);
    await expect(target).toBeVisible();
    const pending = page.waitForRequest(
      (request) =>
        appRequest(request) &&
        request.postData()?.includes(cid) &&
        request.postData()?.includes(kind) &&
        request.postData()?.includes('"active"'),
    );
    await target
      .getByRole("button", { name: active ? "알림 신청" : "알림 해제", exact: true })
      .click();
    await confirmRequest(pending, active ? "subscribe" : "unsubscribe");
    await expect(target.getByTestId("subscription-state")).toHaveText(
      active ? "신청 중" : "신청 안 함",
    );
    ensure((await ownSubscription()).active === active, "CONSENT_UI_DB_MISMATCH");
  };

  await step("dedupe_existing_owned_profile_clock_and_cron_preflight", owner, async () => {
    await h.fresh(owner, "dedupe_owned_profile_preflight");
    const [profile] = await h.handle
      .sql`SELECT user_id,is_active FROM public.tarotists WHERE id=${cid}::uuid`;
    ensure(
      profile?.is_active && profile.user_id === h.actorId(owner),
      "CURRENT_OWNED_PROFILE_REQUIRED",
    );
    const [clock] = await h.handle.sql`SELECT now()::text AS now_exact`;
    const jobs = await h.handle
      .sql`SELECT jobid::text AS jobid,schedule,command,active FROM cron.job WHERE jobname='daon-counselor-alerts-v1'`;
    ensure(
      jobs.length === 1 &&
        jobs[0].active &&
        jobs[0].schedule === "* * * * *" &&
        jobs[0].command === "SELECT private.dispatch_counselor_alerts();",
      "EXACT_LOCAL_SCHEDULER_REQUIRED",
    );
    const subscription = await ownSubscription();
    runBaseline = await baseline();
    if (!state) {
      ensure(!subscription.active, "PREEXISTING_CUSTOMER_CONSENT_MUST_BE_OFF");
      const starts = Math.ceil(new Date(clock.now_exact).getTime() / 60000) * 60000 + 60000;
      state = {
        schemaVersion: 1,
        projectId: h.target.projectId,
        syntheticOnly: true,
        counselorId: cid,
        kind,
        title: "합성 반복 알림 " + h.runId.slice(0, 19),
        eventId: null,
        startsAt: new Date(starts).toISOString(),
        endsAt: new Date(starts + 60000).toISOString(),
        originalConsentActive: false,
        preserved: runBaseline,
        firstRunId: null,
        secondRunId: null,
        completed: false,
      };
      saveState();
    }
    ensure(state.originalConsentActive === false, "OWNED_CONSENT_BASELINE_REQUIRED");
    ensure(
      runBaseline.originalEvents === state.preserved.originalEvents,
      "ORIGINAL_OWNED_EVENTS_CHANGED",
    );
    proof.preservationScope =
      "Bookings/availability compared before and after this invocation; the two original owned events also match the initial durable baseline. Other authorized suites may add bookings between invocations.";
    proof.serverTime = clock.now_exact;
    proof.scheduler = jobs[0];
    setupReady = true;
  });
  if (!setupReady) return proof;
  if (state.completed) {
    await step(
      "dedupe_completed_owned_event_recheck_without_claiming_fresh_cron",
      customer,
      async () => {
        const event = await eventEvidence();
        ensure(
          !event.published &&
            event.notifications === 1 &&
            event.customer_notifications === 1 &&
            event.deliveries === 1 &&
            event.dispatch_audits === 1 &&
            !(await ownSubscription()).active,
          "COMPLETED_OWNED_PROOF_CHANGED",
        );
        ensure(
          state.firstRunId && state.secondRunId && state.firstRunId !== state.secondRunId,
          "DISTINCT_RECORDED_IDS_REQUIRED",
        );
        proof.reusedCompletedEvidence = {
          eventId: state.eventId,
          firstRunId: state.firstRunId,
          secondRunId: state.secondRunId,
        };
        ensure(
          digest(await baseline()) === digest(runBaseline),
          "PREEXISTING_RECORDS_CHANGED_DURING_RECHECK",
        );
        proof.notRun.push({
          scenario: "fresh_two_natural_runs",
          status: "NOT_RUN",
          reason: "Completed owned event reused; no new event or fresh cron execution claimed.",
        });
      },
    );
    return proof;
  }

  await step("dedupe_actual_manager_UI_creates_one_owned_trial_draft", owner, async () => {
    requireSetup();
    const matches = (await managed()).items.filter(
      (item) => item.counselorId === cid && item.title === state.title,
    );
    ensure(matches.length <= 1, "DUPLICATE_OWNED_TITLE");
    if (!state.eventId && matches.length === 1) {
      state.eventId = matches[0].id;
      saveState();
    }
    if (!state.eventId) {
      const [clock] = await h.handle.sql`SELECT now() server_time`;
      ensure(
        new Date(state.endsAt).getTime() - new Date(clock.server_time).getTime() >= 90000,
        "OWNED_FUTURE_EVENT_EXPIRED_NO_REPLACEMENT",
      );
      const page = await visit(owner, "/counselor-alerts"),
        form = page.getByTestId("alert-editor");
      await form.getByRole("combobox", { name: "선생님", exact: true }).selectOption(cid);
      await form.getByRole("combobox", { name: "종류", exact: true }).selectOption(kind);
      await form.getByLabel("제목", { exact: true }).fill(state.title);
      await form.getByLabel("시작", { exact: true }).fill(localTime(state.startsAt));
      await form.getByLabel("종료", { exact: true }).fill(localTime(state.endsAt));
      await expect(form.getByLabel("합성 시험 일정", { exact: true })).toBeChecked();
      const pending = page.waitForRequest(
        (request) => appRequest(request) && request.postData()?.includes(state.title),
      );
      await form.getByRole("button", { name: "일정 저장", exact: true }).click();
      await confirmRequest(pending, "create_single_trial_draft");
      const found = (await managed()).items.filter(
        (item) => item.counselorId === cid && item.title === state.title,
      );
      ensure(
        found.length === 1 && found[0].isTest && found[0].kind === kind && !found[0].published,
        "EXACTLY_ONE_OWNED_DRAFT_REQUIRED",
      );
      state.eventId = found[0].id;
      saveState();
    }
    const event = await eventRow();
    ensure(
      event?.counselorId === cid &&
        event.title === state.title &&
        event.kind === kind &&
        event.isTest &&
        new Date(event.startsAt).getTime() === new Date(state.startsAt).getTime() &&
        new Date(event.endsAt).getTime() === new Date(state.endsAt).getTime(),
      "OWNED_TRIAL_EVENT_MISMATCH",
    );
    proof.eventId = state.eventId;
  });
  await step("dedupe_actual_customer_consent_and_trial_publication", customer, async () => {
    requireSetup();
    ensure(state.eventId, "OWNED_EVENT_REQUIRED");
    await toggleConsent(true);
    const event = await eventRow();
    ensure(event, "OWNED_EVENT_REQUIRED");
    if (!event.published) {
      ensure(!event.dispatchedAt, "WITHDRAWN_EVENT_CANNOT_RECREATE_REPLAY_PROOF");
      const [clock] = await h.handle.sql`SELECT now() server_time`;
      ensure(
        new Date(state.endsAt).getTime() - new Date(clock.server_time).getTime() >= 60000,
        "PUBLISH_BEFORE_NATURAL_END_REQUIRED",
      );
      const page = await visit(owner, "/counselor-alerts"),
        target = managedCard(page);
      await target.getByRole("checkbox").check();
      const pending = page.waitForRequest(
        (request) =>
          appRequest(request) &&
          request.postData()?.includes(state.eventId) &&
          request.postData()?.includes('"publish"'),
      );
      await target.getByRole("button", { name: "게시", exact: true }).click();
      await confirmRequest(pending, "publish_trial");
      await expect(target).toContainText("게시 중");
    }
    const visible = ok(
      await rpc(customer, "counselor_alert_get", { _id: state.eventId }),
      "PUBLISHED_ACTUAL_CALLER_READ_REQUIRED",
    );
    ensure(
      visible.event.published && visible.event.isTest && visible.event.kind === kind,
      "PUBLIC_TRIAL_REQUIRED",
    );
    const page = await visit(customer, "/counselor-events/" + state.eventId);
    await expect(page.getByTestId("counselor-event-detail")).toContainText(
      "실제 판매나 할인은 시작되지 않았어요",
    );
    proof.publishedBeforeFirstRun = true;
  });
  await step(
    "dedupe_first_natural_dispatch_has_exact_run_and_cron_identity",
    customer,
    async () => {
      requireSetup();
      ensure(proof.publishedBeforeFirstRun, "PUBLICATION_PRECONDITION_REQUIRED");
      const [clock] = await h.handle.sql`SELECT now() server_time`;
      const remaining = new Date(state.endsAt).getTime() - new Date(clock.server_time).getTime();
      ensure(remaining <= 4 * 60000, "BOUNDED_NATURAL_WAIT_REQUIRED");
      await expect
        .poll(
          async () => {
            const event = await eventEvidence();
            ensure(event?.published, "EVENT_WITHDRAWN_BEFORE_FIRST_RUN");
            return (
              event.notifications === 1 && event.deliveries === 1 && event.dispatch_audits === 1
            );
          },
          { timeout: Math.max(90000, remaining + 90000), intervals: [1000, 3000, 5000] },
        )
        .toBe(true);
      let firstRuns;
      await expect
        .poll(
          async () => {
            firstRuns = await h.handle.sql`
      SELECT r.id,r.started_at::text AS started_at_exact,r.finished_at::text AS finished_at_exact,r.processed,r.delivered,r.failed,
        d.jobid::text AS cron_job_id,d.runid::text AS cron_run_id,d.start_time::text AS cron_started_at_exact,d.end_time::text AS cron_finished_at_exact
      FROM private.counselor_alert_events e JOIN private.counselor_alert_runs r ON r.started_at=e.dispatched_at
      JOIN cron.job j ON j.jobname='daon-counselor-alerts-v1'
      JOIN cron.job_run_details d ON d.jobid=j.jobid AND d.status='succeeded' AND d.start_time<=r.started_at AND d.end_time>=r.finished_at
      WHERE e.id=${state.eventId}::uuid AND e.published AND r.started_at>=e.ends_at AND r.finished_at IS NOT NULL AND r.failed=0`;
            return firstRuns.length;
          },
          { timeout: 15000, intervals: [100, 250, 1000] },
        )
        .toBe(1);
      ensure(
        firstRuns.length === 1 && firstRuns[0].processed >= 1 && firstRuns[0].delivered >= 1,
        "CORRELATED_FIRST_CRON_REQUIRED",
      );
      const event = await eventEvidence();
      ensure(event.customer_notifications === 1, "WRONG_NOTIFICATION_RECIPIENT");
      state.firstRunId = firstRuns[0].id;
      saveState();
      proof.firstRun = firstRuns[0];
      proof.firstEventState = event;
    },
  );
  await step(
    "dedupe_distinct_next_cron_keeps_same_published_event_single_delivery",
    customer,
    async () => {
      requireSetup();
      ensure(proof.firstRun && state.firstRunId === proof.firstRun.id, "EXACT_FIRST_RUN_REQUIRED");
      let second;
      await expect
        .poll(
          async () => {
            ensure((await eventEvidence())?.published, "EVENT_MUST_STAY_PUBLISHED_WHILE_WAITING");
            second = await nextScheduledCounselorAlertRun(h.handle.sql, state.firstRunId);
            return !!second;
          },
          { timeout: 90000, intervals: [1000, 3000, 5000] },
        )
        .toBe(true);
      ensure(
        second.id !== state.firstRunId &&
          second.cron_job_id === proof.firstRun.cron_job_id &&
          second.cron_run_id !== proof.firstRun.cron_run_id,
        "DISTINCT_EXACT_RUN_AND_CRON_REQUIRED",
      );
      const [timeline] = await h.handle.sql`
      SELECT count(*)::int AS withdrawals FROM private.counselor_alert_audit a
      WHERE a.event_id=${state.eventId}::uuid AND a.action='withdraw'
        AND a.created_at>=(SELECT started_at FROM private.counselor_alert_runs WHERE id=${state.firstRunId}::uuid)
        AND a.created_at<=(SELECT finished_at FROM private.counselor_alert_runs WHERE id=${second.id}::uuid)`;
      const event = await eventEvidence();
      ensure(
        event.published &&
          timeline.withdrawals === 0 &&
          event.notifications === 1 &&
          event.customer_notifications === 1 &&
          event.deliveries === 1 &&
          event.dispatch_audits === 1,
        "PUBLISHED_EVENT_REPLAY_NOT_DEDUPLICATED",
      );
      ensure((await ownSubscription()).active, "CONSENT_MUST_REMAIN_ACTIVE_DURING_REPLAY");
      state.secondRunId = second.id;
      state.distinctSecondRunProved = true;
      saveState();
      proof.secondRun = second;
      proof.secondEventState = event;
      proof.withdrawalsBetweenRuns = timeline.withdrawals;
      proof.samePublishedEventDistinctNaturalRuns = true;
    },
  );
  await step(
    "dedupe_withdraw_owned_trial_and_restore_owned_consent_after_proof",
    owner,
    async () => {
      requireSetup();
      ensure(
        proof.samePublishedEventDistinctNaturalRuns === true,
        "DISTINCT_REPLAY_PROOF_REQUIRED_BEFORE_CLEANUP",
      );
      const page = await visit(owner, "/counselor-alerts"),
        target = managedCard(page);
      if ((await eventRow()).published) {
        const pending = page.waitForRequest(
          (request) =>
            appRequest(request) &&
            request.postData()?.includes(state.eventId) &&
            request.postData()?.includes('"publish"'),
        );
        await target.getByRole("button", { name: "게시 중단", exact: true }).click();
        await confirmRequest(pending, "withdraw_after_distinct_cron_proof");
        await expect(target).toContainText("미게시");
      }
      await toggleConsent(false);
      const result = await rpc(customer, "counselor_alert_get", { _id: state.eventId });
      ensure(
        !result.ok &&
          ![401, 429].includes(result.status) &&
          (result.data?.message === "ALERT_UNAVAILABLE" ||
            result.data?.code === "ALERT_UNAVAILABLE"),
        "EXACT_WITHDRAWN_TARGET_DENIAL_REQUIRED",
      );
      const event = await eventEvidence();
      ensure(
        !event.published &&
          event.notifications === 1 &&
          event.deliveries === 1 &&
          event.dispatch_audits === 1 &&
          !(await ownSubscription()).active,
        "CLEANUP_MUST_PRESERVE_DELIVERY_EVIDENCE",
      );
      ensure(
        digest(await baseline()) === digest(runBaseline),
        "PREEXISTING_BOOKINGS_AVAILABILITY_OR_EVENTS_CHANGED",
      );
      proof.cleanup = {
        published: false,
        customerConsentActive: false,
        notifications: 1,
        originalRecordsPreserved: true,
      };
    },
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
    const index = process.argv.indexOf("--config");
    h = await createHarness({
      configPath: index >= 0 ? process.argv[index + 1] : process.argv[2],
      label: "counselor-subscriptions-dedupe",
      minimumSql: 137,
    });
    await h.ready();
    await runCounselorSubscriptionDedupe(h);
  } catch (error) {
    if (h)
      await h.step("dedupe_unexpected", "admin", async () => {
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
