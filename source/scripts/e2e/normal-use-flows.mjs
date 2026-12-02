import path from "node:path";
import { randomUUID } from "node:crypto";
import { createHarness, digest, readPrivateJson } from "./isolated-harness.mjs";
import { runConsultationNotes } from "./consultation-note-flows.mjs";

export async function runNormalUse(h) {
  const { step, ensure, ok, reject, expect, rpc, api, visit } = h;
  const customer = "customer_a",
    counselor = "assigned_counselor";
  const ownedNote = readPrivateJson(h.config.noteFixtureFile);
  ensure(
    ownedNote.projectId === h.target.projectId &&
      ownedNote.ownedNewFixture === true &&
      ownedNote.syntheticOnly === true &&
      ownedNote.noTriggerDisabled === true,
    "OWNED_NOTE_FIXTURE_REQUIRED",
  );
  const original = {};
  for (const table of [
    "public.bookings",
    "public.consultation_notes",
    "private.inquiry_messages",
    "private.inquiry_reports",
    "private.consultation_reviews",
    "private.qna_questions",
    "private.news_reports",
  ])
    original[table] = (
      await h.handle.sql.unsafe(
        `SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY to_jsonb(x)::text),'[]'::jsonb) data FROM ${table} x`,
      )
    )[0].data.filter((row) =>
      table === "public.bookings"
        ? row.id !== ownedNote.id
        : table === "public.consultation_notes"
          ? row.booking_id !== ownedNote.id
          : true,
    );
  h.proof.ownedNewNoteFixtureExcludedFromOldFixtureSnapshot = ownedNote.id;
  h.proof.writePlan = {
    newSyntheticNoteBookings: 0,
    preparedOwnedNoteBookings: 1,
    consultationNotes: 2,
    customerMessages: 2,
    counselorMessages: 2,
    choiceRecords: 3,
    newQuestions: 0,
    newsReports: 0,
    oldFixtureBodiesChanged: false,
    realPayments: 0,
  };
  const marker = "합성 정상 이용 " + h.runId;
  let roomId, firstSeq, replySeq;
  const savedChoices = [],
    rt = [],
    events = new Map(),
    statuses = new Map();
  let originalCatalog;
  async function awaitHydrated(locator) {
    await expect
      .poll(() =>
        locator.evaluate((el) =>
          Object.keys(el).some(
            (k) => k.startsWith("__reactProps$") && typeof el[k].onClick === "function",
          ),
        ),
      )
      .toBe(true);
  }
  async function restoreCatalog() {
    if (!originalCatalog) return;
    const current = ok(
      await rpc("admin", "play_catalog_list", { _manage: true }),
      "CATALOG_RESTORE_READ",
    ).items.find((x) => x.key === originalCatalog.key);
    if (
      ["title", "introduction", "enabled", "visible", "sortOrder"].some(
        (k) => current[k] !== originalCatalog[k],
      )
    )
      ok(
        await rpc("admin", "play_catalog_save", {
          _key: current.key,
          _title: originalCatalog.title,
          _introduction: originalCatalog.introduction,
          _enabled: originalCatalog.enabled,
          _visible: originalCatalog.visible,
          _sort_order: originalCatalog.sortOrder,
          _expected_revision: current.revision,
          _reason: marker + " 원래 제공 상태 복원",
          _request_id: randomUUID(),
        }),
        "CATALOG_RESTORE",
      );
  }
  try {
    await step("new_data_write_budget_and_existing_fixture_identity", customer, async () => {
      for (const role of [customer, counselor]) {
        const [quota] = await h.handle
          .sql`SELECT now() server_time,count(*) FILTER(WHERE created_at>now()-interval '1 minute')::int minute_count,count(*)::int hour_count FROM private.inquiry_messages WHERE sender_id=${h.actorId(role)} AND created_at>now()-interval '1 hour'`;
        ensure(
          quota.minute_count + 2 <= 20 && quota.hour_count + 2 <= 60,
          "CHAT_QUOTA_INSUFFICIENT",
        );
        h.proof.quotas ??= [];
        h.proof.quotas.push({
          role,
          serverTime: quota.server_time,
          messagesLastMinute: quota.minute_count,
          messagesLastHour: quota.hour_count,
          planned: 2,
        });
      }
      const rows = await h.handle
        .sql`SELECT id FROM private.inquiry_rooms WHERE customer_id=${h.actorId(customer)} AND counselor_id=${h.fixture.assignedCounselorId}`;
      ensure(rows.length === 1, "EXISTING_ROOM_REQUIRED");
      roomId = rows[0].id;
      for (const role of [customer, counselor])
        ensure(
          ok(await rpc(role, "get_inquiry_messages", { _room_id: roomId }), "PARTICIPANT_ROOM").room
            .canSend,
          "PARTICIPANT_SEND_BLOCKED",
        );
      const count = ok(await rpc(customer, "play_my_sessions"), "PLAY_RECORD_CAPACITY").items
        .length;
      ensure(count + 3 <= 100, "PLAY_RECORD_LIMIT");
      originalCatalog = ok(
        await rpc("admin", "play_catalog_list", { _manage: true }),
        "CATALOG_BEFORE",
      ).items.find((x) => x.key === "forest-story");
      ensure(originalCatalog?.enabled && originalCatalog.visible, "FOREST_AVAILABLE_REQUIRED");
      h.proof.originalFixtureCounts = Object.fromEntries(
        Object.entries(original).map(([t, rows]) => [t, rows.length]),
      );
    });
    await step(
      "chat_fresh_valid_role_realtime_subscriptions_and_nonparticipant_API_denial",
      customer,
      async () => {
        ensure(roomId, "ROOM_REQUIRED");
        for (const role of h.roles) {
          const client = await h.createRealtimeClient(role);
          rt.push(client);
          events.set(role, []);
          client
            .channel("normal-use-" + h.runId + "-" + role)
            .on(
              "postgres_changes",
              {
                event: "INSERT",
                schema: "public",
                table: "inquiry_events",
                filter: "room_id=eq." + roomId,
              },
              (payload) => events.get(role).push(payload.new),
            )
            .subscribe((status) => statuses.set(role, status));
        }
        await expect.poll(() => h.roles.every((r) => statuses.get(r) === "SUBSCRIBED")).toBe(true);
        for (const role of ["customer_b", "unrelated_counselor", "admin", "ops_viewer"]) {
          reject(
            await rpc(role, "get_inquiry_messages", { _room_id: roomId }),
            "NONPARTICIPANT_CHAT_DENIED",
          );
          ensure(
            ok(
              await api(role, "/rest/v1/inquiry_events?room_id=eq." + roomId),
              "NONPARTICIPANT_EVENT_QUERY",
            ).length === 0,
            "PRIVATE_REALTIME_EVENT_ROWS_HIDDEN",
          );
        }
      },
    );
    await step(
      "chat_new_customer_message_application_save_and_unread_then_open",
      customer,
      async () => {
        const page = await visit(customer, "/messages/" + roomId);
        await visit(counselor, "/mypage");
        await page.getByTestId("inquiry-message-input").fill(marker + " 고객 첫 문의");
        await h.fresh(customer, "chat_customer_UI_send");
        await page.getByTestId("inquiry-send").click();
        await expect(
          page.getByTestId("inquiry-message-body").filter({ hasText: marker + " 고객 첫 문의" }),
        ).toHaveCount(1);
        const rows = await h.handle
          .sql`SELECT seq FROM private.inquiry_messages WHERE room_id=${roomId} AND body=${marker + " 고객 첫 문의"}`;
        ensure(rows.length === 1, "ONE_NEW_MESSAGE");
        firstSeq = Number(rows[0].seq);
        await expect
          .poll(
            async () =>
              ok(await rpc(counselor, "list_inquiry_rooms"), "COUNSELOR_INBOX_UNREAD").items.find(
                (r) => r.id === roomId,
              )?.unreadCount,
          )
          .toBeGreaterThan(0);
        const peer = await visit(counselor, "/messages/" + roomId);
        await expect(
          peer.getByTestId("inquiry-message-body").filter({ hasText: marker + " 고객 첫 문의" }),
        ).toHaveCount(1);
        await expect
          .poll(
            async () =>
              ok(await rpc(counselor, "list_inquiry_rooms"), "COUNSELOR_INBOX_READ").items.find(
                (r) => r.id === roomId,
              )?.unreadCount,
          )
          .toBe(0);
      },
    );
    await step("chat_live_customer_message_counselor_receives_and_replies", counselor, async () => {
      const page = h.sessions.get(customer).page,
        peer = h.sessions.get(counselor).page;
      await page.getByTestId("inquiry-message-input").fill(marker + " 고객 실시간 문의");
      await h.fresh(customer, "chat_customer_live_send");
      await page.getByTestId("inquiry-send").click();
      await expect(
        peer.getByTestId("inquiry-message-body").filter({ hasText: marker + " 고객 실시간 문의" }),
      ).toHaveCount(1);
      await peer.getByTestId("inquiry-message-input").fill(marker + " 상담사 답장");
      await h.fresh(counselor, "chat_counselor_UI_reply");
      await peer.getByTestId("inquiry-send").click();
      await expect(
        page.getByTestId("inquiry-message-body").filter({ hasText: marker + " 상담사 답장" }),
      ).toHaveCount(1);
      const rows = await h.handle
        .sql`SELECT seq FROM private.inquiry_messages WHERE room_id=${roomId} AND body=${marker + " 상담사 답장"}`;
      ensure(rows.length === 1, "ONE_REPLY");
      replySeq = Number(rows[0].seq);
      await expect
        .poll(() =>
          events
            .get(customer)
            .some((e) => Number(e.message_seq) === replySeq && e.kind === "message"),
        )
        .toBe(true);
      await expect
        .poll(() =>
          events
            .get(counselor)
            .some((e) => Number(e.message_seq) === firstSeq && e.kind === "message"),
        )
        .toBe(true);
      for (const role of ["customer_b", "unrelated_counselor", "admin", "ops_viewer"]) {
        await h.fresh(role, "realtime_nonparticipant_zero_after_positive_delivery");
        ensure(events.get(role).length === 0, "NONPARTICIPANT_REALTIME_LEAK");
      }
      ensure(
        [...events.values()].flat().every((e) => !("body" in e) && !("sender_id" in e)),
        "REALTIME_PAYLOAD_IS_REDACTED",
      );
      h.proof.realtime = {
        actualClients: h.roles.length,
        positiveCustomerAndCounselorDelivery: true,
        nonparticipantNewEvents: 0,
        validSessionsRechecked: true,
        payloadHasPrivateBody: false,
      };
    });
    await step(
      "chat_disconnect_missed_message_catchup_and_relogin_persistence",
      customer,
      async () => {
        const session = h.sessions.get(customer),
          page = session.page,
          peer = h.sessions.get(counselor).page;
        await page.evaluate(async () => {
          const { supabase } = await import("/src/integrations/supabase/client.ts");
          await supabase.realtime.disconnect();
        });
        await session.context.setOffline(true);
        try {
          await peer.getByTestId("inquiry-message-input").fill(marker + " 재연결 확인 답장");
          await h.fresh(counselor, "chat_offline_peer_send");
          await peer.getByTestId("inquiry-send").click();
          await expect(
            peer
              .getByTestId("inquiry-message-body")
              .filter({ hasText: marker + " 재연결 확인 답장" }),
          ).toHaveCount(1);
          await expect(
            page
              .getByTestId("inquiry-message-body")
              .filter({ hasText: marker + " 재연결 확인 답장" }),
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
          page
            .getByTestId("inquiry-message-body")
            .filter({ hasText: marker + " 재연결 확인 답장" }),
        ).toHaveCount(1);
        const catchup = ok(
          await rpc(customer, "get_inquiry_messages", { _room_id: roomId, _after_seq: replySeq }),
          "MISSED_MESSAGES_API",
        );
        ensure(
          catchup.messages.some((m) => m.body === marker + " 재연결 확인 답장"),
          "MISSED_MESSAGE_PERSISTED",
        );
        for (const client of rt) await client.removeAllChannels();
        await h.login(customer, session);
        await visit(customer, "/messages/" + roomId);
        for (const body of ["고객 첫 문의", "고객 실시간 문의", "상담사 답장", "재연결 확인 답장"])
          await expect(
            page.getByTestId("inquiry-message-body").filter({ hasText: marker + " " + body }),
          ).toHaveCount(1);
        await expect
          .poll(
            async () =>
              ok(await rpc(customer, "list_inquiry_rooms"), "CUSTOMER_FINAL_UNREAD").items.find(
                (r) => r.id === roomId,
              )?.unreadCount,
          )
          .toBe(0);
        await h.screenshot(customer, "chat-persisted");
      },
    );
    await runConsultationNotes(h, { complete: true });
    const stories = [
      ["forest-story", "바람의 숲", ["햇빛이 비치는 길", "작은 지도", "고마운 인사"]],
      ["night-story", "별빛 산책", ["조용한 시간", "오늘의 고마움", "천천히 숨 쉬기"]],
      ["small-luck", "작은 행운", ["아침 시작", "아주 작게", "시작한 용기"]],
    ];
    for (const [key, title, choices] of stories)
      await step("choice_" + key + "_start_finish_save_reload_relogin", customer, async () => {
        let page = await visit(customer, "/play");
        const card = page
          .locator("main article")
          .filter({ has: page.getByRole("heading", { name: title, exact: true }) });
        await card.getByRole("link", { name: "시작하기", exact: true }).click();
        await page.waitForURL((u) => u.pathname === "/play/" + key);
        for (const option of choices) {
          const button = page.getByRole("button", { name: option, exact: true });
          await expect(button).toBeVisible();
          await awaitHydrated(button);
          await button.click();
        }
        await expect(
          page.getByRole("heading", { name: "내가 고른 이야기", exact: true }),
        ).toBeVisible();
        await h.fresh(customer, "choice_UI_save");
        await page.getByRole("button", { name: "기록 저장", exact: true }).click();
        await page.waitForURL((u) => u.searchParams.has("recordId"));
        const id = new URL(page.url()).searchParams.get("recordId");
        savedChoices.push({ key, id });
        ensure(
          ok(
            await rpc(customer, "play_get_session", { _id: id }),
            "STORY_SAVED",
          ).state.answers.join(",") === "0,0,0",
          "STORY_ANSWERS_SAVED",
        );
        await page.reload();
        await expect(
          page.getByRole("heading", { name: "내가 고른 이야기", exact: true }),
        ).toBeVisible();
        await h.login(customer, h.sessions.get(customer));
        page = await visit(customer, "/play/" + key + "?recordId=" + id);
        await expect(
          page.getByRole("heading", { name: "내가 고른 이야기", exact: true }),
        ).toBeVisible();
        reject(
          await rpc("customer_b", "play_get_session", { _id: id }),
          "STORY_FOREIGN_OWNER_DENIED",
        );
        for (const width of [360, 390, 768, 1365]) {
          await page.setViewportSize({ width, height: 900 });
          ensure(
            await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
            "STORY_HORIZONTAL_OVERFLOW",
          );
          await page.getByRole("button", { name: "기록 저장", exact: true }).focus();
          await expect(page.getByRole("button", { name: "기록 저장", exact: true })).toBeFocused();
          await h.screenshot(customer, key + "-result-" + width);
        }
        await page.setViewportSize({ width: 390, height: 900 });
        await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
        ensure(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
          "STORY_200FONT_OVERFLOW",
        );
        await h.screenshot(customer, key + "-result-font200");
        await page.evaluate(() => (document.documentElement.style.fontSize = ""));
        await page.setViewportSize({ width: 1365, height: 900 });
      });
    await step(
      "admin_menu_to_play_management_save_customer_reflection_back_and_existing_record_rights",
      "admin",
      async () => {
        const page = await visit("admin", "/admin");
        const link = page.getByRole("link", { name: "놀이터 관리", exact: true });
        await expect(link).toBeVisible();
        await link.click();
        await page.waitForURL((u) => u.pathname === "/admin/content");
        let row = page
          .locator("form")
          .filter({ has: page.getByRole("heading", { name: originalCatalog.title, exact: true }) });
        await row.getByLabel("제공하기", { exact: true }).uncheck();
        await row.getByLabel("변경 사유", { exact: true }).fill(marker + " 제공 중단 확인");
        await h.fresh("admin", "catalog_UI_save");
        await row.getByRole("button", { name: "설정 저장", exact: true }).click();
        await expect
          .poll(async () =>
            ok(await rpc("anonymous", "play_catalog_list"), "PUBLIC_CATALOG_AFTER_STOP").items.some(
              (x) => x.key === "forest-story",
            ),
          )
          .toBe(false);
        const user = await visit(customer, "/play");
        await expect(
          user.locator("main article").filter({
            has: user.getByRole("heading", { name: originalCatalog.title, exact: true }),
          }),
        ).toHaveCount(0);
        const own = savedChoices.find((x) => x.key === "forest-story");
        ensure(own, "EXISTING_FOREST_RECORD");
        ensure(
          ok(
            await rpc(customer, "play_get_session", { _id: own.id }),
            "OLD_STORY_OWNER_READ_AFTER_STOP",
          ).state.answers.length === 3,
          "OLD_RECORD_RIGHTS_PRESERVED",
        );
        await expect(
          user
            .locator("article")
            .filter({ has: user.getByText("3/3 선택", { exact: true }) })
            .first(),
        ).toBeVisible();
        reject(
          await rpc(customer, "play_save_session", {
            _id: null,
            _key: "forest-story",
            _state: { answers: [] },
            _expected_revision: 0,
            _request_id: randomUUID(),
          }),
          "STOPPED_NEW_USE_DENIED",
        );
        await page.goBack();
        await page.waitForURL((u) => u.pathname === "/admin");
        await visit("admin", "/mypage");
        await page.getByRole("link", { name: "놀이터 관리", exact: true }).click();
        await page.waitForURL((u) => u.pathname === "/admin/content");
        await restoreCatalog();
        await expect
          .poll(async () =>
            ok(await rpc("anonymous", "play_catalog_list"), "PUBLIC_CATALOG_RESTORED").items.some(
              (x) => x.key === "forest-story",
            ),
          )
          .toBe(true);
        for (const role of [customer, counselor, "ops_viewer"]) {
          const other = await visit(role, "/mypage");
          await expect(other.getByRole("link", { name: "놀이터 관리", exact: true })).toHaveCount(
            0,
          );
          reject(
            await rpc(role, "play_catalog_list", { _manage: true }),
            "NONADMIN_CATALOG_FORBIDDEN",
          );
        }
      },
    );
    await step("ordinary_visitors_admin_menus_and_direct_editor_protection", customer, async () => {
      for (const role of [
        "customer_a",
        "customer_b",
        "assigned_counselor",
        "unrelated_counselor",
        "ops_viewer",
        "anonymous",
      ]) {
        const page = await visit(role, "/mypage");
        for (const name of ["관리자", "놀이터 관리", "상담사 공개"])
          await expect(page.getByRole("link", { name, exact: true })).toHaveCount(0);
        await visit(role, "/admin/content");
        if (role === "anonymous")
          await expect
            .poll(
              async () =>
                new URL(page.url()).pathname === "/login" ||
                (await page.getByText("관리자만 이용할 수 있습니다.", { exact: true }).isVisible()),
            )
            .toBe(true);
        else
          await expect(
            page.getByText("관리자만 이용할 수 있습니다.", { exact: true }),
          ).toBeVisible();
        await expect(page.getByRole("button", { name: "설정 저장", exact: true })).toHaveCount(0);
        const result = await rpc(role, "play_catalog_list", { _manage: true });
        if (role === "anonymous")
          ensure(
            !result.ok && [400, 401, 403].includes(result.status),
            "SIGNED_OUT_ADMIN_QUERY_DENIED",
          );
        else reject(result, "VALID_NONADMIN_CATALOG_DENIED");
      }
    });
    await step("choice_own_records_delete_via_UI_and_relogin_absence", customer, async () => {
      ensure(savedChoices.length === 3, "ALL_STORIES_REQUIRED");
      const page = await visit(customer, "/play");
      for (const item of savedChoices) {
        const row = page
          .locator("article")
          .filter({ has: page.locator(`a[href*="recordId=${item.id}"]`) });
        await expect(row).toHaveCount(1);
        page.once("dialog", (dialog) => dialog.accept());
        await h.fresh(customer, "story_delete_UI");
        await row.getByRole("button", { name: "기록 삭제", exact: true }).click();
        await expect(row).toHaveCount(0);
        reject(
          await rpc(customer, "play_get_session", { _id: item.id }),
          "DELETED_STORY_UNAVAILABLE",
        );
      }
      await h.login(customer, h.sessions.get(customer));
      await visit(customer, "/play");
      const records = ok(await rpc(customer, "play_my_sessions"), "RELOGIN_STORY_LIST");
      ensure(
        savedChoices.every((item) => !records.items.some((row) => row.id === item.id)),
        "DELETION_PERSISTED",
      );
      h.proof.threeStories = savedChoices.map((row) => ({
        key: row.key,
        saved: true,
        refreshed: true,
        reloggedIn: true,
        deletedThroughUi: true,
      }));
    });
    await step("normal_use_four_widths_large_text_keyboard_and_screenshots", customer, async () => {
      const page = await visit(customer, "/messages/" + roomId);
      h.proof.layoutChecks = [];
      for (const width of [360, 390, 768, 1365]) {
        await page.setViewportSize({ width, height: 900 });
        await expect(page.getByTestId("inquiry-message-input")).toBeVisible();
        await page.getByTestId("inquiry-message-input").focus();
        ensure(
          await page
            .getByTestId("inquiry-message-input")
            .evaluate((el) => document.activeElement === el),
          "CHAT_KEYBOARD_FOCUS",
        );
        ensure(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
          "CHAT_HORIZONTAL_OVERFLOW",
        );
        await h.screenshot(customer, "chat-" + width);
        h.proof.layoutChecks.push({
          page: "chat",
          width,
          keyboardFocus: true,
          horizontalOverflow: false,
        });
      }
      await page.setViewportSize({ width: 390, height: 900 });
      await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
      await h.screenshot(customer, "chat-font200-390");
      h.proof.largeTextOverflow = await page.evaluate(() => ({
        width: innerWidth,
        scrollWidth: document.documentElement.scrollWidth,
        elements: [...document.querySelectorAll("body *")]
          .filter((el) => el.getBoundingClientRect().right > innerWidth + 1)
          .slice(0, 12)
          .map((el) => ({
            tag: el.tagName,
            testId: el.getAttribute("data-testid"),
            className: el.getAttribute("class"),
            right: el.getBoundingClientRect().right,
          })),
      }));
      ensure(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        "CHAT_200FONT_OVERFLOW",
      );
      await page.evaluate(() => (document.documentElement.style.fontSize = ""));
    });
  } finally {
    await step("restore_only_owned_catalog_toggle_and_preserve_old_fixtures", "admin", async () => {
      await restoreCatalog();
      for (const [table, before] of Object.entries(original)) {
        const after = (
          await h.handle.sql.unsafe(
            `SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY to_jsonb(x)::text),'[]'::jsonb) data FROM ${table} x`,
          )
        )[0].data;
        const identity = (row) =>
          table === "private.inquiry_messages" ? row.room_id + ":" + row.seq : row.id;
        const current = new Map(after.map((row) => [identity(row), row]));
        ensure(
          before.every((row) => digest(current.get(identity(row))) === digest(row)),
          "OLD_FIXTURE_CHANGED_" + table,
        );
      }
      h.proof.originalFixtureBodiesPreserved = true;
      h.proof.newDataDeletedForQuota = false;
      h.proof.realPayments = 0;
    });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  const index = process.argv.indexOf("--config");
  let h;
  try {
    h = await createHarness({
      configPath: process.argv[index + 1],
      label: "normal-use",
      minimumSql: 120,
    });
    await h.ready();
    await runNormalUse(h);
  } catch (error) {
    if (h)
      await h.step("normal_use_unexpected", "admin", async () => {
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
      process.exitCode = 1;
    }
  } finally {
    if (h) {
      const result = await h.finish();
      process.exitCode = result.status === "PASS" ? 0 : 1;
    }
  }
}
