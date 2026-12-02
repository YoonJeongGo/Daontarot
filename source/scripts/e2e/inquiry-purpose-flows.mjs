import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createHarness, digest, readPrivateJson } from "./isolated-harness.mjs";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const labels = {
  booking_availability: "예약 시간 문의",
  booking_change: "예약 변경·취소 문의",
  usage: "이용 방법 문의",
  phone_availability: "전화 상담 문의",
  visit_availability: "방문 상담 문의",
  other: "기타 문의",
};
const cleanRequest = (request) => ({
  url: request.url(),
  body: request.postData(),
  headers: Object.fromEntries(
    Object.entries(request.headers()).filter(
      ([key]) =>
        ![
          "authorization",
          "cookie",
          "content-length",
          "host",
          "connection",
          "accept-encoding",
        ].includes(key.toLowerCase()),
    ),
  ),
});

/** Root-only execution. One explicitly supplied synthetic profile, existing official Auth
 * accounts, at most one new room, one unpaid booking and four purpose revisions; no messages. */
export async function runInquiryPurpose(h) {
  const { ensure, expect, step, ok, rpc, visit } = h;
  const customer = "customer_a",
    counselor = "assigned_counselor";
  const seed = readPrivateJson(h.config.inboxFixtureFile);
  ensure(
    seed.projectId === h.target.projectId &&
      seed.syntheticOnly === true &&
      uuid.test(seed.existingConversationRoomId),
    "OWNED_INBOX_FIXTURE_REQUIRED",
  );
  ensure(uuid.test(h.config.purposeCounselorId ?? ""), "EXPLICIT_PURPOSE_COUNSELOR_REQUIRED");
  const counselorId = h.config.purposeCounselorId,
    legacyRoom = seed.existingConversationRoomId;
  const [profile] = await h.handle
    .sql`SELECT id,user_id FROM public.tarotists WHERE id=${counselorId}`;
  ensure(
    profile?.user_id === h.actorId(counselor),
    "PURPOSE_PROFILE_MUST_USE_EXISTING_ASSIGNED_ACCOUNT",
  );
  const stateFile = path.join(
    h.config.outputDirectory,
    "inquiry-purpose-owned-flow.local-secret.json",
  );
  const state = fs.existsSync(stateFile)
    ? readPrivateJson(stateFile)
    : {
        schemaVersion: 1,
        projectId: h.target.projectId,
        syntheticOnly: true,
        customerId: h.actorId(customer),
        counselorId,
        roomId: null,
        runs: [],
      };
  ensure(
    state.schemaVersion === 1 &&
      state.projectId === h.target.projectId &&
      state.syntheticOnly === true &&
      state.customerId === h.actorId(customer) &&
      state.counselorId === counselorId,
    "PURPOSE_OWNED_STATE_MISMATCH",
  );
  const save = () =>
    fs.writeFileSync(stateFile, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
  const proof = (h.proof.inquiryPurpose = {
    originalRequirementIds: [
      "CM-0045-01",
      "CM-0045-02",
      "CM-0046-01",
      "CM-0046-03",
      "CM-0047-01",
      "CM-0047-03",
    ],
    newAccounts: 0,
    maxNewRooms: 1,
    maxPurposeRevisions: 4,
    newMessages: 0,
    newBookings: 0,
    directSqlWrites: 0,
    quotaChanged: false,
    clockChanged: false,
    externalKakao: "NOT_RUN",
    telephoneConnection: "NOT_IMPLEMENTED",
    visitBookingService: "NOT_IMPLEMENTED",
    loginReturns: [],
    applicationCalls: [],
    deniedRoles: [],
    maxNewBookings: 1,
    notRun: [],
  });
  const blocked = (code) => {
    throw Object.assign(new Error(code), { safeCode: code, blocked: true });
  };
  const purpose = async (roomId) =>
    (
      await h.handle
        .sql`SELECT room_id,kind,booking_id,revision,updated_by FROM private.inquiry_purposes WHERE room_id=${roomId}`
    )[0] ?? null;
  const auditCount = async (roomId) =>
    Number(
      (
        await h.handle
          .sql`SELECT count(*)::int n FROM private.inquiry_purpose_audit WHERE room_id=${roomId}`
      )[0].n,
    );
  const allMessages = async () =>
    await h.handle
      .sql`SELECT to_jsonb(m) data FROM private.inquiry_messages m ORDER BY room_id,seq`;
  const allBookings = async () =>
    await h.handle.sql`SELECT to_jsonb(b) data FROM public.bookings b ORDER BY id`;
  const originals = {
    messages: digest(await allMessages()),
    bookings: await allBookings(),
    legacy: digest(await purpose(legacyRoom)),
  };
  const initialAudit = Number(
    (
      await h.handle
        .sql`SELECT count(*)::int n FROM private.inquiry_purpose_audit WHERE actor_id=${h.actorId(customer)}`
    )[0].n,
  );
  const appRequest = (request, action) =>
    request.method() === "POST" &&
    new URL(request.url()).origin === h.target.appOrigin &&
    new URL(request.url()).pathname.startsWith("/_server") &&
    request.postData()?.includes('"purpose"') &&
    request.postData()?.includes(action === "update" ? '"expectedRevision"' : '"counselorId"');
  const capture = async (page, action, click) => {
    const pending = page.waitForResponse((response) => appRequest(response.request(), action));
    await click();
    const response = await pending;
    ensure(
      response.status() !== 401 && response.status() !== 429,
      "ACTUAL_APPLICATION_AUTH_OR_RATE_FAILURE",
    );
    proof.applicationCalls.push({ action, status: response.status() });
    return cleanRequest(response.request());
  };
  const replay = async (role, request) => {
    ensure(
      request && new URL(request.url).origin === h.target.appOrigin,
      "CAPTURED_LOCAL_APPLICATION_REQUEST_REQUIRED",
    );
    await h.fresh(role, "purpose_captured_application_request");
    const response = await fetch(request.url, {
      method: "POST",
      headers: { ...request.headers, authorization: "Bearer " + h.sessions.get(role).token },
      body: request.body,
      redirect: "error",
      signal: AbortSignal.timeout(20000),
    });
    h.proof.applicationRequests++;
    ensure(![401, 429].includes(response.status), "AUTH_OR_QUOTA_IS_NOT_PERMISSION_EVIDENCE");
    return { status: response.status, body: await response.text() };
  };
  const loadRoom = async (role, id) => {
    const page = await visit(role, "/messages/" + id);
    await expect(page.getByTestId("inquiry-message-input")).toBeVisible();
    await page.getByRole("button", { name: "더보기", exact: true }).click();
    await expect(page.getByTestId("inquiry-purpose-panel")).toBeVisible();
    return page;
  };
  const getTokens = async (role) => {
    await h.fresh(role, "purpose_owned_browser_session_transfer");
    return h.sessions.get(role).page.evaluate(async () => {
      const { supabase } = await import("/src/integrations/supabase/client.ts");
      const { data } = await supabase.auth.getSession();
      return { access_token: data.session.access_token, refresh_token: data.session.refresh_token };
    });
  };
  const transfer = async (page, tokens, actor) => {
    const actual = await page.evaluate(async (tokens) => {
      const { supabase } = await import("/src/integrations/supabase/client.ts");
      const result = await supabase.auth.setSession(tokens);
      if (result.error) return null;
      const { data, error } = await supabase.auth.getUser();
      return error ? null : data.user.id;
    }, tokens);
    ensure(actual === actor, "REAL_AUTH_TRANSFER_IDENTITY_MISMATCH");
  };
  let allowed = false,
    firstOpen,
    successfulUpdate;
  const needRoom = () => ensure(uuid.test(state.roomId ?? ""), "OWNED_PURPOSE_ROOM_NOT_CREATED");
  try {
    await step("purpose_owned_profile_and_unmodified_quota_preflight", customer, async () => {
      const [existing] = await h.handle
        .sql`SELECT id FROM private.inquiry_rooms WHERE customer_id=${h.actorId(customer)} AND counselor_id=${counselorId}`;
      if (existing)
        ensure(state.roomId === existing.id, "PREEXISTING_UNOWNED_ROOM_MUST_NOT_BE_REPURPOSED");
      const [quota] = await h.handle
        .sql`SELECT (SELECT count(*)::int FROM private.inquiry_rooms WHERE customer_id=${h.actorId(customer)} AND created_at>now()-interval '1 hour') rooms_hour,
        count(*) FILTER(WHERE created_at>now()-interval '1 minute')::int changes_minute,count(*) FILTER(WHERE created_at>now()-interval '1 hour')::int changes_hour FROM private.inquiry_purpose_audit WHERE actor_id=${h.actorId(customer)}`;
      proof.quotaBefore = quota;
      if (
        (!existing && quota.rooms_hour >= 5) ||
        quota.changes_minute + 4 > 20 ||
        quota.changes_hour + 4 > 60
      )
        blocked("NORMAL_RATE_WINDOW_NOT_READY_NO_BYPASS");
      allowed = true;
      save();
    });
    await step("purpose_all_six_profile_choices_and_actual_auth_return", customer, async () => {
      const tokens = await getTokens(customer),
        guest = h.sessions.get("anonymous").page;
      proof.loginReturnAttempts = [];
      for (const kind of Object.keys(labels)) {
        const diagnostic = { kind, stage: "profile", status: "RUNNING" };
        proof.loginReturnAttempts.push(diagnostic);
        try {
          await guest.goto(h.target.appOrigin + "/login", { waitUntil: "domcontentloaded" });
          await guest.evaluate(() => {
            localStorage.clear();
            sessionStorage.clear();
          });
          await guest.goto(h.target.appOrigin + "/counselors/" + counselorId, {
            waitUntil: "domcontentloaded",
          });
          const launcher = guest.getByTestId("inquiry-purpose-launcher");
          await launcher
            .getByRole("combobox", { name: "문의 목적", exact: true })
            .selectOption(kind);
          if (["phone_availability", "visit_availability"].includes(kind))
            await expect(launcher.getByTestId("inquiry-purpose-support")).toContainText(
              "제공하지 않아요",
            );
          const inquiryLink = launcher.getByRole("link", { name: "문의하기", exact: true });
          diagnostic.stage = "selected_profile_link";
          await expect
            .poll(async () => {
              const linkTarget = new URL(
                await inquiryLink.getAttribute("href"),
                h.target.appOrigin,
              );
              return (
                linkTarget.pathname === "/messages" &&
                linkTarget.searchParams.get("counselorId") === counselorId &&
                linkTarget.searchParams.get("purpose") === kind
              );
            })
            .toBe(true);
          await inquiryLink.click();
          diagnostic.stage = "messages_navigation";
          await guest.waitForURL(
            (url) =>
              url.pathname === "/messages" &&
              url.searchParams.get("counselorId") === counselorId &&
              url.searchParams.get("purpose") === kind,
          );
          await expect(
            guest.getByRole("heading", { name: "상담사 문의", exact: true }),
          ).toBeVisible();
          diagnostic.stage = "messages_login_link";
          const link = guest.locator("main").getByRole("link", { name: "로그인", exact: true });
          const href = await link.getAttribute("href");
          const destination = new URL(href, h.target.appOrigin).searchParams.get("redirectTo");
          const target = new URL(destination, h.target.appOrigin);
          diagnostic.destinationPathname = target.pathname;
          diagnostic.destinationPurpose = target.searchParams.get("purpose");
          diagnostic.destinationCounselorMatched =
            target.searchParams.get("counselorId") === counselorId;
          ensure(
            target.pathname === "/messages" &&
              target.searchParams.get("counselorId") === counselorId &&
              target.searchParams.get("purpose") === kind,
            "PURPOSE_LOGIN_LINK_LOST_SELECTION",
          );
          await link.click();
          await guest.waitForURL((url) => url.pathname === "/login");
          await transfer(guest, tokens, h.actorId(customer));
          await guest.waitForURL(
            (url) => url.pathname === "/messages" && url.searchParams.get("purpose") === kind,
          );
          await expect(guest.getByRole("combobox", { name: "문의 목적", exact: true })).toHaveValue(
            kind,
          );
          proof.loginReturns.push({
            kind,
            actualAuthIdentity: true,
            selectionPreserved: true,
            externalKakao: false,
          });
          diagnostic.status = "PASS";
        } catch (error) {
          const observed = new URL(guest.url());
          diagnostic.status = "FAIL";
          diagnostic.observedPathname = observed.pathname;
          diagnostic.observedPurpose = observed.searchParams.get("purpose");
          diagnostic.observedCounselorMatched =
            observed.searchParams.get("counselorId") === counselorId;
          throw error;
        }
      }
    });
    await step(
      "purpose_existing_room_keeps_original_intent_until_explicit_confirmation",
      customer,
      async () => {
        ensure(allowed, "PREFLIGHT_REQUIRED");
        const room = ok(
          await rpc(customer, "get_inquiry_messages", { _room_id: legacyRoom }),
          "LEGACY_ROOM_READ_FAILED",
        ).room;
        const kind =
          room.purpose?.kind === "phone_availability" ? "visit_availability" : "phone_availability";
        const page = await visit(
          customer,
          `/messages?counselorId=${room.counselorId}&purpose=${kind}`,
        );
        await capture(page, "open", () => page.getByTestId("inquiry-open").click());
        await expect(page.getByTestId("inquiry-purpose-existing")).toBeVisible();
        ensure(
          digest(await purpose(legacyRoom)) === originals.legacy,
          "OPEN_OVERWROTE_EXISTING_PURPOSE",
        );
        await page.getByRole("button", { name: "기존 대화 열기", exact: true }).click();
        await page.waitForURL((url) => url.pathname === "/messages/" + legacyRoom);
        ensure(
          digest(await purpose(legacyRoom)) === originals.legacy,
          "KEEP_EXISTING_OVERWROTE_PURPOSE",
        );
        proof.legacyOriginalPurposePreserved = true;
      },
    );
    await step("purpose_new_room_ui_phone_selection_persists_once", customer, async () => {
      ensure(allowed, "PREFLIGHT_REQUIRED");
      const before = state.roomId ? await auditCount(state.roomId) : 0;
      const page = await visit(
        customer,
        `/messages?counselorId=${counselorId}&purpose=phone_availability`,
      );
      firstOpen = await capture(page, "open", () =>
        page.getByTestId("inquiry-open").evaluate((button) => {
          button.click();
          button.click();
        }),
      );
      if (state.roomId)
        await expect
          .poll(
            async () =>
              new URL(page.url()).pathname === "/messages/" + state.roomId ||
              (await page.getByTestId("inquiry-purpose-existing").count()) === 1,
          )
          .toBe(true);
      if (state.roomId && (await page.getByTestId("inquiry-purpose-existing").count())) {
        successfulUpdate = await capture(page, "update", () =>
          page.getByRole("button", { name: "변경하고 대화 열기", exact: true }).click(),
        );
      }
      await page.waitForURL((url) => /^\/messages\/[0-9a-f-]{36}$/.test(url.pathname));
      const id = new URL(page.url()).pathname.split("/").at(-1);
      ensure(!state.roomId || id === state.roomId, "RETRY_CREATED_DIFFERENT_ROOM");
      state.roomId = id;
      save();
      const stored = await purpose(id);
      ensure(
        stored?.kind === "phone_availability" && stored.updated_by === h.actorId(customer),
        "INITIAL_PHONE_INTENT_NOT_STORED",
      );
      ensure((await auditCount(id)) <= before + 1, "DOUBLE_CLICK_DUPLICATED_INITIAL_INTENT");
      const rows = await h.handle
        .sql`SELECT id FROM private.inquiry_rooms WHERE customer_id=${h.actorId(customer)} AND counselor_id=${counselorId}`;
      ensure(rows.length === 1 && rows[0].id === id, "PAIR_ROOM_DEDUPLICATION_FAILED");
      proof.ownedRoomCreatedOrReused = true;
    });
    await step("purpose_normal_unpaid_booking_for_owned_new_room", customer, async () => {
      needRoom();
      if (!state.bookingId) {
        if (!state.bookingPlan) {
          const [day] = await h.handle
            .sql`SELECT ((now() AT TIME ZONE 'Asia/Seoul')::date+4)::text booking_date`;
          const slots = ok(
            await rpc(customer, "get_available_booking_slots", {
              _tarotist_id: counselorId,
              _booking_date: day.booking_date,
              _duration_min: 30,
            }),
            "OWNED_PROFILE_AVAILABLE_SLOTS_FAILED",
          );
          const slot = slots.find((item) => item.available && !item.past && !item.booked);
          ensure(slot, "NORMAL_UPCOMING_AVAILABLE_SLOT_REQUIRED");
          state.bookingPlan = {
            id: randomUUID(),
            date: day.booking_date,
            time: slot.time,
            marker: "SYNTHETIC PURPOSE " + h.runId + ": unpaid booking only",
          };
          save();
        }
        const plan = state.bookingPlan;
        let [stored] = await h.handle
          .sql`SELECT id,user_id,tarotist_id,memo,status,payment_status,paid_at FROM public.bookings WHERE id=${plan.id}`;
        if (!stored) {
          [stored] = ok(
            await h.api(customer, "/rest/v1/bookings", {
              id: plan.id,
              user_id: h.actorId(customer),
              tarotist_id: counselorId,
              booking_date: plan.date,
              booking_time: plan.time,
              duration_min: 30,
              party_size: 1,
              price: 30000,
              payment_method: "bank_transfer",
              status: "pending_payment",
              contact_phone: "010-0000-0000",
              memo: plan.marker,
            }),
            "NORMAL_AUTHENTICATED_BOOKING_INSERT_FAILED",
          );
          proof.newBookings++;
        }
        ensure(
          stored.id === plan.id &&
            stored.user_id === h.actorId(customer) &&
            stored.tarotist_id === counselorId &&
            stored.memo === plan.marker &&
            stored.status === "pending_payment" &&
            stored.payment_status === "unpaid" &&
            stored.paid_at === null,
          "OWNED_UNPAID_BOOKING_IDENTITY_REQUIRED",
        );
        state.bookingId = plan.id;
        save();
      }
      const room = ok(
        await rpc(customer, "get_inquiry_messages", { _room_id: state.roomId }),
        "ROOM_AFTER_NEW_BOOKING_FAILED",
      ).room;
      ensure(
        room.bookingIds.includes(state.bookingId),
        "NEW_BOOKING_NOT_AVAILABLE_TO_EXISTING_ROOM",
      );
      proof.ownedBookingUsesAuthenticatedRest = true;
    });
    await step(
      "purpose_customer_changes_visit_and_counterpart_receives_realtime",
      customer,
      async () => {
        needRoom();
        const peer = await loadRoom(counselor, state.roomId);
        await expect(peer.getByTestId("inquiry-connection")).toHaveText("연결됨");
        await expect(peer.getByTestId("inquiry-purpose-current")).toContainText(
          labels.phone_availability,
        );
        await expect(peer.getByRole("button", { name: "문의 목적 변경", exact: true })).toHaveCount(
          0,
        );
        const page = await loadRoom(customer, state.roomId);
        await page.getByRole("button", { name: "문의 목적 변경", exact: true }).click();
        await page
          .getByRole("combobox", { name: "문의 목적", exact: true })
          .selectOption("visit_availability");
        ensure(uuid.test(state.bookingId ?? ""), "OWNED_BOOKING_NOT_CREATED");
        await page
          .getByRole("combobox", { name: "관련 예약 (선택)", exact: true })
          .selectOption(state.bookingId);
        successfulUpdate = await capture(page, "update", () =>
          page.getByRole("button", { name: "문의 목적 저장", exact: true }).evaluate((button) => {
            button.click();
            button.click();
          }),
        );
        await expect(page.getByTestId("inquiry-purpose-current")).toContainText(
          labels.visit_availability,
        );
        await expect(peer.getByTestId("inquiry-purpose-current")).toContainText(
          labels.visit_availability,
        );
        ensure(
          (await purpose(state.roomId)).kind === "visit_availability" &&
            (await purpose(state.roomId)).booking_id === state.bookingId,
          "VISIT_INTENT_DB_MISMATCH",
        );
        await expect(
          peer.getByRole("link", { name: "관련 예약 보기", exact: true }),
        ).toHaveAttribute("href", "/booking/" + state.bookingId);
        await page.getByRole("link", { name: "관련 예약 보기", exact: true }).click();
        await page.waitForURL((url) => url.pathname === "/booking/" + state.bookingId);
        await expect(page.getByRole("heading", { name: "예약 상세", exact: true })).toBeVisible();
        proof.normalBookingLinkedAndOpened = true;
        const count = await auditCount(state.roomId),
          expected = digest(await purpose(state.roomId));
        await replay(customer, successfulUpdate);
        const opened = await replay(customer, firstOpen);
        ensure(opened.body.includes("visit_availability"), "OPEN_REPLAY_RETURNED_STALE_PURPOSE");
        ensure(
          (await auditCount(state.roomId)) === count &&
            digest(await purpose(state.roomId)) === expected,
          "REPLAY_MUTATED_PURPOSE",
        );
        proof.replayUsesCurrentView = true;
      },
    );
    await step("purpose_stale_editor_preserves_input_and_rejects_overwrite", customer, async () => {
      needRoom();
      const page = await loadRoom(customer, state.roomId),
        before = await purpose(state.roomId);
      await page.getByRole("button", { name: "문의 목적 변경", exact: true }).click();
      await page
        .getByRole("combobox", { name: "문의 목적", exact: true })
        .selectOption("booking_change");
      ok(
        await rpc(customer, "update_inquiry_purpose", {
          _room_id: state.roomId,
          _purpose: "usage",
          _booking_id: null,
          _expected_revision: before.revision,
          _request_id: randomUUID(),
        }),
        "OTHER_TAB_EQUIVALENT_WRITE_FAILED",
      );
      await expect(page.getByTestId("inquiry-purpose-current")).toContainText(labels.usage);
      await capture(page, "update", () =>
        page.getByRole("button", { name: "문의 목적 저장", exact: true }).click(),
      );
      await expect(page.getByRole("alert")).toContainText("다른 변경이 먼저 저장되었습니다");
      await expect(page.getByRole("combobox", { name: "문의 목적", exact: true })).toHaveValue(
        "booking_change",
      );
      ensure((await purpose(state.roomId)).kind === "usage", "STALE_EDITOR_OVERWROTE_NEWER_INTENT");
      proof.staleEditorConflictPreservedInput = true;
    });
    await step("purpose_offline_retry_keeps_selection_and_request_identity", customer, async () => {
      needRoom();
      const page = await loadRoom(customer, state.roomId),
        session = h.sessions.get(customer);
      await page.getByRole("button", { name: "문의 목적 변경", exact: true }).click();
      await page.getByRole("combobox", { name: "문의 목적", exact: true }).selectOption("other");
      const attempts = [];
      const listener = (request) => {
        if (appRequest(request, "update")) attempts.push(cleanRequest(request));
      };
      page.on("request", listener);
      const before = await auditCount(state.roomId);
      try {
        await session.context.setOffline(true);
        await page.getByRole("button", { name: "문의 목적 저장", exact: true }).click();
        await expect(page.getByRole("alert")).toBeVisible();
        await expect(page.getByRole("combobox", { name: "문의 목적", exact: true })).toHaveValue(
          "other",
        );
      } finally {
        await session.context.setOffline(false);
      }
      try {
        successfulUpdate = await capture(page, "update", () =>
          page.getByRole("button", { name: "문의 목적 저장", exact: true }).click(),
        );
        await expect(page.getByTestId("inquiry-purpose-current")).toContainText(labels.other);
        ensure(
          attempts.length >= 2 && digest(attempts[0].body) === digest(attempts.at(-1).body),
          "OFFLINE_RETRY_CHANGED_REQUEST_IDENTITY",
        );
        ensure((await auditCount(state.roomId)) === before + 1, "RETRY_CREATED_MULTIPLE_REVISIONS");
        const saved = digest(await purpose(state.roomId));
        await replay(customer, successfulUpdate);
        ensure(
          digest(await purpose(state.roomId)) === saved &&
            (await auditCount(state.roomId)) === before + 1,
          "SUCCESSFUL_REPLAY_DUPLICATED_REVISION",
        );
        proof.offlineRetrySingleRevision = true;
      } finally {
        page.off("request", listener);
      }
    });
    await step(
      "purpose_real_auth_denies_counselor_and_four_nonparticipants",
      customer,
      async () => {
        needRoom();
        const before = digest(await purpose(state.roomId));
        for (const role of [
          counselor,
          "customer_b",
          "unrelated_counselor",
          "admin",
          "ops_viewer",
        ]) {
          const result = await rpc(role, "update_inquiry_purpose", {
            _room_id: state.roomId,
            _purpose: "other",
            _booking_id: null,
            _expected_revision: (await purpose(state.roomId)).revision,
            _request_id: randomUUID(),
          });
          h.reject(result, "NONCUSTOMER_UPDATE_ALLOWED");
          ensure(
            JSON.stringify(result.data).includes("INQUIRY_FORBIDDEN"),
            "DOMAIN_PERMISSION_DENIAL_REQUIRED",
          );
          const response = await replay(role, successfulUpdate);
          ensure(
            response.body.includes("이 문의방의 참여자만 이용할 수 있습니다."),
            "APPLICATION_PERMISSION_DENIAL_REQUIRED",
          );
          if (role !== counselor) {
            const page = await visit(role, "/messages/" + state.roomId);
            await expect(
              page.getByText(/대화를 불러오거나 읽음 상태를 저장하지 못했습니다/),
            ).toBeVisible();
            await expect(page.getByTestId("inquiry-purpose-panel")).toHaveCount(0);
            const events = ok(
              await h.api(role, "/rest/v1/inquiry_events?room_id=eq." + state.roomId),
              "EVENT_QUERY_FAILED",
            );
            ensure(events.length === 0, "PURPOSE_EVENT_LEAKED_TO_NONPARTICIPANT");
          }
          proof.deniedRoles.push({
            role,
            rpcStatus: result.status,
            applicationStatus: response.status,
            validAuth: true,
          });
        }
        const foreign = (
          await h.handle
            .sql`SELECT id FROM public.bookings WHERE user_id<>${h.actorId(customer)} LIMIT 1`
        )[0];
        if (foreign) {
          const result = await rpc(customer, "update_inquiry_purpose", {
            _room_id: state.roomId,
            _purpose: "booking_change",
            _booking_id: foreign.id,
            _expected_revision: (await purpose(state.roomId)).revision,
            _request_id: randomUUID(),
          });
          h.reject(result, "FOREIGN_BOOKING_ATTACHMENT_ALLOWED");
          ensure(
            JSON.stringify(result.data).includes("INQUIRY_FORBIDDEN"),
            "FOREIGN_BOOKING_DOMAIN_DENIAL_REQUIRED",
          );
          proof.foreignBookingDenied = true;
        } else
          proof.notRun.push({
            scenario: "foreign_booking_denial",
            reason: "No existing foreign booking fixture.",
          });
        ensure(digest(await purpose(state.roomId)) === before, "DENIED_REQUEST_CHANGED_PURPOSE");
      },
    );
    await step("purpose_reload_relogin_and_account_switch_draft_isolation", customer, async () => {
      needRoom();
      const page = await loadRoom(customer, state.roomId),
        expected = await purpose(state.roomId);
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.getByRole("button", { name: "더보기", exact: true }).click();
      await expect(page.getByTestId("inquiry-purpose-current")).toContainText(
        labels[expected.kind],
      );
      await h.login(customer, h.sessions.get(customer));
      await loadRoom(customer, state.roomId);
      await expect(page.getByTestId("inquiry-purpose-current")).toContainText(
        labels[expected.kind],
      );
      const guest = h.sessions.get("anonymous").page;
      await guest.goto(h.target.appOrigin + "/messages/" + state.roomId, {
        waitUntil: "domcontentloaded",
      });
      await transfer(guest, await getTokens(customer), h.actorId(customer));
      await expect(guest.getByTestId("inquiry-message-input")).toBeVisible();
      await guest.getByRole("button", { name: "더보기", exact: true }).click();
      await guest.getByRole("button", { name: "문의 목적 변경", exact: true }).click();
      await guest
        .getByRole("combobox", { name: "문의 목적", exact: true })
        .selectOption("booking_change");
      await transfer(guest, await getTokens("customer_b"), h.actorId("customer_b"));
      await expect(guest.getByTestId("inquiry-purpose-panel")).toHaveCount(0);
      await expect(guest.getByRole("combobox", { name: "문의 목적", exact: true })).toHaveCount(0);
      ensure(
        digest(await purpose(state.roomId)) === digest(expected),
        "ACCOUNT_SWITCH_SAVED_UNSUBMITTED_DRAFT",
      );
      proof.reloadReloginAndDraftIsolation = true;
    });
    await step("purpose_small_screen_and_large_font_controls", customer, async () => {
      needRoom();
      const page = await loadRoom(customer, state.roomId);
      for (const view of [
        { width: 390, height: 844, font: 100 },
        { width: 1365, height: 900, font: 100 },
        { width: 390, height: 844, font: 200 },
      ]) {
        await page.setViewportSize({ width: view.width, height: view.height });
        await page.evaluate((font) => {
          document.documentElement.style.fontSize = font + "%";
        }, view.font);
        await expect
          .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
          .toBeLessThanOrEqual(1);
        await expect(page.getByTestId("inquiry-message-input")).toBeVisible();
        await expect(page.getByTestId("inquiry-purpose-current")).toBeVisible();
        await h.screenshot(customer, `purpose-${view.width}-${view.font}`);
      }
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "";
      });
    });
  } finally {
    await step(
      "purpose_existing_records_preserved_and_write_budget_respected",
      customer,
      async () => {
        ensure(
          digest(await allMessages()) === originals.messages,
          "PURPOSE_FLOW_CHANGED_EXISTING_MESSAGES",
        );
        const afterBookings = await allBookings();
        for (const original of originals.bookings)
          ensure(
            digest(afterBookings.find((item) => item.data.id === original.data.id)) ===
              digest(original),
            "PURPOSE_FLOW_CHANGED_EXISTING_BOOKING",
          );
        const added = afterBookings.filter(
          (item) => !originals.bookings.some((original) => original.data.id === item.data.id),
        );
        ensure(
          added.length <= 1 &&
            added.every(
              (item) =>
                item.data.id === state.bookingId &&
                item.data.payment_status === "unpaid" &&
                item.data.paid_at === null,
            ),
          "UNPLANNED_OR_PAID_BOOKING_CREATED",
        );
        ensure(digest(await purpose(legacyRoom)) === originals.legacy, "LEGACY_INTENT_CHANGED");
        const after = Number(
          (
            await h.handle
              .sql`SELECT count(*)::int n FROM private.inquiry_purpose_audit WHERE actor_id=${h.actorId(customer)}`
          )[0].n,
        );
        proof.purposeRevisionsThisRun = after - initialAudit;
        ensure(
          proof.purposeRevisionsThisRun <= proof.maxPurposeRevisions,
          "PURPOSE_WRITE_BUDGET_EXCEEDED",
        );
        proof.messagesBookingsAndLegacyIntentUnchanged = true;
        state.runs.push({
          runId: h.runId,
          roomId: state.roomId,
          revisions: proof.purposeRevisionsThisRun,
        });
        save();
      },
    );
  }
  return proof;
}

export async function main(configPath) {
  let h, result;
  try {
    h = await createHarness({ configPath, label: "inquiry-purpose", minimumSql: 136 });
    await h.ready();
    await runInquiryPurpose(h);
  } catch (error) {
    if (h)
      await h.step("purpose_unexpected", "customer_a", async () => {
        throw error;
      });
    else throw error;
  } finally {
    if (h) result = await h.finish();
  }
  return result;
}
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  const index = process.argv.indexOf("--config");
  try {
    const result = await main(index >= 0 ? process.argv[index + 1] : process.argv[2]);
    process.exitCode = result.status === "PASS" ? 0 : 1;
  } catch (error) {
    console.log(
      JSON.stringify({
        status: "NOT_RUN",
        code: error.safeCode ?? error.code ?? "PREFLIGHT_FAILED",
        secretsPrinted: false,
      }),
    );
    process.exitCode = 1;
  }
}
