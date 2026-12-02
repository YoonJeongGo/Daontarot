import path from "node:path";
import { randomUUID } from "node:crypto";
import { createHarness, digest, readPrivateJson } from "./isolated-harness.mjs";

// Existing synthetic schedules and bookings only. Calendar selection never
// submits a booking; an explicitly prepared dedicated fixture also checks one
// forbidden closed-day REST insert. Delayed successes retain real API bodies.
export async function runConsultAvailability(h) {
  const { ensure, expect, step, visit } = h;
  const role = "customer_a";
  const counselorId = h.fixture.assignedCounselorId;
  const dedicated =
    h.config.consultAvailability?.ownedDedicatedFixture === true
      ? readPrivateJson(h.config.ownedFixtureStateFile)
      : null;
  if (dedicated)
    ensure(
      dedicated.status === "READY" &&
        dedicated.ownedNewFixture === true &&
        dedicated.counselorId === counselorId &&
        dedicated.userId === h.actorId("assigned_counselor"),
      "OWNED_AVAILABILITY_FIXTURE_REQUIRED",
    );
  const page = h.sessions.get(role).page;
  const endpoint = h.target.apiUrl + "/rest/v1/rpc/get_tarotist_date_availability_range";
  const proof = (h.proof.consultAvailability = {
    scope: "Actual authenticated consult calendar; existing schedules; no successful booking write",
    syntheticOnly: true,
    directDatabaseWrites: 0,
    newBookings: 0,
    scheduleWrites: 0,
    priceWrites: 0,
    timeChanges: 0,
    normalRangeRequests: [],
    controlledBrowserFailures: 0,
    bookingWriteAttemptsBlocked: 0,
    normalSuccessBodyModified: false,
  });
  const blocked = (code) => Object.assign(new Error(code), { safeCode: code, blocked: true });
  const snapshots = async () => {
    const bookings = await h.handle
      .sql`SELECT to_jsonb(b) AS row FROM public.bookings b ORDER BY b.id`;
    const schedules = await h.handle
      .sql`SELECT to_jsonb(a) AS row FROM public.tarotist_availability a WHERE a.tarotist_id=${counselorId} ORDER BY a.id`;
    const exceptions = await h.handle
      .sql`SELECT to_jsonb(e) AS row FROM public.tarotist_schedule_exceptions e WHERE e.tarotist_id=${counselorId} ORDER BY e.id`;
    const prices = await h.handle.sql`SELECT id,price_30min FROM public.tarotists ORDER BY id`;
    return {
      bookings: { count: bookings.length, sha256: digest(bookings) },
      schedules: { count: schedules.length, sha256: digest(schedules) },
      exceptions: { count: exceptions.length, sha256: digest(exceptions) },
      prices: { count: prices.length, sha256: digest(prices) },
    };
  };
  let before,
    weekly,
    fixtureReady = false;
  await step("consult_existing_synthetic_fixture_and_original_records", role, async () => {
    ensure(typeof counselorId === "string", "ASSIGNED_COUNSELOR_FIXTURE_REQUIRED");
    const [counselor] = await h.handle
      .sql`SELECT id,user_id,is_active FROM public.tarotists WHERE id=${counselorId}`;
    if (!counselor?.is_active || counselor.user_id !== h.actorId("assigned_counselor"))
      throw blocked("CONSULT_EXISTING_ACTIVE_ASSIGNED_COUNSELOR_REQUIRED");
    before = await snapshots();
    weekly = await h.handle
      .sql`SELECT day_of_week,start_time::text,end_time::text,slot_duration_min FROM public.tarotist_availability WHERE tarotist_id=${counselorId} AND is_active ORDER BY day_of_week,start_time`;
    proof.originalRecords = before;
    proof.counselorIdSha256 = digest(counselorId);
    fixtureReady = true;
  });
  if (!fixtureReady) return proof;

  let mode = "normal",
    held = null,
    initialRange = null,
    initialReady = false,
    selectedDate = null;
  const responses = new Map();
  const records = [];
  const grid = page.getByTestId("consult-date-grid");
  const days = grid.locator("button");
  const addDays = (key, count) => {
    const d = new Date(key + "T00:00:00Z");
    d.setUTCDate(d.getUTCDate() + count);
    return d.toISOString().slice(0, 10);
  };
  const rangeRoute = async (route) => {
    const request = route.request();
    ensure(request.method() === "POST", "CONSULT_RANGE_RPC_METHOD_CHANGED");
    const body = request.postDataJSON();
    ensure(body?._tarotist_id === counselorId, "CONSULT_RANGE_COUNSELOR_CHANGED");
    ensure(
      /^\d{4}-\d{2}-\d{2}$/.test(body?._from ?? "") && /^\d{4}-\d{2}-\d{2}$/.test(body?._to ?? ""),
      "CONSULT_RANGE_DATES_REQUIRED",
    );
    const record = {
      from: body._from,
      to: body._to,
      requestSha256: digest(body),
      mode: "REAL_API",
    };
    records.push(record);
    const primary = body._from !== body._to;
    if (mode === "controlled-error" && primary) {
      mode = "normal";
      record.mode = "CONTROLLED_BROWSER_503_NO_DB_WRITE";
      record.status = 503;
      proof.controlledBrowserFailures++;
      return route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ message: "Controlled local availability failure" }),
      });
    }
    let release;
    const waiting = mode === "hold-real" && primary;
    if (waiting) {
      mode = "normal";
      const gate = new Promise((resolve) => {
        release = resolve;
      });
      held = { record, release, gate };
      record.mode = "REAL_API_BODY_HELD_UNCHANGED";
    }
    try {
      const response = await route.fetch({ timeout: 15000 });
      record.status = response.status();
      const bytes = await response.body();
      record.responseSha256 = digest(bytes);
      const rows = JSON.parse(bytes.toString("utf8"));
      responses.set(record, rows);
      if (waiting) await held.gate;
      await route.fulfill({ response });
    } catch (error) {
      record.failed = true;
      await route.abort().catch(() => {});
      throw error;
    }
  };
  const bookingsGuard = async (route) => {
    if (!["GET", "HEAD", "OPTIONS"].includes(route.request().method())) {
      proof.bookingWriteAttemptsBlocked++;
      return route.abort();
    }
    return route.fallback();
  };
  const readyGrid = async () => {
    await expect(grid).toBeVisible();
    await expect(days).toHaveCount(7);
    await expect(grid.locator('button[title="일정을 확인하고 있어요"]')).toHaveCount(0);
    await page.waitForLoadState("networkidle");
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    );
  };
  const assertLoadedResponse = (record) => {
    ensure(
      record?.status === 200 && Array.isArray(responses.get(record)),
      "CONSULT_REAL_RANGE_RESPONSE_REQUIRED",
    );
  };
  await page.route(endpoint, rangeRoute);
  await page.route(h.target.apiUrl + "/rest/v1/bookings**", bookingsGuard);
  try {
    await step("consult_actual_auth_initial_week_and_real_range_response", role, async () => {
      await visit(role, "/consult?tarotistId=" + counselorId);
      await readyGrid();
      ensure(records.length === 1, "CONSULT_INITIAL_RANGE_QUERY_COUNT");
      initialRange = records[0];
      assertLoadedResponse(initialRange);
      ensure(
        initialRange.to === addDays(initialRange.from, 6),
        "CONSULT_VISIBLE_SEVEN_DAY_RANGE_REQUIRED",
      );
      const today = await page.evaluate(() =>
        new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10),
      );
      ensure(initialRange.from === today, "CONSULT_RANGE_NOT_CURRENT_KOREAN_DAY");
      for (let index = 0; index < 7; index++)
        await expect(days.nth(index)).toContainText(
          String(Number(addDays(today, index).slice(-2))),
        );
      proof.initialWeek = { from: initialRange.from, to: initialRange.to, actualRangeRequests: 1 };
      initialReady = true;
    });
    if (initialReady) {
      const closed = [];
      await step("consult_existing_closed_days_remain_disabled", role, async () => {
        const rules = responses.get(initialRange);
        for (let index = 0; index < 7; index++) {
          const date = addDays(initialRange.from, index);
          const exceptions = rules.filter((row) => row.schedule_date === date);
          const weekday = new Date(date + "T00:00:00Z").getUTCDay();
          // Independent, unambiguous existing closures; no invented rules or time.
          if (
            exceptions.some((row) => row.kind === "closed") ||
            (weekly.length > 0 &&
              !weekly.some((row) => row.day_of_week === weekday) &&
              !exceptions.some((row) => row.kind === "override"))
          ) {
            closed.push(index);
            await expect(days.nth(index)).toBeDisabled();
            await expect(days.nth(index)).toHaveAttribute(
              "title",
              "이 날짜는 상담 가능한 시간이 없습니다",
            );
          }
        }
        proof.closedDayCount = closed.length;
        if (!closed.length) throw blocked("CONSULT_NO_EXISTING_CLOSED_DAY_IN_LOADED_RANGE");
      });
      await step(
        "consult_in_range_day_changes_reuse_loaded_rules_without_flicker",
        role,
        async () => {
          const enabled = await days.evaluateAll((buttons) =>
            buttons.flatMap((button, index) => (button.disabled ? [] : [index])),
          );
          if (enabled.length < 2) throw blocked("CONSULT_NO_EXISTING_ENABLED_DAY_PAIR");
          const beforeCount = records.length;
          await grid.evaluate((element, closedIndices) => {
            const audit = { loadingObserved: false, closedEnabledObserved: false, mutations: 0 };
            const inspect = () => {
              const buttons = [...element.querySelectorAll("button")];
              audit.loadingObserved ||= buttons.some(
                (button) => button.title === "일정을 확인하고 있어요",
              );
              audit.closedEnabledObserved ||= closedIndices.some(
                (index) => !buttons[index]?.disabled,
              );
            };
            const observer = new MutationObserver((changes) => {
              audit.mutations += changes.length;
              // Retain transient states even if React changes an attribute twice
              // before the observer callback gets its microtask turn.
              for (const change of changes) {
                if (
                  change.attributeName === "title" &&
                  change.oldValue === "일정을 확인하고 있어요"
                )
                  audit.loadingObserved = true;
                if (change.attributeName === "disabled" && change.oldValue === null) {
                  const index = [...element.querySelectorAll("button")].indexOf(change.target);
                  if (closedIndices.includes(index)) audit.closedEnabledObserved = true;
                }
              }
              inspect();
            });
            observer.observe(element, {
              subtree: true,
              attributes: true,
              attributeOldValue: true,
              childList: true,
              attributeFilter: ["title", "disabled", "class"],
            });
            inspect();
            window.__consultAvailabilityAudit = { audit, observer };
          }, closed);
          try {
            for (const index of enabled.slice(0, 2)) {
              await days.nth(index).click();
              await readyGrid();
              await expect(days.nth(index)).toHaveClass(/bg-gold\/15/);
              selectedDate = addDays(initialRange.from, index);
              ensure(records.length === beforeCount, "CONSULT_IN_RANGE_REDUNDANT_RULE_QUERY");
            }
            const audit = await page.evaluate(() => window.__consultAvailabilityAudit.audit);
            ensure(!audit.loadingObserved, "CONSULT_IN_RANGE_LOADING_FLICKER");
            ensure(!audit.closedEnabledObserved, "CONSULT_CLOSED_DAY_TEMPORARILY_ENABLED");
            proof.inRangeSelection = {
              selectedDates: enabled.slice(0, 2).map((i) => addDays(initialRange.from, i)),
              additionalRangeRequests: records.length - beforeCount,
              ...audit,
              settling: "Actual request idle and two animation frames after each selection",
            };
          } finally {
            await page.evaluate(() => {
              window.__consultAvailabilityAudit?.observer.disconnect();
              delete window.__consultAvailabilityAudit;
            });
          }
        },
      );
      await step("consult_next_week_real_response_loading_disables_all_days", role, async () => {
        const count = records.length;
        mode = "hold-real";
        held = null;
        try {
          await page.getByRole("button", { name: "다음 주", exact: true }).click();
          await expect.poll(() => Boolean(held)).toBe(true);
          await expect(grid.locator('button[title="일정을 확인하고 있어요"]')).toHaveCount(7);
          await expect(grid.locator("button:disabled")).toHaveCount(7);
          ensure(
            held.record.from === addDays(initialRange.from, 7) &&
              held.record.to === addDays(initialRange.to, 7),
            "CONSULT_NEXT_WEEK_RANGE_MISMATCH",
          );
        } finally {
          held?.release();
          mode = "normal";
        }
        await readyGrid();
        const added = records.slice(count);
        const week = added.filter((r) => r.from !== r.to);
        ensure(week.length === 1, "CONSULT_NEXT_WEEK_DUPLICATE_RANGE_QUERY");
        assertLoadedResponse(week[0]);
        if (dedicated) {
          const closedIndex = Array.from({ length: 7 }, (_, i) => i).find(
            (i) =>
              new Date(addDays(week[0].from, i) + "T00:00:00Z").getUTCDay() ===
              dedicated.calendarAnchor.closedWeekday,
          );
          ensure(closedIndex !== undefined, "DEDICATED_NEXT_WEEK_CLOSED_DAY_REQUIRED");
          await expect(days.nth(closedIndex)).toBeDisabled();
          await expect(days.nth(closedIndex)).toHaveAttribute(
            "title",
            "이 날짜는 상담 가능한 시간이 없습니다",
          );
          proof.nextWeekClosedDayDisabled = true;
        }
        const extras = added.filter((r) => r.from === r.to);
        ensure(
          extras.length === (selectedDate ? 1 : 0) && extras.every((r) => r.from === selectedDate),
          "CONSULT_EXTRA_SELECTED_DATE_QUERY_MISMATCH",
        );
        extras.forEach(assertLoadedResponse);
        proof.nextWeek = {
          from: week[0].from,
          to: week[0].to,
          realWeekQueries: 1,
          extraSelectedDateQueries: extras.length,
          loadingAllSevenDisabled: true,
          heldBodySha256: week[0].responseSha256,
        };
      });
      await step(
        "consult_controlled_browser_rule_failure_fails_closed_and_real_retry",
        role,
        async () => {
          mode = "controlled-error";
          await page.getByRole("button", { name: "다음 주", exact: true }).click();
          await expect(
            page.getByRole("alert").filter({ hasText: "날짜별 일정을 확인하지 못했습니다" }),
          ).toBeVisible();
          await expect(grid.locator("button:disabled")).toHaveCount(7);
          await expect(grid.locator('button[title="일정을 다시 확인해주세요"]')).toHaveCount(7);
          ensure(
            proof.controlledBrowserFailures === 1,
            "CONSULT_EXACTLY_ONE_CONTROLLED_FAILURE_REQUIRED",
          );
          const count = records.length;
          mode = "normal";
          await page.getByRole("button", { name: "다시 확인", exact: true }).click();
          await readyGrid();
          await expect(
            page.getByRole("alert").filter({ hasText: "날짜별 일정을 확인하지 못했습니다" }),
          ).toHaveCount(0);
          const week = records.slice(count).filter((r) => r.from !== r.to);
          ensure(week.length === 1, "CONSULT_RETRY_WEEK_QUERY_COUNT");
          assertLoadedResponse(week[0]);
          proof.failureBoundary = {
            injectedResponseOnly: true,
            realProviderOutageClaimed: false,
            allSevenDisabled: true,
            realRetryHttpStatus: week[0].status,
          };
        },
      );
      if (dedicated) {
        await step("consult_owned_closed_prefill_deselect_reload_no_flicker", role, async () => {
          const date = dedicated.calendarAnchor.explicitClosedDate;
          ensure(
            date >= initialRange.from && date <= initialRange.to,
            "DEDICATED_CLOSED_DATE_NOT_IN_CURRENT_WEEK",
          );
          const index = Math.round(
            (Date.parse(date + "T00:00:00Z") - Date.parse(initialRange.from + "T00:00:00Z")) /
              86400000,
          );
          await page.addInitScript((closedIndex) => {
            window.__closedPrefillAudit = { enabledObserved: false, mutations: 0 };
            const inspect = (changes = []) => {
              const button = document
                .querySelector('[data-testid="consult-date-grid"]')
                ?.querySelectorAll("button")[closedIndex];
              if (button && !button.disabled) window.__closedPrefillAudit.enabledObserved = true;
              for (const change of changes)
                if (
                  change.target === button &&
                  change.attributeName === "disabled" &&
                  change.oldValue === null
                )
                  window.__closedPrefillAudit.enabledObserved = true;
              window.__closedPrefillAudit.mutations += changes.length;
            };
            const observer = new MutationObserver(inspect);
            observer.observe(document, {
              subtree: true,
              childList: true,
              attributes: true,
              attributeOldValue: true,
              attributeFilter: ["disabled"],
            });
          }, index);
          for (const action of ["prefill", "reload"]) {
            const count = records.length;
            if (action === "prefill")
              await visit(
                role,
                "/consult?" + new URLSearchParams({ tarotistId: counselorId, date, time: "12:00" }),
              );
            else await page.reload({ waitUntil: "domcontentloaded" });
            await readyGrid();
            await expect(days.nth(index)).toBeDisabled();
            await expect(grid.locator("button.bg-gold\\/15")).toHaveCount(0);
            ensure(records.length - count === 1, "CLOSED_DESELECTION_REDUNDANT_RANGE_REQUEST");
            const audit = await page.evaluate(() => window.__closedPrefillAudit);
            ensure(audit && !audit.enabledObserved, "CLOSED_PREFILL_TEMPORARILY_ENABLED");
          }
          proof.closedPrefill = {
            autoDeselected: true,
            reloadChecked: true,
            duplicateRequests: 0,
            transientEnabled: false,
          };
        });
        await step("consult_owned_closed_day_actual_auth_booking_guard_rejects", role, async () => {
          const date = dedicated.calendarAnchor.explicitClosedDate;
          const [clock] = await h.handle
            .sql`SELECT (clock_timestamp() AT TIME ZONE 'Asia/Seoul')::date::text today`;
          ensure(date > clock.today, "FUTURE_CLOSED_DATE_REQUIRED_FOR_GUARD");
          const [row] = await h.handle
            .sql`SELECT price_30min FROM public.tarotists WHERE id=${counselorId}`;
          const requestId = randomUUID();
          const result = await h.api(role, "/rest/v1/bookings", {
            id: requestId,
            user_id: h.actorId(role),
            tarotist_id: counselorId,
            booking_date: date,
            booking_time: "12:00",
            duration_min: 30,
            party_size: 1,
            price: row.price_30min,
            memo: "새 격리 휴무일 거부 검사",
            status: "pending_payment",
            payment_method: "bank_transfer",
          });
          ensure(
            !result.ok &&
              result.status === 400 &&
              result.data?.message === "Selected time is outside active availability",
            "EXACT_CLOSED_DAY_BOOKING_DENIAL_REQUIRED",
          );
          const rows = await h.handle
            .sql`SELECT id FROM public.bookings WHERE id=${requestId}::uuid`;
          ensure(rows.length === 0, "CLOSED_DAY_BOOKING_WAS_INSERTED");
          proof.closedBookingGuard = {
            actualAuthenticatedRest: true,
            rejectionCode: result.data.code,
            requestIdSha256: digest(requestId),
            insertedRows: 0,
          };
        });
      }
      await step(
        "consult_anonymous_calendar_normal_screens_for_visual_review",
        "anonymous",
        async () => {
          const guest = h.sessions.get("anonymous").page;
          for (const width of [390, 1365]) {
            await guest.setViewportSize({ width, height: 900 });
            await visit("anonymous", "/consult?tarotistId=" + counselorId);
            const guestGrid = guest.getByTestId("consult-date-grid");
            await expect(guestGrid).toBeVisible();
            await expect(guestGrid.locator('button[title="일정을 확인하고 있어요"]')).toHaveCount(
              0,
            );
            await expect(guestGrid.locator("button:enabled").first()).toBeVisible();
            if (dedicated)
              await expect(
                guestGrid.locator('button[title="이 날짜는 상담 가능한 시간이 없습니다"]').first(),
              ).toBeDisabled();
            await h.screenshot("anonymous", `calendar-normal-${width}`);
          }
          proof.visualReview = {
            capturedWidths: [390, 1365],
            publicAnonymousOnly: true,
            actualContentReady: true,
            visuallyReviewed: false,
          };
        },
      );
    }
  } finally {
    held?.release();
    await page.unroute(endpoint, rangeRoute);
    await page.unroute(h.target.apiUrl + "/rest/v1/bookings**", bookingsGuard);
    proof.normalRangeRequests = records.filter(
      (record) => record.mode !== "CONTROLLED_BROWSER_503_NO_DB_WRITE",
    );
    proof.controlledFailureRequests = records.filter(
      (record) => record.mode === "CONTROLLED_BROWSER_503_NO_DB_WRITE",
    );
    await step("consult_original_bookings_schedules_and_prices_unchanged", role, async () => {
      const after = await snapshots();
      proof.finalRecords = after;
      proof.newBookings = Math.max(0, after.bookings.count - before.bookings.count);
      ensure(digest(before) === digest(after), "CONSULT_READ_ONLY_RECORDS_CHANGED");
      ensure(proof.bookingWriteAttemptsBlocked === 0, "CONSULT_BOOKING_WRITE_ATTEMPTED");
      proof.originalRecordsUnchanged = true;
    });
  }
  return proof;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  let h;
  try {
    const i = process.argv.indexOf("--config");
    h = await createHarness({
      configPath: i >= 0 ? process.argv[i + 1] : process.argv[2],
      label: "consult-availability",
      minimumSql: 151,
    });
    await h.ready();
    await runConsultAvailability(h);
  } catch (error) {
    if (h)
      await h.step("consult_availability_unexpected", "customer_a", async () => {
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
    if (h) process.exitCode = (await h.finish()).status === "PASS" ? 0 : 1;
  }
}
