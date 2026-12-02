import fs from "node:fs";
import path from "node:path";
import { createHarness, readPrivateJson, digest } from "./isolated-harness.mjs";

// Administrator fixture preparation is separate. Every product read and mutation below
// uses a real official Auth session; direct SQL is an independent read-only oracle.
export async function runPagination(h) {
  const { ensure, expect, ok, rpc, step } = h;
  const fixture = readPrivateJson(h.config.paginationFixtureFile);
  ensure(
    fixture.disposablePaginationOnly && fixture.projectId === h.target.projectId,
    "EXPLICIT_SEPARATE_PAGINATION_FIXTURE_REQUIRED",
  );
  ensure(h.target.projectId !== "local-daon-compose-20261027", "EXISTING_STACK_FORBIDDEN");
  const proof = (h.proof.pagination = {
    originalRequirementIds: ["CM-0207"],
    pageSize: 20,
    directSqlWrites: 0,
    preparation:
      "Separate administrator-seeded historical synthetic relations; not ordinary creation-quota proof",
    fixtureDigest: digest(fixture),
    cases: [],
    layouts: [],
    mutation: null,
    physicalDevice: "NOT_RUN",
    assistiveTechnology: "NOT_RUN",
    clockChanged: false,
    rateLimitChanged: false,
    sourceChangesDuringRunAreIntermediateOnly: true,
  });
  const list = async (role, query = "", status = "all", page = 1) =>
    ok(
      await rpc(role, "list_inquiry_rooms_by_status", {
        _query: query,
        _status: status,
        _page: page,
      }),
      "LIST_FAILED",
    );
  const cards = (page) => page.getByTestId("inquiry-room-card");
  const shown = async (page) =>
    cards(page).evaluateAll((els) => els.map((el) => el.getAttribute("data-room-id")));
  const ids = (data) => data.items.map((x) => x.id);
  const compare = (a, b, code) => ensure(digest(a) === digest(b), code);
  const ui = async (page, data) => {
    await expect(cards(page)).toHaveCount(data.items.length);
    await expect.poll(() => shown(page)).toEqual(ids(data));
    await expect(page.getByTestId("inquiry-page-position")).toHaveText(
      `${data.page} / ${Math.max(1, Math.ceil(data.total / 20))}`,
    );
    for (const [key, count] of Object.entries(data.counts))
      await expect(page.getByTestId("inquiry-count-" + key)).toHaveText(`${count}개`);
  };
  for (const c of fixture.cases) {
    if (!h.sessions.has(c.role))
      await step("real_auth_pagination_identity", c.role, () => h.login(c.role));
    ensure(h.sessions.has(c.role), "CASE_AUTH_REQUIRED");
    await step(`pagination_${c.count}_${c.role}`, c.role, async () => {
      const data = await list(c.role),
        last = await list(c.role, "", "all", 2);
      ensure(
        data.size === 20 && data.total === c.count && data.counts.all === c.count,
        "EXACT_TOTAL_REQUIRED",
      );
      ensure(data.items.length === Math.min(c.count, 20), "PAGE_ONE_SIZE");
      ensure(
        last.page === (c.count > 20 ? 2 : 1) && last.items.length === (c.count > 20 ? 1 : c.count),
        "LAST_PAGE_BOUNDARY",
      );
      const expected = fixture.rooms
        .filter((r) => r.customer === c.role || r.counselor === c.role)
        .map((r) => r.id)
        .sort();
      const actual = c.count > 20 ? [...ids(data), ...ids(last)] : ids(data);
      compare([...actual].sort(), expected, "NO_DUPLICATE_OR_OMISSION");
      ensure(new Set(actual).size === c.count, "UNIQUE_ROOMS");
      const page = await h.visit(c.role, "/messages");
      await ui(page, data);
      if (c.count > 20) {
        await page.getByTestId("inquiry-page-next").click();
        await ui(page, last);
        await expect(page).toHaveURL(/page=2/);
      }
      await page.reload();
      await ui(page, c.count > 20 ? last : data);
      compare(ids(await list(c.role)), ids(data), "REFRESH_ORDER_STABLE");
      proof.cases.push({
        role: c.role,
        total: data.total,
        first: ids(data),
        last: ids(last),
        realAuth: true,
        actualApplication: true,
      });
    });
  }
  await step("same_room_multiple_bookings_count_once", "customer_a", async () => {
    const data = await list("customer_a");
    const room = data.items.find((r) => r.counselorId === h.fixture.assignedCounselorId);
    ensure(
      room?.bookingIds.length >= 4 &&
        data.total === 21 &&
        ids(data).filter((id) => id === room.id).length === 1,
      "BOOKINGS_MUST_NOT_MULTIPLY_ROOMS",
    );
    proof.multipleBookings = {
      roomId: room.id,
      bookingCount: room.bookingIds.length,
      roomCount: 1,
    };
  });
  await step("timestamp_ties_uuid_order_search_tabs_url_and_return", "customer_b", async () => {
    const role = "customer_b",
      data = await list(role);
    const raw = await h.handle
      .sql`select id,updated_at::text from private.inquiry_rooms where customer_id=${h.actorId(role)} order by updated_at desc,id`;
    ensure(new Set(raw.map((x) => x.updated_at)).size === 1, "GENUINE_TIMESTAMP_TIE_REQUIRED");
    compare(
      ids(data),
      raw.map((x) => x.id),
      "TIE_UUID_ORDER",
    );
    const page = await h.visit(role, "/messages");
    await ui(page, data);
    await page.getByTestId("inquiry-inbox-query").fill("합성 상담사");
    await page.getByRole("button", { name: "검색", exact: true }).click();
    const searched = await list(role, "합성 상담사");
    await ui(page, searched);
    await expect(page).toHaveURL(/query=/);
    await page.getByTestId("inquiry-status-inquiry").click();
    await ui(page, await list(role, "합성 상담사", "inquiry"));
    const row = cards(page).nth(10);
    await row.scrollIntoViewIfNeeded();
    const scrollBefore = await page.evaluate(() => Math.round(window.scrollY));
    const id = await row.getAttribute("data-room-id");
    await row.getByTestId("inquiry-room-row").click();
    await expect(page).toHaveURL(new RegExp(`/messages/${id}`));
    await page.getByRole("link", { name: "대화 목록으로 돌아가기", exact: true }).click();
    await ui(page, searched);
    await expect
      .poll(() => page.evaluate(() => Math.round(window.scrollY)))
      .toBeGreaterThan(Math.max(0, scrollBefore - 80));
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`/messages/${id}`));
    await page.goBack();
    await ui(page, searched);
    proof.navigation = {
      query: "합성 상담사",
      status: "inquiry",
      scrollBefore,
      backAndExplicitReturn: true,
      tiedRawTimes: raw.map((x) => x.updated_at),
    };
  });
  await step(
    "outsiders_no_titles_counts_bookings_or_room_details",
    "page_customer_19",
    async () => {
      const outsider = "page_customer_19",
        room = fixture.rooms[0];
      ensure((await list(outsider, "합성")).total === 0, "OUTSIDER_COUNTS_LEAKED");
      const denied = await rpc(outsider, "get_inquiry_messages", { _room_id: room.id });
      h.reject(denied, "FOREIGN_ROOM_ALLOWED");
      ensure(
        denied.data?.message === "INQUIRY_FORBIDDEN",
        "EXACT_AUTHORIZATION_REJECTION_REQUIRED",
      );
      const bookings = ok(
        await h.api(outsider, "/rest/v1/bookings?id=eq." + fixture.bookings[0].id),
        "BOOKING_READ_FAILED",
      );
      ensure(bookings.length === 0, "FOREIGN_BOOKING_LEAKED");
      const page = await h.visit(outsider, "/messages/" + room.id);
      await expect(page.getByTestId("inquiry-message-input")).toHaveCount(0);
      await expect(page.getByText("상담 일정에 대해 문의드립니다.", { exact: true })).toHaveCount(
        0,
      );
    },
  );
  await step("responsive_actual_list_keyboard_and_large_type", "customer_b", async () => {
    const page = await h.visit("customer_b", "/messages");
    const data = await list("customer_b");
    await ui(page, data);
    for (const [width, scale] of [
      [360, 1],
      [390, 1],
      [768, 1],
      [1365, 1],
      [390, 2],
    ]) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate((s) => (document.documentElement.style.fontSize = `${16 * s}px`), scale);
      await page.getByTestId("inquiry-inbox-query").focus();
      await page.keyboard.type("합성 상담사");
      await page.keyboard.press("Enter");
      await ui(page, await list("customer_b", "합성 상담사"));
      const metrics = await page.evaluate(() => ({
        viewport: innerWidth,
        scrollWidth: document.documentElement.scrollWidth,
      }));
      ensure(metrics.scrollWidth <= width + 1, "HORIZONTAL_OVERFLOW");
      proof.layouts.push({ width, scale, ...metrics, keyboardSearch: true });
      await h.screenshot("customer_b", `pagination-${width}-${scale}`);
      await page.getByTestId("inquiry-inbox-query").fill("");
      await page.getByTestId("inquiry-inbox-query").press("Enter");
      await ui(page, data);
    }
    await page.evaluate(() => (document.documentElement.style.fontSize = ""));
  });
  const mutationFile = path.join(h.config.outputDirectory, "pagination-cancel-owned.json");
  await step(
    "last_filtered_page_empty_clamps_after_real_user_cancellation",
    "customer_a",
    async () => {
      const c = fixture.cancelCase;
      const [before] = await h.handle
        .sql`select status,payment_status,paid_at from public.bookings where id=${c.id}`;
      if (before.status === "cancelled") {
        ensure(fs.existsSync(mutationFile), "PRIOR_MUTATION_RECEIPT_REQUIRED");
        const current = await list("customer_a", "", "confirmed", 2);
        ensure(current.page === 1 && current.total === 20, "CLAMPED_READ_REQUIRED");
        const page = await h.visit("customer_a", "/messages?status=confirmed&page=2");
        await ui(page, current);
        await expect(page).toHaveURL(/page=1/);
        proof.mutation = {
          kind: "EXISTING_CANCELLED_STATE_REQUERY",
          prior: readPrivateJson(mutationFile),
          current,
        };
        return;
      }
      ensure(
        before.status === "confirmed" &&
          before.payment_status === "unpaid" &&
          before.paid_at === null,
        "SYNTHETIC_UNPAID_ONLY",
      );
      const page = await h.visit("customer_a", "/messages?status=confirmed&page=2");
      const last = await list("customer_a", "", "confirmed", 2);
      await ui(page, last);
      ensure(last.items[0].id === c.roomId, "LAST_OWNED_ROOM_REQUIRED");
      const edit = await h.sessions.get("customer_a").context.newPage();
      try {
        await edit.goto(h.target.appOrigin + "/booking-change/" + c.id, {
          waitUntil: "domcontentloaded",
        });
        await edit.getByRole("button", { name: "예약 취소", exact: true }).click();
        const dialog = edit.getByRole("alertdialog");
        await dialog.getByRole("checkbox").check();
        const pending = edit.waitForResponse(
          (r) =>
            new URL(r.url()).pathname === "/rest/v1/rpc/cancel_booking" &&
            r.request().postData()?.includes(c.id),
        );
        await dialog.getByRole("button", { name: "예약 취소", exact: true }).click();
        ensure((await pending).ok(), "USER_CANCEL_FAILED");
        await expect
          .poll(async () => (await list("customer_a", "", "confirmed", 2)).total)
          .toBe(20);
        const current = await list("customer_a", "", "confirmed", 2);
        await ui(page, current);
        await expect(page).toHaveURL(/page=1/);
        proof.mutation = {
          kind: "FRESH_AUTH_UI_CANCELLATION",
          runId: h.runId,
          bookingId: c.id,
          roomId: c.roomId,
          afterTotal: 20,
          afterPage: 1,
        };
        fs.writeFileSync(mutationFile, JSON.stringify(proof.mutation, null, 2), { flag: "wx" });
      } finally {
        await edit.close();
      }
    },
  );
  await step("relogin_stable_all_rooms_and_post_cancel_status", "customer_a", async () => {
    await h.login("customer_a");
    const data = await list("customer_a");
    ensure(data.total === 21, "ROOMS_LOST_AFTER_CANCEL");
    const page = await h.visit("customer_a", "/messages");
    await ui(page, data);
    ensure(
      (await list("customer_a", "", "confirmed")).total === 20 &&
        (await list("customer_a", "", "cancelled")).total === 1,
      "STATUS_NOT_PERSISTENT",
    );
  });
}
let h;
try {
  const i = process.argv.indexOf("--config");
  h = await createHarness({
    configPath: process.argv[i + 1],
    label: "inquiry-pagination",
    minimumSql: 141,
  });
  await h.ready();
  await runPagination(h);
} catch (error) {
  if (h)
    await h.step("pagination_precondition", "customer_a", async () => {
      throw error;
    });
  else {
    console.log(
      JSON.stringify({
        status: "BLOCKED",
        code: error.safeCode ?? error.code ?? "PREFLIGHT_FAILED",
      }),
    );
    process.exitCode = 1;
  }
} finally {
  if (h) {
    const proof = await h.finish();
    process.exitCode = proof.status === "PASS" ? 0 : 1;
  }
}
