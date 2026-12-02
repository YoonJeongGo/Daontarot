import path from "node:path";
import { createHarness, digest } from "./isolated-harness.mjs";

/** Actual local Auth, application server functions and DB. No provider calls or new accounts. */
export async function runInquiryUsability(h) {
  const { step, ensure, expect, ok, rpc, visit } = h;
  const customer = "customer_a",
    counselor = "assigned_counselor";
  const outsiders = ["customer_b", "unrelated_counselor", "admin", "ops_viewer"];
  const marker = "합성 문의 사용성 " + h.runId;
  const bodies = {
    first:
      marker +
      " 첫 문의\n" +
      Array.from(
        { length: 12 },
        (_, i) => `${i + 1}. 예약 시간과 상담 준비 사항을 문의합니다.`,
      ).join("\n"),
    incoming: marker + " 과거 대화 확인 중 답장",
    retry: marker + " 연결 복구 후 문의",
    catchup: marker + " 연결 중단 중 답장",
  };
  let roomId,
    canWrite = false,
    firstRequest;
  const written = new Map();
  const original = await h.handle
    .sql`SELECT room_id,seq,sender_id,request_id,body,created_at FROM private.inquiry_messages ORDER BY room_id,seq`;
  const bookingHash = digest(
    (
      await h.handle
        .sql`SELECT COALESCE(jsonb_agg(to_jsonb(b) ORDER BY id),'[]'::jsonb) data FROM public.bookings b`
    )[0].data,
  );
  h.proof.inquiryUsability = {
    marker,
    newAccounts: 0,
    maxNewMessages: 4,
    customerMessageBudget: 2,
    counselorMessageBudget: 2,
    quotaPolicy: { perMinute: 20, perHour: 60, clock: "actual database now()" },
    quotaChanged: false,
    oldMessageEdits: 0,
    oldMessageDeletes: 0,
    applicationResponses: [],
    layout: [],
    browserAccountSwitches: 0,
    physicalMobileKeyboard: "NOT_RUN",
  };
  const proof = h.proof.inquiryUsability;
  const blocked = (code) => {
    throw Object.assign(new Error(code), { safeCode: code, blocked: true });
  };
  const needRoom = () => {
    if (!roomId) blocked("EXISTING_ROOM_REQUIRED");
  };
  const needWrite = () => {
    needRoom();
    if (!canWrite) blocked("CHAT_WRITE_BUDGET_UNAVAILABLE");
  };
  const saved = async (name) =>
    await h.handle
      .sql`SELECT seq,request_id,sender_id FROM private.inquiry_messages WHERE room_id=${roomId} AND body=${bodies[name]}`;
  const cursor = async () =>
    Number(
      (
        await h.handle
          .sql`SELECT read_seq FROM private.inquiry_member_state WHERE room_id=${roomId} AND user_id=${h.actorId(customer)}`
      )[0]?.read_seq ?? 0,
    );
  const isSend = (request, body) =>
    request.method() === "POST" &&
    new URL(request.url()).origin === h.target.appOrigin &&
    new URL(request.url()).pathname.startsWith("/_server") &&
    request.postData()?.includes(marker) &&
    request.postData()?.includes(body.split("\n")[0]);
  const capture = (request) => ({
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
  async function send(role, name, double = false) {
    needWrite();
    ensure(!written.has(name), "ONE_WRITE_ATTEMPT_PER_SCENARIO");
    const page = h.sessions.get(role).page;
    await h.fresh(role, "inquiry_actual_UI_send_" + name);
    await page.getByTestId("inquiry-message-input").fill(bodies[name]);
    const pending = page.waitForRequest((request) => isSend(request, bodies[name]));
    if (double) await page.getByTestId("inquiry-send").dblclick();
    else await page.getByTestId("inquiry-send").click();
    const request = await pending;
    const response = await request.response();
    ensure(response?.ok(), "ACTUAL_APPLICATION_SEND_RESPONSE_REQUIRED");
    await response.finished();
    await expect.poll(async () => (await saved(name)).length).toBe(1);
    const [row] = await saved(name);
    ensure(
      row.sender_id === h.actorId(role) && request.postData().includes(row.request_id),
      "APPLICATION_REQUEST_MATCHES_DB_MESSAGE",
    );
    await expect(page.getByTestId("inquiry-message-input")).toHaveValue("");
    await expect(
      page.getByTestId("inquiry-message-body").filter({ hasText: bodies[name] }),
    ).toHaveCount(1);
    written.set(name, row);
    proof.applicationResponses.push({
      scenario: name,
      role,
      status: response.status(),
      sequence: Number(row.seq),
      matchingRequestId: true,
      rowCount: 1,
    });
    return capture(request);
  }
  async function showRoom(role, viaList = false) {
    needRoom();
    const page = await visit(role, viaList ? "/messages" : "/messages/" + roomId);
    if (viaList) {
      const link = page
        .locator(`[data-testid="inquiry-room-card"][data-room-id="${roomId}"]`)
        .getByTestId("inquiry-room-row");
      await expect(link).toHaveCount(1);
      const destination = new URL(await link.getAttribute("href"), h.target.appOrigin);
      ensure(
        destination.origin === h.target.appOrigin && destination.pathname === `/messages/${roomId}`,
        "EXPECTED_PARTICIPANT_ROOM_LINK",
      );
      await link.click();
      await page.waitForURL(
        (url) => url.origin === h.target.appOrigin && url.pathname === `/messages/${roomId}`,
      );
    }
    await expect(page.getByTestId("inquiry-message-input")).toBeVisible();
    await expect(page.getByTestId("inquiry-scroll")).toBeVisible();
    return page;
  }
  try {
    await step(
      "inquiry_existing_participant_room_and_real_server_write_budget",
      customer,
      async () => {
        const rows = await h.handle
          .sql`SELECT id FROM private.inquiry_rooms WHERE customer_id=${h.actorId(customer)} AND counselor_id=${h.fixture.assignedCounselorId}`;
        ensure(rows.length === 1, "EXISTING_SYNTHETIC_ROOM_REQUIRED");
        roomId = rows[0].id;
        for (const role of [customer, counselor]) {
          ensure(
            ok(await rpc(role, "get_inquiry_messages", { _room_id: roomId }), "PARTICIPANT_ROOM")
              .room.canSend,
            "PARTICIPANT_SEND_RESTRICTED",
          );
          const [quota] = await h.handle
            .sql`SELECT now() server_time,count(*) FILTER (WHERE created_at>now()-interval '1 minute')::int minute_count,count(*)::int hour_count FROM private.inquiry_messages WHERE sender_id=${h.actorId(role)} AND created_at>now()-interval '1 hour'`;
          proof.quotas ??= [];
          proof.quotas.push({
            role,
            serverTime: quota.server_time,
            perMinuteUsed: quota.minute_count,
            perHourUsed: quota.hour_count,
            planned: 2,
          });
          if (quota.minute_count + 2 > 20 || quota.hour_count + 2 > 60)
            blocked("ACTUAL_CHAT_QUOTA_INSUFFICIENT");
        }
        canWrite = true;
        proof.roomId = roomId;
      },
    );
    await step("inquiry_menu_to_room_double_click_creates_one_message", customer, async () => {
      needWrite();
      await showRoom(customer, true);
      await showRoom(counselor, true);
      firstRequest = await send(customer, "first", true);
      await expect(
        h.sessions
          .get(counselor)
          .page.getByTestId("inquiry-message-body")
          .filter({ hasText: bodies.first }),
      ).toHaveCount(1);
      await expect.poll(async () => (await saved("first")).length).toBe(1);
      proof.menuEntry = "문의 채팅 → 기존 상대방 행 → 문의방";
      proof.doubleClickStoredRows = 1;
    });
    await step(
      "inquiry_history_reading_incoming_preserves_scroll_and_read_cursor_then_jump",
      customer,
      async () => {
        needWrite();
        ensure(written.has("first"), "FIRST_MESSAGE_REQUIRED");
        const page = h.sessions.get(customer).page,
          scroll = page.getByTestId("inquiry-scroll");
        await page.setViewportSize({ width: 390, height: 844 });
        const firstSeq = Number(written.get("first").seq);
        await expect.poll(cursor).toBeGreaterThanOrEqual(firstSeq);
        await scroll.evaluate((el) => {
          el.scrollTop = 0;
          el.dispatchEvent(new Event("scroll"));
        });
        await expect(page.getByTestId("inquiry-jump-latest")).toBeVisible();
        const before = await scroll.evaluate((el) => ({
          top: el.scrollTop,
          height: el.scrollHeight,
          client: el.clientHeight,
        }));
        ensure(before.height - before.client > 200, "LONG_CHAT_SCROLL_REQUIRED");
        const readBefore = await cursor();
        await send(counselor, "incoming");
        await expect(
          page.getByTestId("inquiry-message-body").filter({ hasText: bodies.incoming }),
        ).toHaveCount(1);
        await expect(page.getByTestId("inquiry-jump-latest")).toContainText("새 메시지 1개");
        const afterTop = await scroll.evaluate((el) => el.scrollTop);
        ensure(Math.abs(afterTop - before.top) <= 2, "INCOMING_FORCED_SCROLL");
        ensure((await cursor()) === readBefore, "UNSEEN_MESSAGE_MARKED_READ");
        await h.screenshot(customer, "reading-history-new-message");
        await page.getByTestId("inquiry-jump-latest").click();
        await expect.poll(cursor).toBeGreaterThanOrEqual(Number(written.get("incoming").seq));
        await expect
          .poll(() => scroll.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop))
          .toBeLessThanOrEqual(2);
        proof.historyReading = {
          topBefore: before.top,
          topAfter: afterTop,
          readBefore,
          readWhileAway: readBefore,
          readAfterJump: await cursor(),
          newMessageActionUsed: true,
        };
      },
    );
    await step("inquiry_older_page_keeps_visible_message_anchor", customer, async () => {
      needRoom();
      const page = await showRoom(customer),
        scroll = page.getByTestId("inquiry-scroll");
      const earlier = page.getByRole("button", { name: "이전 메시지 더 보기", exact: true });
      if (!(await earlier.count())) blocked("EXISTING_HISTORY_HAS_NO_OLDER_PAGE");
      await scroll.evaluate((el) => {
        el.scrollTop = 0;
        el.dispatchEvent(new Event("scroll"));
      });
      const anchor = await page
        .getByTestId("inquiry-message")
        .first()
        .evaluate((el) => ({ seq: el.dataset.inquirySeq, top: el.getBoundingClientRect().top }));
      await earlier.click();
      await expect
        .poll(() => page.getByTestId("inquiry-message").first().getAttribute("data-inquiry-seq"))
        .not.toBe(anchor.seq);
      const retained = page.locator(`[data-inquiry-seq="${anchor.seq}"]`);
      await expect
        .poll(async () => Math.abs((await retained.boundingBox()).y - anchor.top))
        .toBeLessThanOrEqual(2);
      proof.olderPageAnchorPreserved = true;
      if (await page.getByTestId("inquiry-jump-latest").count())
        await page.getByTestId("inquiry-jump-latest").click();
    });
    await step(
      "inquiry_offline_failure_keeps_draft_retry_reuses_request_and_saves_once",
      customer,
      async () => {
        needWrite();
        const session = h.sessions.get(customer),
          page = session.page;
        await h.fresh(customer, "offline_attempt_identity");
        await page.getByTestId("inquiry-message-input").fill(bodies.retry);
        const failedPending = page.waitForRequest((request) => isSend(request, bodies.retry));
        let failed;
        await session.context.setOffline(true);
        try {
          await page.getByTestId("inquiry-send").click();
          failed = await failedPending;
          await expect(page.getByTestId("inquiry-send")).toHaveText("다시 보내기");
          await expect(page.getByTestId("inquiry-message-input")).toHaveValue(bodies.retry);
          ensure((await saved("retry")).length === 0, "OFFLINE_REQUEST_REACHED_DB");
        } finally {
          await session.context.setOffline(false);
        }
        await page.evaluate(() => window.dispatchEvent(new Event("online")));
        await h.fresh(customer, "retry_after_offline_identity");
        const retryRequest = await send(customer, "retry");
        const [row] = await saved("retry");
        ensure(
          failed.postData().includes(row.request_id) && retryRequest.body.includes(row.request_id),
          "RETRY_REQUEST_ID_CHANGED",
        );
        proof.offlineRetry = {
          failedAttemptStoredRows: 0,
          draftRetained: true,
          identicalRequestId: true,
          finalStoredRows: 1,
        };
      },
    );
    await step(
      "inquiry_reconnect_catches_missing_reply_and_reload_relogin_preserves_messages",
      customer,
      async () => {
        needWrite();
        const session = h.sessions.get(customer),
          page = session.page;
        await page.evaluate(async () => {
          const { supabase } = await import("/src/integrations/supabase/client.ts");
          await supabase.realtime.disconnect();
        });
        await session.context.setOffline(true);
        try {
          await send(counselor, "catchup");
          await expect(
            page.getByTestId("inquiry-message-body").filter({ hasText: bodies.catchup }),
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
          page.getByTestId("inquiry-message-body").filter({ hasText: bodies.catchup }),
        ).toHaveCount(1);
        await page.reload({ waitUntil: "domcontentloaded" });
        for (const body of Object.values(bodies))
          await expect(
            page.getByTestId("inquiry-message-body").filter({ hasText: body }),
          ).toHaveCount(1);
        await h.login(customer, session);
        await showRoom(customer);
        for (const body of Object.values(bodies))
          await expect(
            page.getByTestId("inquiry-message-body").filter({ hasText: body }),
          ).toHaveCount(1);
        proof.reloadAndReloginPreserved = true;
      },
    );
    await step(
      "inquiry_four_nonparticipants_real_auth_API_UI_and_application_send_denied",
      customer,
      async () => {
        needRoom();
        proof.nonparticipants = [];
        for (const role of outsiders) {
          const result = await rpc(role, "get_inquiry_messages", { _room_id: roomId });
          ensure(
            !result.ok &&
              result.status !== 401 &&
              result.status !== 429 &&
              JSON.stringify(result.data).includes("INQUIRY_FORBIDDEN"),
            "VALID_SESSION_PARTICIPATION_DENIAL_REQUIRED",
          );
          ensure(
            ok(await h.api(role, "/rest/v1/inquiry_events?room_id=eq." + roomId), "EVENT_QUERY")
              .length === 0,
            "NONPARTICIPANT_EVENTS_EXPOSED",
          );
          const page = await visit(role, "/messages/" + roomId);
          await expect(
            page.getByText(/대화를 불러오거나 읽음 상태를 저장하지 못했습니다/),
          ).toBeVisible();
          await expect(page.getByTestId("inquiry-message-input")).toHaveCount(0);
          await expect(page.getByTestId("inquiry-message")).toHaveCount(0);
          let applicationStatus = null;
          if (firstRequest) {
            await h.fresh(role, "inquiry_captured_application_send_denied");
            ensure(
              new URL(firstRequest.url).origin === h.target.appOrigin &&
                new URL(firstRequest.url).pathname.startsWith("/_server"),
              "LOCAL_APPLICATION_ROUTE_REQUIRED",
            );
            const response = await fetch(firstRequest.url, {
              method: "POST",
              headers: {
                ...firstRequest.headers,
                authorization: "Bearer " + h.sessions.get(role).token,
              },
              body: firstRequest.body,
              redirect: "error",
              signal: AbortSignal.timeout(20000),
            });
            h.proof.applicationRequests++;
            const body = await response.text();
            ensure(
              response.status !== 401 &&
                response.status !== 429 &&
                body.includes("이 문의방의 참여자만 이용할 수 있습니다."),
              "ACTUAL_APPLICATION_PARTICIPATION_DENIAL_REQUIRED",
            );
            applicationStatus = response.status;
            ensure((await saved("first")).length === 1, "FOREIGN_SEND_CHANGED_MESSAGE");
          }
          proof.nonparticipants.push({
            role,
            freshAuthMatched: true,
            apiStatus: result.status,
            uiBodies: 0,
            applicationStatus,
            authenticationFailureCountedAsPermission: false,
          });
        }
        if (!firstRequest) blocked("ACTUAL_SEND_REQUEST_UNAVAILABLE_FOR_APPLICATION_DENIAL");
      },
    );
    await step(
      "inquiry_existing_auth_account_switch_clears_old_draft_and_messages",
      customer,
      async () => {
        needRoom();
        const session = h.sessions.get(customer),
          page = await showRoom(customer);
        const draft = marker + " 저장하지 않은 개인 초안";
        await page.getByTestId("inquiry-message-input").fill(draft);
        await h.fresh("customer_b", "account_switch_existing_session");
        // Existing synthetic credentials stay in process memory; never put them in the proof or files.
        const otherSession = await h.sessions.get("customer_b").page.evaluate(async () => {
          const { supabase } = await import("/src/integrations/supabase/client.ts");
          const { data } = await supabase.auth.getSession();
          return data.session
            ? { access_token: data.session.access_token, refresh_token: data.session.refresh_token }
            : null;
        });
        ensure(otherSession, "EXISTING_OTHER_AUTH_SESSION_REQUIRED");
        const switchedId = await page.evaluate(async (tokens) => {
          const { supabase } = await import("/src/integrations/supabase/client.ts");
          const result = await supabase.auth.setSession(tokens);
          if (result.error) return null;
          const identity = await supabase.auth.getUser();
          return identity.data.user?.id ?? null;
        }, otherSession);
        ensure(switchedId === h.actorId("customer_b"), "ACTUAL_BROWSER_ACCOUNT_SWITCH_FAILED");
        await expect(page.getByTestId("inquiry-message-input")).toHaveCount(0);
        await expect(page.getByTestId("inquiry-message")).toHaveCount(0);
        await expect(page.getByText(draft, { exact: true })).toHaveCount(0);
        proof.browserAccountSwitches++;
        await h.login(customer, session);
        await showRoom(customer);
        await expect(page.getByTestId("inquiry-message-input")).toHaveValue("");
        proof.oldDraftNotTransferred = true;
      },
    );
    await step(
      "inquiry_mobile_desktop_large_text_short_viewport_geometry_and_captures",
      customer,
      async () => {
        needRoom();
        const page = await showRoom(customer);
        for (const item of [
          { width: 390, height: 844, font: 100 },
          { width: 1365, height: 900, font: 100 },
          { width: 390, height: 844, font: 200 },
          { width: 390, height: 420, font: 100 },
          { width: 390, height: 500, font: 200 },
        ]) {
          await page.setViewportSize({ width: item.width, height: item.height });
          await page.evaluate((size) => {
            document.documentElement.style.fontSize = size + "%";
          }, item.font);
          await page.getByTestId("inquiry-message-input").fill("합성 미전송 입력 확인");
          await page.getByTestId("inquiry-message-input").focus();
          await expect(page.getByTestId("inquiry-send")).toBeEnabled();
          await expect
            .poll(() =>
              page
                .getByTestId("inquiry-viewport")
                .evaluate((el) =>
                  Math.abs(
                    el.getBoundingClientRect().height -
                      (window.visualViewport?.height ?? innerHeight),
                  ),
                ),
            )
            .toBeLessThanOrEqual(2);
          const geometry = await page.evaluate(() => {
            const rect = (id) => {
              const r = document.querySelector(`[data-testid="${id}"]`).getBoundingClientRect();
              return {
                top: r.top,
                bottom: r.bottom,
                left: r.left,
                right: r.right,
                height: r.height,
              };
            };
            return {
              input: rect("inquiry-message-input"),
              send: rect("inquiry-send"),
              composer: rect("inquiry-composer"),
              scroll: rect("inquiry-scroll"),
              viewport: rect("inquiry-viewport"),
              width: innerWidth,
              horizontalOverflow: document.documentElement.scrollWidth > innerWidth + 1,
              inputFocused:
                document.activeElement?.getAttribute("data-testid") === "inquiry-message-input",
              siteHeaderCount: document.querySelectorAll('[data-testid="site-header"]').length,
            };
          });
          const file = await h.screenshot(
            customer,
            `layout-${item.width}-${item.height}-font${item.font}`,
          );
          proof.layout.push({
            ...item,
            ...geometry,
            screenshot: path.basename(file),
            visuallyReviewed: false,
            keyboardEvidence: "Focus plus short viewport emulation; physical keyboard NOT_RUN",
          });
          ensure(
            !geometry.horizontalOverflow && geometry.inputFocused && geometry.siteHeaderCount === 0,
            "CHAT_FOCUS_OR_OVERLAP_BOUNDARY_FAILED",
          );
          for (const key of ["input", "send"])
            ensure(
              geometry[key].top >= geometry.viewport.top - 1 &&
                geometry[key].bottom <= geometry.viewport.bottom + 1 &&
                geometry[key].top >= geometry.composer.top - 1 &&
                geometry[key].bottom <= geometry.composer.bottom + 1 &&
                geometry[key].left >= -1 &&
                geometry[key].right <= item.width + 1,
              "COMPOSER_CONTROL_OUTSIDE_VISIBLE_VIEWPORT",
            );
          ensure(
            geometry.scroll.height > 40 && geometry.scroll.bottom <= geometry.composer.top + 1,
            "MESSAGE_AND_COMPOSER_OVERLAP",
          );
        }
        await page.getByTestId("inquiry-message-input").fill("");
        await page.evaluate(() => {
          document.documentElement.style.fontSize = "";
        });
        await page.setViewportSize({ width: 1365, height: 900 });
      },
    );
  } finally {
    for (const role of [customer, counselor])
      await h.sessions
        .get(role)
        ?.context.setOffline(false)
        .catch(() => {});
    await step(
      "inquiry_original_messages_and_bookings_preserved_bounded_new_writes",
      customer,
      async () => {
        const after = await h.handle
          .sql`SELECT room_id,seq,sender_id,request_id,body,created_at FROM private.inquiry_messages ORDER BY room_id,seq`;
        const key = (row) => row.room_id + ":" + row.seq;
        const current = new Map(after.map((row) => [key(row), row]));
        ensure(
          original.every((row) => digest(current.get(key(row))) === digest(row)),
          "ORIGINAL_INQUIRY_MESSAGES_CHANGED",
        );
        const originalKeys = new Set(original.map(key));
        const added = after.filter((row) => !originalKeys.has(key(row)));
        ensure(
          added.length <= 4 &&
            added.every(
              (row) =>
                row.room_id === roomId &&
                Object.values(bodies).includes(row.body) &&
                [h.actorId(customer), h.actorId(counselor)].includes(row.sender_id),
            ),
          "UNPLANNED_CHAT_WRITES",
        );
        ensure(
          digest(
            (
              await h.handle
                .sql`SELECT COALESCE(jsonb_agg(to_jsonb(b) ORDER BY id),'[]'::jsonb) data FROM public.bookings b`
            )[0].data,
          ) === bookingHash,
          "BOOKINGS_CHANGED_BY_CHAT_CHECK",
        );
        proof.actualNewMessages = added.length;
        proof.actualSavedScenarios = [...written.keys()];
        proof.originalMessageRowsPreserved = original.length;
        proof.originalBookingsPreserved = true;
        proof.expectedOfflineFailuresSeparated = true;
      },
    );
  }
}

export async function main(configPath) {
  let h;
  let passed = false;
  try {
    h = await createHarness({ configPath, label: "inquiry-usability", minimumSql: 130 });
    await h.ready();
    await runInquiryUsability(h);
  } catch (error) {
    if (h)
      await h.step("inquiry_usability_unexpected", "customer_a", async () => {
        throw error;
      });
    else {
      console.log(
        JSON.stringify({
          status: "NOT_RUN",
          code: error.safeCode ?? error.code ?? "HARNESS_PREFLIGHT_FAILED",
          secretsPrinted: false,
        }),
      );
      return false;
    }
  } finally {
    if (h) {
      const proof = await h.finish();
      passed = proof.status === "PASS";
    }
  }
  return passed;
}
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  const index = process.argv.indexOf("--config");
  if (index < 0 || !process.argv[index + 1]) {
    console.error(
      "Usage: node scripts/e2e/inquiry-usability-flows.mjs --config <private-local-config.json>",
    );
    process.exitCode = 1;
  } else process.exitCode = (await main(process.argv[index + 1])) ? 0 : 1;
}
