import path from "node:path";
import { createHarness, digest, readPrivateJson } from "./isolated-harness.mjs";

const statuses = ["all", "inquiry", "pending", "confirmed", "completed", "cancelled"];
const labels = {
  all: "전체",
  inquiry: "문의",
  pending: "입금 대기",
  confirmed: "예약 확정",
  completed: "상담 완료",
  cancelled: "예약 취소",
};
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const sorted = (values) => [...values].sort();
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

/** Root executes this against the pinned official local stack. Never creates accounts, rooms,
 * bookings, or SQL fixtures; the owner records the normally created fixtures in a private file. */
export async function runInquiryInbox(h) {
  const { ensure, expect, step, ok, rpc, visit } = h;
  const fixture = readPrivateJson(h.config.inboxFixtureFile);
  ensure(
    fixture.schemaVersion === 1 &&
      fixture.projectId === h.target.projectId &&
      fixture.syntheticOnly === true &&
      fixture.ownedNewFixture === true,
    "EXPLICIT_INBOX_FIXTURE_REQUIRED",
  );
  ensure(
    uuid.test(fixture.existingConversationRoomId) &&
      Array.isArray(fixture.cases) &&
      fixture.cases.length > 0,
    "INBOX_CASES_REQUIRED",
  );
  for (const item of fixture.cases)
    ensure(
      ["customer_a", "customer_b"].includes(item.role) &&
        uuid.test(item.roomId) &&
        uuid.test(item.counselorId) &&
        statuses.slice(1).includes(item.expectedStatus) &&
        Array.isArray(item.bookingIds) &&
        item.bookingIds.every((id) => uuid.test(id)),
      "INVALID_INBOX_CASE",
    );
  const mutation = fixture.mutation;
  if (mutation)
    ensure(
      mutation.allowed === true &&
        mutation.role === "customer_a" &&
        uuid.test(mutation.cancelBookingId) &&
        uuid.test(mutation.roomId) &&
        fixture.ownedBookingIds?.includes(mutation.cancelBookingId),
      "ONLY_EXPLICIT_OWNED_BOOKING_MUTATION_ALLOWED",
    );
  const roomId = fixture.existingConversationRoomId;
  const customer = "customer_a",
    counselor = "assigned_counselor";
  const marker = "합성 문의 목록 " + h.runId;
  const bodies = {
    first: marker + " 고객 문의",
    reply: marker + " 상담사 답장",
    reconnect: marker + " 연결 복구 답장",
  };
  const proof = (h.proof.inquiryInbox = {
    originalRequirementIds: ["CM-0207"],
    fixtureFileDigest: digest(fixture),
    newAccounts: 0,
    createdRoomsByHarness: 0,
    createdBookingsByHarness: 0,
    directSqlWrites: 0,
    pageSize: 20,
    quotaChanged: false,
    clockChanged: false,
    existingRecordDeletion: 0,
    maxNewMessages: 3,
    coverage: [],
    notRun: [...(fixture.notRun ?? [])],
    applicationReads: [],
    nonparticipants: [],
    layout: [],
    physicalDevice: "NOT_RUN",
    externalCalls: 0,
  });
  const notRun = (scenario, reason) => {
    if (!proof.notRun.some((item) => item.scenario === scenario))
      proof.notRun.push({ scenario, status: "NOT_RUN", reason });
  };
  const blocked = (code) => {
    throw Object.assign(new Error(code), { safeCode: code, blocked: true });
  };
  const originals = await h.handle
    .sql`SELECT room_id,seq,sender_id,request_id,body,created_at FROM private.inquiry_messages ORDER BY room_id,seq`;
  const bookingRows = await h.handle
    .sql`SELECT id,to_jsonb(b) data FROM public.bookings b ORDER BY id`;
  let firstSend,
    firstList,
    canWrite = false;
  const sent = new Map();
  const appRequest = (request) =>
    request.method() === "POST" &&
    new URL(request.url()).origin === h.target.appOrigin &&
    new URL(request.url()).pathname.startsWith("/_server");
  const listRequest = (request) =>
    appRequest(request) &&
    request.postData()?.includes('"query"') &&
    request.postData()?.includes('"status"') &&
    request.postData()?.includes('"page"');
  const list = async (role, query = "", status = "all", page = 1) =>
    ok(
      await rpc(role, "list_inquiry_rooms_by_status", {
        _query: query,
        _status: status,
        _page: page,
      }),
      "INBOX_LIST_FAILED",
    );
  const same = (a, b, code) => ensure(digest(a) === digest(b), code);
  const card = (page, id) =>
    page.locator(`[data-testid="inquiry-room-card"][data-room-id="${id}"]`);
  const bookingState = async (id) =>
    (
      await h.handle
        .sql`SELECT id,user_id,status,payment_status,paid_at FROM public.bookings WHERE id=${id}`
    )[0];
  const saved = async (name) =>
    await h.handle
      .sql`SELECT seq,request_id,sender_id FROM private.inquiry_messages WHERE room_id=${roomId} AND body=${bodies[name]}`;
  const cursor = async (role) =>
    Number(
      (
        await h.handle
          .sql`SELECT read_seq FROM private.inquiry_member_state WHERE room_id=${roomId} AND user_id=${h.actorId(role)}`
      )[0]?.read_seq ?? 0,
    );

  async function oracle(role, query = "") {
    const actor = h.actorId(role);
    const rows = await h.handle
      .sql`SELECT r.id,r.customer_id,r.counselor_user_id,r.counselor_id,t.user_id current_counselor,
      CASE WHEN r.customer_id=${actor} THEN t.name ELSE COALESCE(NULLIF(left(p.nickname,80),''),NULLIF(left(p.display_name,80),''),'고객') END peer_label,
      b.id booking_id,b.status::text booking_status,
      CASE WHEN b.id IS NULL THEN NULL ELSE (b.booking_date+b.booking_time) AT TIME ZONE 'Asia/Seoul' END scheduled_at
      FROM private.inquiry_rooms r JOIN public.tarotists t ON t.id=r.counselor_id LEFT JOIN public.profiles p ON p.user_id=r.customer_id
      LEFT JOIN public.bookings b ON b.user_id=r.customer_id AND b.tarotist_id=r.counselor_id
        AND (${actor}=b.user_id OR ${actor}=t.user_id)
      WHERE ${actor} IN(r.customer_id,r.counselor_user_id) ORDER BY r.id,b.id`;
    const groups = new Map();
    for (const row of rows) {
      if (!row.peer_label.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())) continue;
      if (!groups.has(row.id))
        groups.set(row.id, { id: row.id, peerLabel: row.peer_label, bookings: [] });
      if (row.booking_id)
        groups.get(row.id).bookings.push({
          id: row.booking_id,
          status: row.booking_status,
          time: new Date(row.scheduled_at).getTime(),
        });
    }
    const priority = { confirmed: 1, pending_payment: 2, completed: 3, cancelled: 4 };
    const rooms = [...groups.values()].map((room) => {
      const representative =
        [...room.bookings]
          .filter((booking) => priority[booking.status])
          .sort(
            (a, b) =>
              priority[a.status] - priority[b.status] ||
              (["confirmed", "pending_payment"].includes(a.status)
                ? a.time - b.time
                : b.time - a.time) ||
              a.id.localeCompare(b.id),
          )[0] ?? null;
      return {
        ...room,
        representative,
        status: representative
          ? representative.status === "pending_payment"
            ? "pending"
            : representative.status
          : "inquiry",
      };
    });
    const counts = Object.fromEntries(
      statuses.map((status) => [
        status,
        status === "all" ? rooms.length : rooms.filter((room) => room.status === status).length,
      ]),
    );
    return { rooms, counts };
  }
  async function assertList(role, query = "", status = "all", requestedPage = 1) {
    const actual = await list(role, query, status, requestedPage),
      expected = await oracle(role, query);
    ensure(
      actual.actorId === h.actorId(role) && actual.size === 20,
      "INBOX_ACTOR_OR_PAGE_SIZE_MISMATCH",
    );
    for (const key of statuses)
      ensure(
        actual.counts[key] === expected.counts[key],
        "GLOBAL_ROOM_COUNT_MISMATCH_" + key.toUpperCase(),
      );
    const selected = expected.rooms.filter((room) => status === "all" || room.status === status);
    ensure(
      actual.total === selected.length &&
        actual.page === Math.min(requestedPage, Math.max(1, Math.ceil(selected.length / 20))),
      "INBOX_TOTAL_OR_CLAMP_MISMATCH",
    );
    ensure(
      new Set(actual.items.map((room) => room.id)).size === actual.items.length &&
        actual.items.length === Math.min(20, Math.max(0, selected.length - (actual.page - 1) * 20)),
      "ROOM_DUPLICATE_OR_PAGE_LENGTH",
    );
    for (const room of actual.items) {
      const reference = selected.find((item) => item.id === room.id);
      ensure(reference && reference.status === room.inboxStatus, "ROOM_BUCKET_MISMATCH");
      same(
        sorted(room.bookingIds),
        sorted(reference.bookings.map((item) => item.id)),
        "BOOKING_VISIBILITY_MISMATCH",
      );
      ensure(
        (room.representativeBooking?.id ?? null) === (reference.representative?.id ?? null),
        "REPRESENTATIVE_BOOKING_MISMATCH",
      );
      if (reference.representative)
        ensure(
          room.representativeBooking.status === reference.representative.status &&
            new Date(room.representativeBooking.scheduledAt).getTime() ===
              reference.representative.time,
          "REPRESENTATIVE_DATE_OR_STATUS_MISMATCH",
        );
    }
    return actual;
  }
  async function uiMatches(role, actual) {
    const page = h.sessions.get(role).page;
    for (const status of statuses)
      await expect(page.getByTestId("inquiry-count-" + status)).toHaveText(
        actual.counts[status] + "개",
      );
    await expect(page.getByTestId("inquiry-room-card")).toHaveCount(actual.items.length);
    for (const room of actual.items) {
      const row = card(page, room.id);
      await expect(row).toContainText(room.peerLabel);
      await expect(row).toContainText(labels[room.inboxStatus]);
      const booking = row.getByTestId("inquiry-representative-booking");
      if (!room.representativeBooking) await expect(booking).toHaveCount(0);
      else {
        await expect(booking).toHaveAttribute("data-booking-id", room.representativeBooking.id);
        await expect(booking).toHaveAttribute("href", "/booking/" + room.representativeBooking.id);
        await expect(row.locator("time")).toHaveAttribute(
          "datetime",
          room.representativeBooking.scheduledAt,
        );
      }
    }
    await expect(page.getByTestId("inquiry-page-position")).toHaveText(
      `${actual.page} / ${Math.max(1, Math.ceil(actual.total / 20))}`,
    );
  }
  async function showList(role, query = "", status = "all", pageNumber = 1) {
    const page = h.sessions.get(role).page;
    const pending = page.waitForResponse((response) => listRequest(response.request()));
    await visit(
      role,
      "/messages?" + new URLSearchParams({ query, status, page: String(pageNumber) }),
    );
    const response = await pending;
    ensure(response.ok() && response.status() !== 429, "ACTUAL_APPLICATION_LIST_FAILED");
    const responseText = await response.text();
    ensure(responseText.includes(h.actorId(role)), "APPLICATION_LIST_IDENTITY_REQUIRED");
    const actual = await assertList(role, query, status, pageNumber);
    for (const room of actual.items)
      ensure(responseText.includes(room.id), "APPLICATION_LIST_ROOM_MISMATCH");
    await uiMatches(role, actual);
    firstList ??= cleanRequest(response.request());
    proof.applicationReads.push({
      role,
      queryDigest: digest(query),
      status,
      page: actual.page,
      total: actual.total,
      httpStatus: response.status(),
      actualActorMatched: true,
    });
    return { page, actual };
  }
  async function showRoom(role) {
    const page = await visit(role, "/messages/" + roomId);
    await expect(page.getByTestId("inquiry-message-input")).toBeVisible();
    return page;
  }
  async function send(role, name) {
    if (!canWrite) blocked("ACTUAL_MESSAGE_QUOTA_UNAVAILABLE");
    ensure(!sent.has(name), "MESSAGE_SCENARIO_ALREADY_ATTEMPTED");
    const page = h.sessions.get(role).page;
    await h.fresh(role, "inbox_actual_UI_message_" + name);
    await page.getByTestId("inquiry-message-input").fill(bodies[name]);
    const pending = page.waitForRequest(
      (request) => appRequest(request) && request.postData()?.includes(bodies[name]),
    );
    await page.getByTestId("inquiry-send").click();
    const request = await pending,
      response = await request.response();
    ensure(response?.ok() && response.status() !== 429, "APPLICATION_MESSAGE_FAILED");
    await response.finished();
    await expect.poll(async () => (await saved(name)).length).toBe(1);
    const [row] = await saved(name);
    ensure(
      row.sender_id === h.actorId(role) && request.postData().includes(row.request_id),
      "ACTUAL_MESSAGE_REQUEST_ID_MISMATCH",
    );
    await expect(page.getByTestId("inquiry-message-input")).toHaveValue("");
    sent.set(name, row);
    return cleanRequest(request);
  }

  await step(
    "inbox_owned_fixture_live_clock_quota_and_initial_classification",
    customer,
    async () => {
      const [clock] = await h.handle.sql`SELECT now() server_time`;
      proof.serverTime = clock.server_time;
      for (const role of [customer, counselor]) {
        const [quota] = await h.handle
          .sql`SELECT now() server_time,count(*) FILTER(WHERE created_at>now()-interval '1 minute')::int minute_count,count(*)::int hour_count FROM private.inquiry_messages WHERE sender_id=${h.actorId(role)} AND created_at>now()-interval '1 hour'`;
        const planned = role === customer ? 1 : 2;
        (proof.quotas ??= []).push({
          role,
          serverTime: quota.server_time,
          minuteUsed: quota.minute_count,
          hourUsed: quota.hour_count,
          planned,
        });
        if (quota.minute_count + planned > 20 || quota.hour_count + planned > 60)
          blocked("ACTUAL_MESSAGE_QUOTA_INSUFFICIENT");
        const room = ok(
          await rpc(role, "get_inquiry_messages", { _room_id: roomId }),
          "EXISTING_PARTICIPANT_ROOM_REQUIRED",
        ).room;
        ensure(room.canSend, "EXISTING_CONVERSATION_RESTRICTED");
      }
      for (const item of fixture.cases) {
        const actual = await assertList(item.role),
          row = actual.items.find((room) => room.id === item.roomId);
        ensure(
          row && row.counselorId === item.counselorId && row.inboxStatus === item.expectedStatus,
          "FIXTURE_INITIAL_STATUS_MISMATCH",
        );
        for (const id of item.bookingIds)
          ensure(row.bookingIds.includes(id), "FIXTURE_BOOKING_MISSING");
        if (Object.hasOwn(item, "representativeBookingId"))
          ensure(
            (row.representativeBooking?.id ?? null) === item.representativeBookingId,
            "FIXTURE_REPRESENTATIVE_MISMATCH",
          );
        proof.coverage.push({
          scenario: "initial_" + item.key,
          role: item.role,
          status: row.inboxStatus,
          bookingCount: row.bookingIds.length,
        });
      }
      for (const status of statuses.slice(1))
        if (!fixture.cases.some((item) => item.expectedStatus === status))
          notRun(
            "actual_initial_" + status,
            "No normally created owned fixture for this classification; no synthetic clock or completion-state injection.",
          );
      canWrite = true;
    },
  );
  await step("inbox_six_tabs_full_counts_representatives_and_role_lists", customer, async () => {
    for (const role of h.roles) {
      const { page } = await showList(role);
      for (const status of statuses) {
        await page.getByTestId("inquiry-status-" + status).click();
        await expect(page.getByTestId("inquiry-status-" + status)).toHaveAttribute(
          "aria-pressed",
          "true",
        );
        await uiMatches(role, await assertList(role, "", status));
      }
    }
    proof.coverage.push({
      scenario: "six_tabs",
      roles: [...h.roles],
      countsFromAllMatchingRooms: true,
    });
  });
  await step("inbox_search_global_counts_filter_return_and_position", customer, async () => {
    const item = fixture.cases.find((entry) => entry.role === customer && entry.peerQuery);
    ensure(item, "OWNED_SEARCH_CASE_REQUIRED");
    const { page } = await showList(customer);
    await page.getByTestId("inquiry-inbox-query").fill(item.peerQuery);
    await page.getByRole("button", { name: "검색", exact: true }).click();
    await uiMatches(customer, await assertList(customer, item.peerQuery));
    await page.getByTestId("inquiry-status-" + item.expectedStatus).click();
    const actual = await assertList(customer, item.peerQuery, item.expectedStatus);
    await uiMatches(customer, actual);
    await page.setViewportSize({ width: 390, height: 620 });
    const link = card(page, item.roomId).getByTestId("inquiry-room-row");
    await link.scrollIntoViewIfNeeded();
    const position = await page.evaluate(() => Math.round(window.scrollY));
    await link.click();
    await expect(page.getByTestId("inquiry-message-input")).toBeVisible();
    const entered = new URL(page.url());
    ensure(
      entered.searchParams.get("query") === item.peerQuery &&
        entered.searchParams.get("status") === item.expectedStatus &&
        Number(entered.searchParams.get("page") ?? 1) === 1,
      "ROOM_SEARCH_STATE_LOST",
    );
    await page.getByRole("link", { name: "대화 목록으로 돌아가기", exact: true }).click();
    await uiMatches(customer, actual);
    await expect(page.getByTestId("inquiry-inbox-query")).toHaveValue(item.peerQuery);
    await expect
      .poll(() => page.evaluate(() => Math.round(window.scrollY)))
      .toBeGreaterThanOrEqual(Math.max(0, position - 3));
    ensure(
      new URL(page.url()).searchParams.get("status") === item.expectedStatus,
      "BACK_FILTER_LOST",
    );
    proof.returnState = {
      queryPreserved: true,
      statusPreserved: true,
      page: 1,
      positionBefore: position,
      positionAfter: await page.evaluate(() => Math.round(window.scrollY)),
    };
  });
  await step("inbox_page_clamp_and_real_multi_page_when_available", customer, async () => {
    const { page, actual } = await showList(customer, "", "all", 1000);
    await expect
      .poll(() => Number(new URL(page.url()).searchParams.get("page") ?? 1))
      .toBe(actual.page);
    if (actual.total <= 20) {
      notRun(
        "actual_multi_page_21_rooms",
        `Only ${actual.total} actual participant rooms. Page size remains 20; five-new-rooms/hour policy is unchanged.`,
      );
      return;
    }
    const first = await showList(customer);
    await first.page.getByTestId("inquiry-page-next").click();
    const second = await assertList(customer, "", "all", 2);
    await uiMatches(customer, second);
    ensure(
      first.actual.items.every((room) => !second.items.some((next) => next.id === room.id)),
      "PAGE_ROOM_OVERLAP",
    );
    for (const status of statuses)
      ensure(first.actual.counts[status] === second.counts[status], "COUNTS_DEPEND_ON_PAGE");
    proof.coverage.push({
      scenario: "actual_multiple_pages",
      first: first.actual.items.length,
      second: second.items.length,
    });
  });
  await step("inbox_actual_messages_reply_read_reconnect_reload_relogin", customer, async () => {
    const page = await showRoom(customer);
    await showRoom(counselor);
    firstSend = await send(customer, "first");
    await expect(
      h.sessions
        .get(counselor)
        .page.getByTestId("inquiry-message-body")
        .filter({ hasText: bodies.first }),
    ).toHaveCount(1);
    await send(counselor, "reply");
    await expect(
      page.getByTestId("inquiry-message-body").filter({ hasText: bodies.reply }),
    ).toHaveCount(1);
    await expect.poll(() => cursor(customer)).toBeGreaterThanOrEqual(Number(sent.get("reply").seq));
    const session = h.sessions.get(customer);
    await page.evaluate(async () => {
      const { supabase } = await import("/src/integrations/supabase/client.ts");
      await supabase.realtime.disconnect();
    });
    await session.context.setOffline(true);
    try {
      await send(counselor, "reconnect");
      await expect(
        page.getByTestId("inquiry-message-body").filter({ hasText: bodies.reconnect }),
      ).toHaveCount(0);
    } finally {
      await session.context.setOffline(false);
    }
    await page.evaluate(async () => {
      const { supabase } = await import("/src/integrations/supabase/client.ts");
      supabase.realtime.connect();
      window.dispatchEvent(new Event("online"));
    });
    await expect(
      page.getByTestId("inquiry-message-body").filter({ hasText: bodies.reconnect }),
    ).toHaveCount(1);
    await expect
      .poll(() => cursor(customer))
      .toBeGreaterThanOrEqual(Number(sent.get("reconnect").seq));
    await page.reload({ waitUntil: "domcontentloaded" });
    for (const body of Object.values(bodies))
      await expect(page.getByTestId("inquiry-message-body").filter({ hasText: body })).toHaveCount(
        1,
      );
    await h.login(customer, session);
    await showRoom(customer);
    for (const body of Object.values(bodies))
      await expect(page.getByTestId("inquiry-message-body").filter({ hasText: body })).toHaveCount(
        1,
      );
    const { actual } = await showList(customer);
    ensure(
      actual.items.find((room) => room.id === roomId)?.unreadCount === 0,
      "READ_STATE_NOT_REFLECTED_IN_INBOX",
    );
    proof.coverage.push({
      scenario: "actual_UI_message_reply_read_reconnect_relogin",
      storedMessages: sent.size,
    });
  });
  await step(
    "inbox_nonparticipants_valid_auth_API_UI_application_and_redacted_events",
    customer,
    async () => {
      for (const role of ["customer_b", "unrelated_counselor", "admin", "ops_viewer"]) {
        const result = await rpc(role, "get_inquiry_messages", { _room_id: roomId });
        ensure(
          !result.ok &&
            ![401, 429].includes(result.status) &&
            result.data?.message === "INQUIRY_FORBIDDEN",
          "EXACT_PARTICIPANT_DENIAL_REQUIRED",
        );
        const ownList = await assertList(role);
        ensure(!ownList.items.some((room) => room.id === roomId), "FOREIGN_ROOM_IN_LIST");
        const events = ok(
          await h.api(role, "/rest/v1/inquiry_events?room_id=eq." + roomId),
          "EVENT_PERMISSION_QUERY_FAILED",
        );
        ensure(events.length === 0, "FOREIGN_ROOM_EVENT_LEAK");
        const page = await visit(role, "/messages/" + roomId);
        await expect(
          page.getByText(/대화를 불러오거나 읽음 상태를 저장하지 못했습니다/),
        ).toBeVisible();
        await expect(page.getByTestId("inquiry-message-input")).toHaveCount(0);
        await expect(page.getByTestId("inquiry-message")).toHaveCount(0);
        if (!firstSend) blocked("CAPTURED_ACTUAL_APPLICATION_SEND_REQUIRED");
        await h.fresh(role, "inbox_foreign_application_replay");
        const response = await fetch(firstSend.url, {
          method: "POST",
          headers: { ...firstSend.headers, authorization: "Bearer " + h.sessions.get(role).token },
          body: firstSend.body,
          redirect: "error",
          signal: AbortSignal.timeout(20000),
        });
        h.proof.applicationRequests++;
        const body = await response.text();
        ensure(
          ![401, 429].includes(response.status) &&
            body.includes("이 문의방의 참여자만 이용할 수 있습니다."),
          "APPLICATION_DOMAIN_DENIAL_REQUIRED",
        );
        ensure((await saved("first")).length === 1, "FOREIGN_REPLAY_MUTATED_MESSAGE");
        proof.nonparticipants.push({
          role,
          freshIdentityMatched: true,
          rpcStatus: result.status,
          applicationStatus: response.status,
          authenticationOrRateLimitCountedAsDenial: false,
        });
      }
      const events = ok(
        await h.api(customer, "/rest/v1/inquiry_events?room_id=eq." + roomId),
        "OWN_EVENT_QUERY_FAILED",
      );
      for (const event of events)
        ensure(
          Object.keys(event).every((key) =>
            ["id", "room_id", "message_seq", "kind", "created_at"].includes(key),
          ),
          "EVENT_PAYLOAD_CONTAINS_PRIVATE_FIELDS",
        );
    },
  );
  const cancellationBefore = mutation ? await bookingState(mutation.cancelBookingId) : null;
  if (!mutation || cancellationBefore?.status === "cancelled") {
    notRun(
      "actual_owned_booking_status_change",
      !mutation
        ? "No explicitly allowed newly owned unpaid booking was supplied."
        : "Owned booking was already cancelled before this execution; the prior mutation is not counted as a fresh success.",
    );
  } else
    await step(
      "inbox_owned_unpaid_cancellation_changes_live_list_and_keeps_chat",
      customer,
      async () => {
        const before = await bookingState(mutation.cancelBookingId);
        ensure(
          before?.user_id === h.actorId(customer) &&
            before.status === "pending_payment" &&
            before.payment_status === "unpaid" &&
            before.paid_at === null,
          "ONLY_OWNED_UNPAID_BOOKING_CAN_BE_CANCELLED",
        );
        const { page } = await showList(customer, "", "pending");
        await expect(card(page, mutation.roomId)).toHaveCount(1);
        const edit = await h.sessions.get(customer).context.newPage();
        try {
          await h.fresh(customer, "actual_booking_cancel_UI");
          await edit.goto(h.target.appOrigin + "/booking-change/" + mutation.cancelBookingId, {
            waitUntil: "domcontentloaded",
          });
          await edit.getByRole("button", { name: "예약 취소", exact: true }).click();
          const dialog = edit.getByRole("alertdialog");
          await dialog.getByRole("checkbox").check();
          const pending = edit.waitForResponse(
            (response) =>
              new URL(response.url()).origin === h.target.apiUrl &&
              new URL(response.url()).pathname === "/rest/v1/rpc/cancel_booking" &&
              response.request().postData()?.includes(mutation.cancelBookingId),
          );
          await dialog.getByRole("button", { name: "예약 취소", exact: true }).click();
          const response = await pending;
          ensure(response.ok(), "ACTUAL_BOOKING_CANCEL_FAILED");
          await expect
            .poll(async () => (await bookingState(mutation.cancelBookingId))?.status)
            .toBe("cancelled");
          await expect(card(page, mutation.roomId)).toHaveCount(0);
          const actual = await assertList(customer, "", "pending");
          await uiMatches(customer, actual);
          await page.getByTestId("inquiry-status-cancelled").click();
          await uiMatches(customer, await assertList(customer, "", "cancelled"));
          await card(page, mutation.roomId).getByTestId("inquiry-room-row").click();
          await expect(page.getByTestId("inquiry-message-input")).toBeVisible();
          await page.getByRole("button", { name: "더보기", exact: true }).click();
          await expect(page.getByRole("link", { name: "고객센터", exact: true })).toBeVisible();
          proof.coverage.push({
            scenario: "actual_UI_unpaid_cancel_and_realtime_list",
            bookingId: mutation.cancelBookingId,
            cancelledRoomStillReadable: true,
            paymentProviderCalls: 0,
          });
        } finally {
          await edit.close();
        }
      },
    );
  await step("inbox_account_switch_masks_old_data_and_other_tab_logout", customer, async () => {
    const session = h.sessions.get(customer),
      { page } = await showList(customer);
    await h.fresh("customer_b", "existing_second_account_switch");
    const tokens = await h.sessions.get("customer_b").page.evaluate(async () => {
      const { supabase } = await import("/src/integrations/supabase/client.ts");
      const { data } = await supabase.auth.getSession();
      return data.session
        ? { access_token: data.session.access_token, refresh_token: data.session.refresh_token }
        : null;
    });
    ensure(tokens, "EXISTING_SYNTHETIC_SESSION_REQUIRED");
    ensure(firstList, "CAPTURED_LIST_REQUEST_REQUIRED");
    let release,
      held = false,
      intercepted;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const reached = new Promise((resolve) => {
      intercepted = resolve;
    });
    const url = firstList.url;
    const handler = async (route) => {
      if (held || !listRequest(route.request())) return route.continue();
      held = true;
      const response = await route.fetch();
      intercepted();
      await gate;
      await route.fulfill({ response });
    };
    try {
      await page.route(url, handler);
      await page.getByRole("button", { name: "목록 새로고침", exact: true }).click();
      await Promise.race([
        reached,
        new Promise((_, reject) =>
          setTimeout(
            () =>
              reject(
                Object.assign(new Error("OLD_LIST_NOT_INTERCEPTED"), {
                  safeCode: "OLD_LIST_NOT_INTERCEPTED",
                }),
              ),
            20000,
          ),
        ),
      ]);
      const switched = await page.evaluate(async (value) => {
        const { supabase } = await import("/src/integrations/supabase/client.ts");
        const result = await supabase.auth.setSession(value);
        if (result.error) return null;
        return (await supabase.auth.getUser()).data.user?.id ?? null;
      }, tokens);
      ensure(switched === h.actorId("customer_b"), "REAL_BROWSER_ACCOUNT_SWITCH_FAILED");
      await expect(card(page, roomId)).toHaveCount(0);
      release();
      const expected = await assertList("customer_b");
      await uiMatches(customer, expected);
      await expect(card(page, roomId)).toHaveCount(0);
      proof.coverage.push({
        scenario: "actual_auth_switch_with_delayed_old_list",
        staleRoomMasked: true,
      });
    } finally {
      release();
      await page.unroute(url, handler);
      await h.login(customer, session);
    }
    await showList(customer);
    const otherTab = await session.context.newPage();
    try {
      await otherTab.goto(h.target.appOrigin + "/messages", { waitUntil: "domcontentloaded" });
      const result = await otherTab.evaluate(async () => {
        const { supabase } = await import("/src/integrations/supabase/client.ts");
        const current = await supabase.auth.getUser();
        if (!current.data.user) return { authenticated: false };
        const out = await supabase.auth.signOut({ scope: "local" });
        return { authenticated: true, signedOut: !out.error };
      });
      ensure(result.authenticated && result.signedOut, "REAL_OTHER_TAB_LOGOUT_REQUIRED");
      await expect(page.getByTestId("inquiry-room-card")).toHaveCount(0);
      await expect(page.getByRole("link", { name: "로그인", exact: true }).first()).toBeVisible();
      proof.coverage.push({ scenario: "actual_other_tab_logout", previousListMasked: true });
    } finally {
      await otherTab.close();
      await h.login(customer, session);
    }
  });
  await step("inbox_360_390_768_1365_and_large_text_geometry", customer, async () => {
    const { page } = await showList(customer);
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
      await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth))
        .toBeLessThanOrEqual(1);
      for (const status of statuses)
        await expect(page.getByTestId("inquiry-status-" + status)).toBeVisible();
      const peerBounds = await page.getByTestId("inquiry-peer-label").evaluateAll((labels) =>
        labels.map((label) => {
          const bounds = label.getBoundingClientRect();
          const card = label.closest('[data-testid="inquiry-room-card"]').getBoundingClientRect();
          return {
            insideCard: bounds.left >= card.left - 1 && bounds.right <= card.right + 1,
            textOverflow: label.scrollWidth > label.clientWidth + 1,
          };
        }),
      );
      ensure(
        peerBounds.length > 0 &&
          peerBounds.every((bounds) => bounds.insideCard && !bounds.textOverflow),
        "PEER_LABEL_OVERFLOWS_OWN_CARD",
      );
      await h.screenshot(customer, `inbox-${view.width}-${view.font}`);
      proof.layout.push({
        ...view,
        browserViewport: true,
        physicalDevice: false,
        visuallyReviewed: false,
        peerLabelsContainedInCards: peerBounds.length,
      });
    }
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "";
    });
  });
  await step(
    "inbox_original_messages_bookings_and_no_fixture_bypass_preserved",
    customer,
    async () => {
      for (const original of originals) {
        const [after] = await h.handle
          .sql`SELECT room_id,seq,sender_id,request_id,body,created_at FROM private.inquiry_messages WHERE room_id=${original.room_id} AND seq=${original.seq}`;
        same(after, original, "PREEXISTING_MESSAGE_CHANGED");
      }
      for (const original of bookingRows) {
        if (mutation?.cancelBookingId === original.id) continue;
        const [after] = await h.handle
          .sql`SELECT to_jsonb(b) data FROM public.bookings b WHERE id=${original.id}`;
        same(after?.data, original.data, "NON_OWNED_BOOKING_CHANGED");
      }
      proof.preservedOriginalMessages = originals.length;
      proof.preservedBookings = bookingRows.length - (mutation ? 1 : 0);
      proof.newStoredMessages = (
        await h.handle
          .sql`SELECT count(*)::int n FROM private.inquiry_messages WHERE body=${bodies.first} OR body=${bodies.reply} OR body=${bodies.reconnect}`
      )[0].n;
    },
  );
  notRun(
    "actual_booking_creation_after_room",
    "This harness does not create bookings. A separate normal application booking-creation receipt is required; initial fixture coverage is not a creation-flow success.",
  );
  notRun(
    "actual_counselor_account_reassignment",
    "Preexisting counselor-account links are preserved. Database regression evidence is separate from actual relinking evidence.",
  );
  proof.coverageStatus = proof.notRun.length ? "PARTIAL_WITH_NOT_RUN" : "EXECUTED_SCENARIOS_ONLY";
  return proof;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  let h;
  try {
    const index = process.argv.indexOf("--config");
    h = await createHarness({
      configPath: index >= 0 ? process.argv[index + 1] : process.argv[2],
      label: "inquiry-inbox",
      minimumSql: 135,
    });
    await h.ready();
    await runInquiryInbox(h);
  } catch (error) {
    if (h)
      await h.step("inbox_unexpected", "admin", async () => {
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
