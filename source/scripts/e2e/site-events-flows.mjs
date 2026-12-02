import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { app, createHarness, digest, readPrivateJson } from "./isolated-harness.mjs";

// Three owned synthetic events at most. All writes use real caller Auth through
// application actions or public RPCs; SQL is read-only identity/audit observation.
export async function runSiteEvents(h) {
  const { ensure, expect, ok, rpc, step, visit } = h;
  const migration = "supabase/migrations/20261030030000_reference_site_events.sql";
  ensure(
    h.handle.ledger.some(
      (r) =>
        r.file === migration && r.sha256 === digest(fs.readFileSync(path.join(app, migration))),
    ),
    "EVENT_SQL_NOT_APPLIED",
  );
  const statePath = path.join(h.config.outputDirectory, "events-owned-flow.local-secret.json");
  const list = async (role = "anonymous", extra = {}) =>
    ok(
      await rpc(role, "site_event_list", {
        _phase: "all",
        _query: "",
        _page: 1,
        _admin: role === "admin",
        ...extra,
      }),
      "EVENT_LIST",
    );
  const start = await list();
  const freshFixture = !fs.existsSync(statePath);
  const now = Date.parse(start.serverNow),
    day = 86400000;
  const state = freshFixture
    ? {
        schemaVersion: 1,
        projectId: h.target.projectId,
        syntheticOnly: true,
        ownerId: h.actorId("admin"),
        marker: "합성 행사 " + h.runId,
        completed: false,
        events: [
          ["ongoing", -day, day],
          ["upcoming", day, 2 * day],
          ["ended", -2 * day, -day],
        ].map(([phase, from, until]) => ({
          phase,
          id: null,
          startsAt: new Date(now + from).toISOString(),
          endsAt: new Date(now + until).toISOString(),
        })),
        attempts: [],
      }
    : readPrivateJson(statePath);
  ensure(
    state.schemaVersion === 1 &&
      state.projectId === h.target.projectId &&
      state.syntheticOnly &&
      state.ownerId === h.actorId("admin") &&
      state.events.length === 3,
    "EVENT_OWNED_STATE_MISMATCH",
  );
  const save = () =>
    fs.writeFileSync(statePath, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
  const attempt = {
    runId: h.runId,
    sourceFingerprint: h.proof.sourceFingerprint,
    appRequests: [],
    rpcRequests: [],
    readOnlyRequery: state.completed,
  };
  state.attempts.push(attempt);
  save();
  h.proof.events = {
    freshFixture,
    maximumNewEvents: 3,
    eventsCreatedThisRun: 0,
    directDatabaseWrites: 0,
    externalSends: 0,
    rewardWrites: 0,
    externalSources: 0,
    readOnlyRequery: state.completed,
    applicationMutations: [],
    boundary:
      "Synthetic curated images and trial-only event notices; Kakao share, invitation and reward acquisition NOT_RUN.",
  };
  const title = (e) => `${state.marker} ${e.phase}`;
  const managed = async (e) => {
    ensure(e.id, "EVENT_OWNED_ID_REQUIRED");
    const detail = ok(
      await rpc("admin", "site_event_get", { _id: e.id, _admin: true }),
      "EVENT_OWNED_READ",
    );
    ensure(
      detail.event.title === title(e) && detail.event.trialOnly === true,
      "EVENT_OWNED_CONTENT_CHANGED",
    );
    return detail.event;
  };
  const reject = (result, code, expected) => {
    h.reject(result, code);
    ensure(JSON.stringify(result.data).includes(expected), code + "_ERROR_KIND");
  };
  const recovered = (await list("admin", { _query: state.marker })).items;
  ensure(recovered.length <= 3, "EVENT_FIXTURE_BUDGET_EXCEEDED");
  for (const event of state.events) {
    const matches = recovered.filter((item) => item.title === title(event));
    ensure(matches.length <= 1, "EVENT_DUPLICATE_OWNED_TITLE");
    if (!event.id && matches[0]) {
      const [audit] = await h.handle
        .sql`SELECT count(*)::integer count FROM private.site_event_audit WHERE event_id=${matches[0].id}::uuid AND action='saved' AND revision=1 AND actor_id=${state.ownerId}::uuid`;
      ensure(audit.count === 1, "EVENT_OWNED_RECOVERY_AUDIT_REQUIRED");
      event.id = matches[0].id;
      save();
    }
    if (event.id) await managed(event);
  }
  const otherEvents = async () =>
    (
      await h.handle
        .sql`SELECT coalesce(jsonb_agg(to_jsonb(e) ORDER BY e.id),'[]') data FROM private.site_events e WHERE NOT EXISTS(SELECT 1 FROM private.site_event_revisions r WHERE r.event_id=e.id AND r.title LIKE ${state.marker + " %"})`
    )[0].data;
  const otherBefore = digest(await otherEvents());
  async function hydrated(locator) {
    await expect
      .poll(() =>
        locator.evaluate((el) => {
          const ready = Object.keys(el).some(
            (k) => k.startsWith("__reactProps$") && typeof el[k].onClick === "function",
          );
          const form = el.closest("form");
          return (
            ready ||
            (el.type === "submit" &&
              form &&
              Object.keys(form).some(
                (k) => k.startsWith("__reactProps$") && typeof form[k].onSubmit === "function",
              ))
          );
        }),
      )
      .toBe(true);
  }
  async function applicationClick(locator, label) {
    const page = h.sessions.get("admin").page;
    await h.fresh("admin", "event-app:" + label);
    await expect(locator).toBeEnabled();
    await hydrated(locator);
    const pending = page.waitForRequest(
      (r) =>
        r.method() === "POST" &&
        new URL(r.url()).origin === h.target.appOrigin &&
        new URL(r.url()).pathname.startsWith("/_server") &&
        r.postData()?.includes("requestId"),
    );
    await locator.click();
    const request = await pending,
      response = await request.response();
    ensure(
      response && response.status() !== 401 && response.status() < 500,
      "EVENT_APP_REQUEST_FAILED",
    );
    const captured = { path: new URL(request.url()).pathname, body: request.postData() };
    ensure(
      !/access_token|refresh_token|Bearer\s/i.test(captured.body),
      "EVENT_CAPTURE_CONTAINS_SESSION",
    );
    attempt.appRequests.push({ label, ...captured });
    h.proof.events.applicationMutations.push({
      label,
      responseStatus: response.status(),
      requestBodySha256: digest(captured.body),
    });
    save();
  }
  async function adminMenu() {
    const page = await visit("admin", "/mypage");
    await page.getByRole("link", { name: "관리자", exact: true }).click();
    await page.waitForURL((u) => u.pathname === "/admin");
    const link = page.getByRole("link", { name: "이벤트 관리", exact: true });
    await expect(link).toBeVisible();
    await link.click();
    await page.waitForURL((u) => u.pathname === "/admin/events");
    await expect(page.getByRole("heading", { name: "이벤트 관리", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "새 이벤트", exact: true })).toBeVisible();
    return page;
  }
  async function editor(event) {
    const page = await adminMenu();
    await page.getByLabel("이벤트 검색", { exact: true }).fill(state.marker);
    await page.getByRole("button", { name: "검색", exact: true }).click();
    await page.getByRole("button", { name: title(event), exact: true }).click();
    await expect(page.getByLabel("제목", { exact: true })).toHaveValue(title(event));
    return page;
  }
  async function publish(event, value, reason) {
    const page = await editor(event);
    await page.getByLabel("변경 사유", { exact: true }).fill(reason);
    await applicationClick(
      page.getByRole("button", { name: value ? "게시" : "게시 중단", exact: true }),
      value ? "publish" : "unpublish",
    );
    await expect.poll(async () => (await managed(event)).published).toBe(value);
  }
  async function make(event) {
    if (event.id) return;
    ensure((await list("admin", { _query: state.marker })).total < 3, "EVENT_FIXTURE_LIMIT");
    const page = await adminMenu();
    await page.getByRole("button", { name: "새 이벤트", exact: true }).click();
    for (const [label, value] of [
      ["제목", title(event)],
      ["짧은 소개", "합성 행사 안내"],
      ["본문", "합성 행사 본문\n두 번째 안내 문장"],
      ["유의사항", "시험 행사이며 실제 보상과 외부 발송이 없습니다."],
      ["변경 사유", "격리 환경의 기간별 정상 사용 검사"],
    ])
      await page.getByLabel(label, { exact: true }).fill(value);
    for (const [label, date] of [
      ["시작 시각", event.startsAt],
      ["종료 시각", event.endsAt],
    ]) {
      const value = await page.evaluate((value) => {
        const d = new Date(value);
        return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
      }, date);
      await page.getByLabel(label, { exact: true }).fill(value);
    }
    await applicationClick(
      page.getByRole("button", { name: "저장", exact: true }),
      "create-" + event.phase,
    );
    await expect
      .poll(async () => (await list("admin", { _query: title(event) })).items.length)
      .toBe(1);
    event.id = (await list("admin", { _query: title(event) })).items[0].id;
    h.proof.events.eventsCreatedThisRun++;
    save();
  }
  const [ongoing] = state.events;
  try {
    if (state.completed) {
      await step("event_completed_fixture_read_only_requery", "admin", async () => {
        for (const event of state.events) {
          ensure(!(await managed(event)).published, "EVENT_COMPLETED_FIXTURE_WAS_CHANGED");
          reject(
            await rpc("anonymous", "site_event_get", { _id: event.id }),
            "EVENT_COMPLETED_DRAFT_DENIED",
            "EVENT_NOT_FOUND",
          );
        }
        ensure(
          (await list("admin", { _query: state.marker })).total === 3,
          "EVENT_COMPLETED_COUNT",
        );
      });
      return;
    }
    await step("event_admin_menu_application_draft_and_private_preview", "admin", async () => {
      for (const event of state.events) {
        await make(event);
        const draft = await managed(event);
        if (!draft.published)
          reject(
            await rpc("anonymous", "site_event_get", { _id: event.id }),
            "EVENT_DRAFT_NOT_PUBLIC",
            "EVENT_NOT_FOUND",
          );
        ensure(draft.phase === event.phase, "EVENT_SERVER_PERIOD_MISMATCH");
      }
      ensure((await list("admin", { _query: state.marker })).total === 3, "EVENT_FIXTURE_COUNT");
    });
    ensure(
      state.events.every((e) => e.id),
      "EVENT_DRAFT_STEP_REQUIRED",
    );
    await step("event_application_publish_all_periods", "admin", async () => {
      for (const event of state.events) {
        if (!(await managed(event)).published) await publish(event, true, "합성 안내 게시");
        const page = await list("anonymous", { _phase: event.phase, _query: state.marker });
        ensure(
          page.total === 1 &&
            page.items[0].id === event.id &&
            page.items[0].trialOnly &&
            !Object.hasOwn(page.items[0], "body"),
          "EVENT_PUBLIC_PERIOD_LIST_MISMATCH",
        );
      }
    });
    await step(
      "event_public_menu_list_detail_back_query_and_guest_login_return",
      "anonymous",
      async () => {
        const page = await visit("anonymous", "/");
        const menu = page.getByRole("button", { name: "전체 메뉴", exact: true });
        await hydrated(menu);
        await menu.click();
        await page
          .getByRole("navigation", { name: "펼친 메뉴", exact: true })
          .getByRole("link", { name: "이벤트", exact: true })
          .click();
        await page.waitForURL((u) => u.pathname === "/events");
        await page.getByLabel("이벤트 검색", { exact: true }).fill(state.marker);
        await page.getByRole("button", { name: "검색", exact: true }).click();
        await page
          .getByRole("combobox", { name: "진행 상태", exact: true })
          .selectOption("ongoing");
        const link = page
          .getByRole("link")
          .filter({ has: page.getByRole("heading", { name: title(ongoing), exact: true }) });
        await link.click();
        await page.waitForURL((u) => u.pathname === "/events/" + ongoing.id);
        await expect(page.getByText("합성 행사 본문", { exact: false })).toBeVisible();
        const login = page.getByRole("link", { name: "로그인하고 링크 복사", exact: true });
        await expect(login).toBeVisible();
        const destination = new URL(
          await login.getAttribute("href"),
          h.target.appOrigin,
        ).searchParams.get("redirectTo");
        ensure(
          destination?.startsWith("/events/" + ongoing.id) &&
            new URL(destination, h.target.appOrigin).searchParams.get("query") === state.marker,
          "EVENT_LOGIN_RETURN_LOST",
        );
        await page.getByRole("link", { name: "다른 이벤트 보기", exact: true }).click();
        await page.waitForURL(
          (u) =>
            u.pathname === "/events" &&
            u.searchParams.get("query") === state.marker &&
            u.searchParams.get("phase") === "ongoing",
        );
        await expect(
          page.getByRole("heading", { name: title(ongoing), exact: true }),
        ).toBeVisible();
        h.proof.events.guestLoginHrefVerified = true;
        h.proof.events.externalKakaoLogin = "NOT_RUN";
      },
    );
    await step("event_public_authenticated_detail_copy_refresh_relogin", "customer_a", async () => {
      const route = `/events/${ongoing.id}?phase=ongoing&query=${encodeURIComponent(state.marker)}&page=1`;
      const session = h.sessions.get("customer_a"),
        page = await visit("customer_a", route);
      await session.context.grantPermissions(["clipboard-read", "clipboard-write"], {
        origin: h.target.appOrigin,
      });
      const copy = page.getByRole("button", { name: "링크 복사", exact: true });
      await expect(copy).toBeVisible();
      await hydrated(copy);
      await copy.click();
      await expect(page.getByText("링크를 복사했습니다.", { exact: true })).toBeVisible();
      const clipboard = await page.evaluate(() => navigator.clipboard.readText());
      ensure(
        new URL(clipboard).origin === h.target.appOrigin &&
          new URL(clipboard).pathname === "/events/" + ongoing.id,
        "EVENT_CLIPBOARD_WRONG_ORIGIN",
      );
      await page.reload();
      await expect(page.getByText("합성 행사 본문", { exact: false })).toBeVisible();
      await h.login("customer_a", session);
      await visit("customer_a", route);
      await expect(page.getByRole("button", { name: "링크 복사", exact: true })).toBeVisible();
    });
    await step("event_draft_edit_keeps_published_snapshot_until_republish", "admin", async () => {
      const previous = ok(
        await rpc("anonymous", "site_event_get", { _id: ongoing.id }),
        "EVENT_PUBLIC_BEFORE_EDIT",
      ).event;
      const page = await editor(ongoing);
      await page
        .getByRole("textbox", { name: "본문", exact: true })
        .fill("합성 수정 본문\n게시 전에는 공개되지 않는 문장");
      await page.getByLabel("변경 사유", { exact: true }).fill("합성 초안 변경 보존 검사");
      await expect(page.getByRole("button", { name: "게시", exact: true })).toBeDisabled();
      await applicationClick(page.getByRole("button", { name: "저장", exact: true }), "draft-edit");
      await expect.poll(async () => (await managed(ongoing)).body).toContain("합성 수정 본문");
      ensure(
        ok(
          await rpc("anonymous", "site_event_get", { _id: ongoing.id }),
          "EVENT_PUBLIC_DURING_DRAFT",
        ).event.body === previous.body,
        "EVENT_DRAFT_LEAKED",
      );
      await publish(ongoing, true, "합성 수정 내용 게시");
      ensure(
        ok(
          await rpc("anonymous", "site_event_get", { _id: ongoing.id }),
          "EVENT_PUBLIC_AFTER_REPUBLISH",
        ).event.body.includes("합성 수정 본문"),
        "EVENT_NEW_SNAPSHOT_NOT_PUBLISHED",
      );
    });
    await step(
      "event_actual_auth_roles_cannot_manage_or_forge_admin_read",
      "customer_b",
      async () => {
        const item = await managed(ongoing);
        for (const role of h.roles.filter((r) => r !== "admin")) {
          reject(
            await rpc(role, "site_event_get", { _id: ongoing.id, _admin: true }),
            "EVENT_PRIVATE_READ_DENIED_" + role,
            "SUPPORT_FORBIDDEN",
          );
          reject(
            await rpc(role, "site_event_publish", {
              _id: ongoing.id,
              _publish: false,
              _expected_revision: item.revision,
              _expected_publication_revision: item.publicationRevision,
              _reason: "합성 권한 검사",
              _request_id: randomUUID(),
            }),
            "EVENT_FORGED_PUBLISH_DENIED_" + role,
            "SUPPORT_FORBIDDEN",
          );
          const page = await visit(role, "/admin/events");
          await expect(
            page.getByText("관리자만 이벤트를 관리할 수 있습니다.", { exact: true }),
          ).toBeVisible();
        }
      },
    );
    await step(
      "event_real_postgresql_same_revision_publish_race_and_cached_retry",
      "admin",
      async () => {
        const item = await managed(ongoing);
        const args = {
          _id: ongoing.id,
          _publish: false,
          _expected_revision: item.revision,
          _expected_publication_revision: item.publicationRevision,
          _reason: "합성 동시 게시 중단 검사",
        };
        const requests = [randomUUID(), randomUUID()].map((_request_id) => ({
          ...args,
          _request_id,
        }));
        attempt.rpcRequests.push(...requests);
        save();
        const results = await Promise.all(
          requests.map((body) => rpc("admin", "site_event_publish", body)),
        );
        ensure(results.filter((r) => r.ok).length === 1, "EVENT_SAME_REVISION_RACE_WINNER_COUNT");
        const lost = results.findIndex((r) => !r.ok),
          won = 1 - lost;
        reject(results[lost], "EVENT_STALE_PUBLICATION_DENIED", "EVENT_CONFLICT");
        const after = await managed(ongoing);
        ensure(
          !after.published && after.publicationRevision === item.publicationRevision + 1,
          "EVENT_RACE_NOT_ATOMIC",
        );
        const cached = ok(
          await rpc("admin", "site_event_publish", requests[won]),
          "EVENT_SUCCESSFUL_REQUEST_RETRY",
        );
        ensure(
          cached.publicationRevision === after.publicationRevision &&
            (await managed(ongoing)).publicationRevision === after.publicationRevision,
          "EVENT_RETRY_DUPLICATED_MUTATION",
        );
        reject(
          await rpc("anonymous", "site_event_get", { _id: ongoing.id }),
          "EVENT_UNPUBLISHED_DETAIL_DENIED",
          "EVENT_NOT_FOUND",
        );
        await publish(ongoing, true, "합성 화면 검사 게시 복구");
      },
    );
    await step("event_public_empty_search_and_responsive_real_content", "anonymous", async () => {
      const page = await visit(
        "anonymous",
        `/events?phase=all&query=${encodeURIComponent(state.marker)}&page=9999`,
      );
      await expect(page.getByRole("heading", { name: title(ongoing), exact: true })).toBeVisible();
      await page.waitForURL((u) => u.searchParams.get("page") === "1");
      for (const width of [360, 390, 768, 1365]) {
        await page.setViewportSize({ width, height: 900 });
        await expect(
          page.getByRole("heading", { name: title(ongoing), exact: true }),
        ).toBeVisible();
        ensure(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
          "EVENT_HORIZONTAL_OVERFLOW_" + width,
        );
        await h.screenshot("anonymous", "list-" + width);
      }
      await page.setViewportSize({ width: 390, height: 900 });
      await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
      ensure(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        "EVENT_TEXT_ZOOM_OVERFLOW",
      );
      await h.screenshot("anonymous", "list-390-text200");
      await page.evaluate(() => (document.documentElement.style.fontSize = ""));
      const first = page
        .getByRole("link")
        .filter({ has: page.getByRole("heading", { name: title(ongoing), exact: true }) });
      await first.focus();
      await expect(first).toBeFocused();
      await page.keyboard.press("Enter");
      await page.waitForURL((u) => u.pathname === "/events/" + ongoing.id);
      await expect(page.getByText("합성 수정 본문", { exact: false })).toBeVisible();
      for (const width of [360, 390, 768, 1365]) {
        await page.setViewportSize({ width, height: 900 });
        ensure(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
          "EVENT_DETAIL_OVERFLOW_" + width,
        );
        await h.screenshot("anonymous", "detail-" + width);
      }
      await visit(
        "anonymous",
        `/events?phase=all&query=${encodeURIComponent(state.marker + " 없는내용")}&page=1`,
      );
      await expect(page.getByText("검색 결과가 없습니다.", { exact: true })).toBeVisible();
    });
  } finally {
    await step("event_preserve_owned_drafts_other_records_and_audit", "admin", async () => {
      if (!attempt.readOnlyRequery)
        for (const event of state.events) {
          if (!event.id) continue;
          if ((await managed(event)).published)
            await publish(event, false, "합성 행사 검사 종료 후 비공개 보존");
        }
      ensure(digest(await otherEvents()) === otherBefore, "EVENT_OTHER_RECORD_CHANGED");
      const [audit] = await h.handle
        .sql`SELECT count(DISTINCT e.id)::integer event_count,count(a.id)::integer audit_count,bool_and(a.actor_id=${state.ownerId}::uuid) only_owner FROM private.site_events e JOIN private.site_event_revisions r ON r.event_id=e.id AND r.revision=1 JOIN private.site_event_audit a ON a.event_id=e.id WHERE r.title LIKE ${state.marker + " %"}`;
      ensure(
        audit.event_count <= 3 && (audit.event_count === 0 || audit.only_owner === true),
        "EVENT_FIXTURE_BUDGET_OR_AUDIT_FAILURE",
      );
      h.proof.events.audit = audit;
      h.proof.events.ownedIds = state.events.map((e) => e.id);
      h.proof.events.otherEventsPreserved = true;
      state.completed =
        state.events.every((e) => e.id) &&
        h.proof.checks.every((c) => c.status === "PASS" || c.status === "RUNNING");
      attempt.finishedAt = new Date().toISOString();
      save();
    });
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  let h;
  try {
    const flag = process.argv.indexOf("--config");
    h = await createHarness({
      configPath: flag >= 0 ? process.argv[flag + 1] : process.argv[2],
      label: "site-events",
      minimumSql: 147,
    });
    await h.ready();
    await runSiteEvents(h);
  } catch (error) {
    if (h)
      await h.step("event_unexpected", "admin", async () => {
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
