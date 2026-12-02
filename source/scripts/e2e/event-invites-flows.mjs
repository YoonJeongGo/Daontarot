import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { app, createHarness, digest, readPrivateJson } from "./isolated-harness.mjs";
import { localLoginAtReturn, localLogoutPage } from "./local-login-return.mjs";

// Explicit bounded synthetic preparation, then real caller application/Auth paths.
// No SQL writes, new users, rewards, external sends or operating data changes.
export async function runEventInvites(h) {
  const { ensure, expect, step, rpc, ok, visit } = h;
  const migration = "supabase/migrations/20261030060000_reference_event_invites.sql";
  ensure(
    h.handle.ledger.some(
      (row) =>
        row.file === migration && row.sha256 === digest(fs.readFileSync(path.join(app, migration))),
    ),
    "INVITES_SQL_NOT_APPLIED",
  );
  const stateFile = path.join(h.config.outputDirectory, "event-invites-owned.local-secret.json");
  const fresh = !fs.existsSync(stateFile);
  const state = fresh
    ? {
        schemaVersion: 1,
        projectId: h.target.projectId,
        ownerId: h.actorId("admin"),
        syntheticOnly: true,
        marker: "합성 초대 " + h.runId,
        events: ["ongoing", "upcoming", "ended"].map((phase) => ({
          phase,
          id: null,
          saveRequest: randomUUID(),
          publishRequest: randomUUID(),
        })),
        requests: {},
        completed: false,
      }
    : readPrivateJson(stateFile);
  ensure(
    state.schemaVersion === 1 &&
      state.projectId === h.target.projectId &&
      state.ownerId === h.actorId("admin") &&
      state.syntheticOnly &&
      state.events.length === 3,
    "INVITES_STATE_OWNERSHIP",
  );
  const save = () =>
    fs.writeFileSync(stateFile, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
  const request = (key) => {
    if (!state.requests[key]) {
      state.requests[key] = randomUUID();
      save();
    }
    return state.requests[key];
  };
  save();
  const proof = (h.proof.eventInvites = {
    ruleVersion: "event-invite-local-v1",
    maximumNewEvents: 3,
    newEvents: 0,
    newCodes: 0,
    newParticipations: 0,
    freshConcurrentJoin: false,
    existingRequery: state.completed,
    preparation: "AUTHENTICATED_ADMIN_RPC_SEPARATE_FROM_CUSTOMER_APPLICATION",
    directDatabaseWrites: 0,
    newUsers: 0,
    rewardWrites: 0,
    externalSends: 0,
    applicationMutations: [],
    fixtureEventIds: state.events.map((e) => e.id).filter(Boolean),
  });
  const rejected = (r, code) => {
    h.reject(r, code);
    ensure(JSON.stringify(r.data).includes(code), code + "_EXACT_ERROR_REQUIRED");
  };
  const dash = (role, code = null) =>
    rpc(role, "event_invite_dashboard", { _event_id: state.events[0].id, _code: code }).then((r) =>
      ok(r, "INVITE_DASHBOARD"),
    );
  const admin = () =>
    rpc("admin", "event_invite_admin", { _event_id: state.events[0].id, _page: 1 }).then((r) =>
      ok(r, "INVITE_ADMIN"),
    );
  const route = (code) => {
    const query = new URLSearchParams({ phase: "ongoing", query: state.marker, page: "1" });
    if (code) query.set("invite", code);
    return `/events/${state.events[0].id}?${query}`;
  };
  const moneyBefore = digest(
    (
      await h.handle
        .sql`SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.id),'[]') data FROM private.benefit_events x`
    )[0].data,
  );
  async function click(page, locator, label) {
    await expect(locator).toBeEnabled();
    await expect
      .poll(() =>
        locator.evaluate(
          (el) =>
            Object.keys(el).some(
              (k) => k.startsWith("__reactProps$") && typeof el[k].onClick === "function",
            ) || el.type === "submit",
        ),
      )
      .toBe(true);
    const pending = page.waitForRequest(
      (r) =>
        r.method() === "POST" &&
        new URL(r.url()).origin === h.target.appOrigin &&
        new URL(r.url()).pathname.startsWith("/_server") &&
        r.postData()?.includes("requestId"),
    );
    await locator.click();
    const req = await pending,
      res = await req.response();
    ensure(res && res.status() !== 401 && res.status() < 500, "INVITE_APPLICATION_ACTION_FAILED");
    proof.applicationMutations.push({
      label,
      httpStatus: res.status(),
      requestBodySha256: digest(req.postData()),
      path: new URL(req.url()).pathname,
    });
  }
  try {
    await step("invite_owned_fixture_preparation_or_retained_requery", "admin", async () => {
      const existing = ok(
        await rpc("admin", "site_event_list", {
          _query: state.marker,
          _phase: "all",
          _page: 1,
          _admin: true,
        }),
        "INVITE_PREP_LIST",
      );
      ensure(existing.total <= 3, "INVITE_EVENT_BUDGET");
      const now = Date.parse(existing.serverNow),
        day = 86400000;
      for (const event of state.events) {
        if (!event.startsAt) {
          const range =
            event.phase === "ongoing"
              ? [-day, day]
              : event.phase === "upcoming"
                ? [day, 2 * day]
                : [-2 * day, -day];
          event.startsAt = new Date(now + range[0]).toISOString();
          event.endsAt = new Date(now + range[1]).toISOString();
          save();
        }
        if (!event.id) {
          const made = ok(
            await rpc("admin", "site_event_save", {
              _id: null,
              _title: `${state.marker} ${event.phase}`,
              _summary: "초대 참여 시험",
              _body: "격리 환경의 비금전 초대 참여",
              _terms: "방문·로그인과 참여를 구분합니다. 실제 보상은 없습니다.",
              _image_key: "stars",
              _starts_at: event.startsAt,
              _ends_at: event.endsAt,
              _expected_revision: 0,
              _reason: "승인된 전용 합성 행사 준비",
              _request_id: event.saveRequest,
            }),
            "INVITE_PREP_CREATE",
          );
          event.id = made.id;
          proof.newEvents++;
          save();
        }
        const detail = ok(
          await rpc("admin", "site_event_get", { _id: event.id, _admin: true }),
          "INVITE_PREP_IDENTITY",
        );
        ensure(
          detail.event.title === `${state.marker} ${event.phase}` && detail.event.trialOnly,
          "INVITE_OWNED_EVENT_CHANGED",
        );
        if (!state.completed && !event.published) {
          const result = ok(
            await rpc("admin", "site_event_publish", {
              _id: event.id,
              _publish: true,
              _expected_revision: 1,
              _expected_publication_revision: 0,
              _reason: "전용 합성 행사 게시",
              _request_id: event.publishRequest,
            }),
            "INVITE_PREP_PUBLISH",
          );
          event.published = true;
          event.publicationRevision = result.publicationRevision;
          save();
        }
      }
      proof.fixtureEventIds = state.events.map((e) => e.id);
    });
    if (state.completed) {
      await step("invite_completed_owned_state_read_only_not_new_writes", "admin", async () => {
        const data = await admin();
        ensure(data.codes.length === 2 && data.participants.length === 2, "INVITE_REQUERY_COUNTS");
        ensure(
          data.codes.every((c) => c.state === "revoked") &&
            data.participants.every((p) => p.state === "cancelled"),
          "INVITE_REQUERY_TERMINAL_STATE",
        );
        for (const role of ["customer_a", "customer_b"]) {
          const value = await dash(role);
          ensure(
            value.ownCode?.state === "revoked" && value.participation?.state === "cancelled",
            "INVITE_OWNER_REQUERY",
          );
        }
      });
      return;
    }
    await step(
      "invite_customer_code_issue_menu_application_and_owner_uniqueness",
      "customer_a",
      async () => {
        let data = await dash("customer_a");
        const page = await visit("customer_a", route());
        if (!data.ownCode) {
          await click(
            page,
            page.getByRole("button", { name: "초대 코드 만들기", exact: true }),
            "customer_a_issue",
          );
          await expect.poll(async () => !!(await dash("customer_a")).ownCode).toBe(true);
          proof.newCodes++;
        }
        data = await dash("customer_a");
        state.codeA = data.ownCode;
        save();
        await expect(page.getByRole("textbox", { name: "내 초대 코드", exact: true })).toHaveValue(
          state.codeA.code,
        );
        const repeated = ok(
          await rpc("customer_a", "event_invite_issue", {
            _event_id: state.events[0].id,
            _request_id: request("repeat-issue"),
          }),
          "INVITE_REPEAT_ISSUE",
        );
        ensure(repeated.ownCode.id === state.codeA.id, "INVITE_OWNER_UNIQUENESS");
        await page.reload();
        await expect(page.getByRole("textbox", { name: "내 초대 코드", exact: true })).toHaveValue(
          state.codeA.code,
        );
      },
    );
    await step(
      "invite_anonymous_visit_real_login_return_explicit_application_join",
      "anonymous",
      async () => {
        const page = await visit("anonymous", "/");
        await localLogoutPage(h, page);
        await page.goto(h.target.appOrigin + route(state.codeA.code));
        const link = page.getByRole("link", { name: "로그인하고 참여", exact: true });
        await expect(link).toBeVisible();
        await link.click();
        await page.waitForURL(
          (u) =>
            u.pathname === "/login" && u.searchParams.get("redirectTo") === route(state.codeA.code),
        );
        await localLoginAtReturn(h, page, "customer_b");
        await page.waitForURL(
          (u) =>
            u.pathname === `/events/${state.events[0].id}` &&
            u.searchParams.get("invite") === state.codeA.code,
        );
        let data = await dash("customer_b", state.codeA.code);
        if (!data.participation) {
          const button = page.getByRole("button", { name: "참여하기", exact: true });
          await expect(button).toBeDisabled();
          await page
            .getByRole("checkbox", {
              name: "이벤트 유의사항과 시험 참여 기준을 확인했습니다.",
              exact: true,
            })
            .check();
          await click(page, button, "customer_b_join");
          await expect
            .poll(async () => (await dash("customer_b")).participation?.state)
            .toBe("joined");
          proof.newParticipations++;
        }
        data = await dash("customer_b");
        state.participantB = data.participation;
        save();
        await expect(page.getByText("참여 완료 · 시험 조건 충족", { exact: true })).toBeVisible();
        await page.reload();
        await expect(page.getByText("참여 완료 · 시험 조건 충족", { exact: true })).toBeVisible();
        await localLogoutPage(h, page);
        await expect(page.getByRole("textbox", { name: "내 초대 코드", exact: true })).toHaveCount(
          0,
        );
      },
    );
    await step(
      "invite_distinct_visit_login_join_achievement_and_customer_privacy",
      "admin",
      async () => {
        const a = await dash("customer_a"),
          b = await dash("customer_b"),
          review = await admin();
        ensure(
          a.ownCode.visits >= 1 &&
            a.ownCode.logins === 1 &&
            a.ownCode.joined === 1 &&
            a.ownCode.qualified === 1,
          "INVITE_SEPARATE_COUNTS",
        );
        ensure(
          !JSON.stringify(a).includes(h.actorId("customer_b")) &&
            !JSON.stringify(b).includes(h.actorId("customer_a")),
          "INVITE_MEMBER_ID_LEAK",
        );
        ensure(
          review.history.filter((x) => x.action === "joined").length === 1 &&
            review.history.filter((x) => x.action === "qualified").length === 1,
          "INVITE_ACHIEVEMENT_DUPLICATION",
        );
      },
    );
    await step(
      "invite_self_forged_owner_roles_and_closed_event_denials",
      "customer_a",
      async () => {
        rejected(
          await rpc("customer_a", "event_invite_join", {
            _event_id: state.events[0].id,
            _code: state.codeA.code,
            _rule_version: "event-invite-local-v1",
            _publication_revision: 1,
            _request_id: randomUUID(),
          }),
          "INVITE_SELF",
        );
        for (const role of ["assigned_counselor", "unrelated_counselor", "admin", "ops_viewer"])
          rejected(
            await rpc(role, "event_invite_issue", {
              _event_id: state.events[0].id,
              _request_id: randomUUID(),
            }),
            "INVITE_CUSTOMER_REQUIRED",
          );
        for (const role of ["customer_a", "customer_b", "assigned_counselor", "ops_viewer"])
          rejected(
            await rpc(role, "event_invite_admin", { _event_id: state.events[0].id, _page: 1 }),
            "SUPPORT_FORBIDDEN",
          );
        for (const e of state.events.slice(1))
          rejected(
            await rpc("customer_a", "event_invite_issue", {
              _event_id: e.id,
              _request_id: randomUUID(),
            }),
            "INVITE_UNAVAILABLE",
          );
        rejected(
          await rpc("customer_a", "event_invite_cancel", {
            _id: state.participantB.id,
            _expected_revision: 1,
            _reason: "타인 취소 차단",
            _request_id: randomUUID(),
          }),
          "INVITE_NOT_FOUND",
        );
      },
    );
    await step(
      "invite_second_code_fresh_concurrent_join_unique_achievement",
      "customer_b",
      async () => {
        const page = await visit("customer_b", route());
        let b = await dash("customer_b");
        if (!b.ownCode) {
          await click(
            page,
            page.getByRole("button", { name: "초대 코드 만들기", exact: true }),
            "customer_b_issue",
          );
          await expect.poll(async () => !!(await dash("customer_b")).ownCode).toBe(true);
          proof.newCodes++;
        }
        b = await dash("customer_b");
        state.codeB = b.ownCode;
        save();
        const visitor = request("a-visit");
        ok(
          await rpc("anonymous", "event_invite_visit", {
            _event_id: state.events[0].id,
            _code: state.codeB.code,
            _visit_id: visitor,
          }),
          "INVITE_SECOND_VISIT",
        );
        ok(
          await rpc("customer_a", "event_invite_observe_login", {
            _event_id: state.events[0].id,
            _code: state.codeB.code,
            _visit_id: visitor,
            _request_id: request("a-login"),
          }),
          "INVITE_SECOND_LOGIN",
        );
        const before = await dash("customer_a");
        const results = await Promise.all(
          ["a-join-1", "a-join-2"].map((key) =>
            rpc("customer_a", "event_invite_join", {
              _event_id: state.events[0].id,
              _code: state.codeB.code,
              _rule_version: "event-invite-local-v1",
              _publication_revision: 1,
              _request_id: request(key),
            }),
          ),
        );
        const rows = results.map((r) => ok(r, "INVITE_CONCURRENT_JOIN"));
        ensure(
          rows[0].participation.id === rows[1].participation.id,
          "INVITE_CONCURRENT_DUPLICATE",
        );
        state.participantA = rows[0].participation;
        save();
        if (!before.participation) {
          proof.newParticipations++;
          proof.freshConcurrentJoin = true;
        }
        ensure((await admin()).participants.length === 2, "INVITE_TWO_PARTICIPANTS_ONLY");
      },
    );
    await step("invite_responsive_large_font_keyboard_and_owned_view", "customer_b", async () => {
      const page = await visit("customer_b", route(state.codeA.code));
      await expect(page.getByText("참여 완료 · 시험 조건 충족", { exact: true })).toBeVisible();
      for (const width of [360, 390, 768, 1365]) {
        await page.setViewportSize({ width, height: 900 });
        ensure(
          await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
          "INVITE_HORIZONTAL_OVERFLOW",
        );
        await h.screenshot("customer_b", `invite-customer-${width}`);
      }
      await page.setViewportSize({ width: 390, height: 900 });
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "200%";
      });
      ensure(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
        "INVITE_LARGE_FONT_OVERFLOW",
      );
      await h.screenshot("customer_b", "invite-customer-390-font200");
      const reason = page.getByRole("textbox", { name: "참여 취소 사유", exact: true });
      await reason.focus();
      await expect(reason).toBeFocused();
      await page.keyboard.type("보존할 취소 사유");
      await page.keyboard.press("Tab");
      await expect(page.getByRole("button", { name: "참여 취소", exact: true })).toBeFocused();
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "";
      });
      proof.viewportChecks = [360, 390, 768, 1365];
      proof.largeFont = true;
      proof.physicalDevice = "NOT_RUN";
      proof.automaticCapturesAreNotVisualReview = true;
    });
    await step(
      "invite_owner_cancel_application_terminal_relogin_account_switch",
      "customer_b",
      async () => {
        let data = await dash("customer_b");
        const page = await visit("customer_b", route(state.codeA.code));
        if (data.participation.state === "joined") {
          await page
            .getByRole("textbox", { name: "참여 취소 사유", exact: true })
            .fill("합성 참여 취소");
          await click(
            page,
            page.getByRole("button", { name: "참여 취소", exact: true }),
            "customer_b_cancel",
          );
          await expect
            .poll(async () => (await dash("customer_b")).participation.state)
            .toBe("cancelled");
        }
        await expect(page.getByText("참여 취소됨", { exact: true })).toBeVisible();
        await page.reload();
        await expect(page.getByText("참여 취소됨", { exact: true })).toBeVisible();
        rejected(
          await rpc("customer_b", "event_invite_join", {
            _event_id: state.events[0].id,
            _code: state.codeA.code,
            _rule_version: "event-invite-local-v1",
            _publication_revision: 1,
            _request_id: randomUUID(),
          }),
          "INVITE_CANCELLED",
        );
        const switched = h.sessions.get("anonymous").page;
        await localLogoutPage(h, switched);
        await switched.goto(h.target.appOrigin + route(state.codeA.code));
        await switched.getByRole("link", { name: "로그인하고 참여", exact: true }).click();
        await localLoginAtReturn(h, switched, "customer_a");
        await switched.waitForURL((u) => u.pathname === `/events/${state.events[0].id}`);
        await expect(
          switched.getByRole("textbox", { name: "내 초대 코드", exact: true }),
        ).toHaveValue(state.codeA.code);
        await expect(
          switched.getByText("내 초대 코드로는 참여할 수 없습니다.", { exact: true }),
        ).toHaveCount(0);
        await localLogoutPage(h, switched);
      },
    );
    await step("invite_admin_menu_cancellation_revoke_and_audit", "admin", async () => {
      const page = await visit("admin", "/admin");
      await page.getByRole("link", { name: "초대 참여 관리", exact: true }).click();
      await page.waitForURL((u) => u.pathname === "/admin/event-invites");
      await page
        .getByRole("combobox", { name: "이벤트", exact: true })
        .selectOption(state.events[0].id);
      const participant = page
        .locator("article")
        .filter({ hasText: "참여 계정: " + h.actorId("customer_a") });
      if ((await dash("customer_a")).participation.state === "joined") {
        await participant
          .getByRole("textbox", { name: "참여 취소 사유", exact: true })
          .fill("관리 검토 후 시험 참여 취소");
        await click(
          page,
          participant.getByRole("button", { name: "참여 취소", exact: true }),
          "admin_cancel",
        );
        await expect
          .poll(async () => (await dash("customer_a")).participation.state)
          .toBe("cancelled");
      }
      const code = page.locator("article").filter({ hasText: state.codeB.code });
      if ((await dash("customer_b")).ownCode.state === "active") {
        await code
          .getByRole("textbox", { name: "코드 철회 사유", exact: true })
          .fill("관리 검토 후 초대 중단");
        await click(
          page,
          code.getByRole("button", { name: "코드 철회", exact: true }),
          "admin_revoke",
        );
        await expect.poll(async () => (await dash("customer_b")).ownCode.state).toBe("revoked");
      }
      await expect(page.getByText("관리 검토 후 초대 중단", { exact: true })).toBeVisible();
    });
    await step(
      "invite_owner_revoke_stop_event_and_cross_role_retained_results",
      "customer_a",
      async () => {
        const page = await visit("customer_a", route());
        if ((await dash("customer_a")).ownCode.state === "active") {
          await page
            .getByRole("textbox", { name: "코드 철회 사유", exact: true })
            .fill("본인 초대 중단");
          await click(
            page,
            page.getByRole("button", { name: "코드 철회", exact: true }),
            "owner_revoke",
          );
          await expect.poll(async () => (await dash("customer_a")).ownCode.state).toBe("revoked");
        }
        rejected(
          await rpc("anonymous", "event_invite_visit", {
            _event_id: state.events[0].id,
            _code: state.codeA.code,
            _visit_id: randomUUID(),
          }),
          "INVITE_UNAVAILABLE",
        );
        const event = ok(
          await rpc("admin", "site_event_get", { _id: state.events[0].id, _admin: true }),
          "INVITE_BEFORE_STOP",
        ).event;
        if (event.published)
          ok(
            await rpc("admin", "site_event_publish", {
              _id: event.id,
              _publish: false,
              _expected_revision: event.revision,
              _expected_publication_revision: event.publicationRevision,
              _reason: "소유 초대 시험 종료",
              _request_id: request("stop-event"),
            }),
            "INVITE_STOP_EVENT",
          );
        rejected(
          await rpc("customer_a", "event_invite_issue", {
            _event_id: event.id,
            _request_id: randomUUID(),
          }),
          "INVITE_UNAVAILABLE",
        );
        const review = await admin();
        ensure(
          review.codes.length === 2 &&
            review.participants.length === 2 &&
            review.codes.every((c) => c.qualified === 0),
          "INVITE_FINAL_COUNTS",
        );
        ensure(
          review.history.filter((x) => x.action === "qualified").length === 2 &&
            review.history.filter((x) => x.action === "cancelled").length === 2 &&
            review.history.filter((x) => x.action === "revoked").length === 2,
          "INVITE_AUDIT_EXACTLY_ONCE",
        );
        state.completed = true;
        save();
      },
    );
  } finally {
    await step("invite_zero_reward_writes_and_owned_fixture_budget", "admin", async () => {
      const after = digest(
        (
          await h.handle
            .sql`SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.id),'[]') data FROM private.benefit_events x`
        )[0].data,
      );
      ensure(moneyBefore === after, "INVITE_CHANGED_MONEY_LEDGER");
      const events = ok(
        await rpc("admin", "site_event_list", {
          _query: state.marker,
          _phase: "all",
          _page: 1,
          _admin: true,
        }),
        "INVITE_BUDGET_READ",
      );
      ensure(events.total === 3, "INVITE_BUDGET_CHANGED");
      proof.moneyLedgerUnchanged = true;
      proof.firstWritesVsRequerySeparated = true;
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
      label: "event-invites",
      minimumSql: 156,
    });
    await h.ready();
    await runEventInvites(h);
  } catch (error) {
    if (h)
      await h.step("invite_unexpected", "admin", async () => {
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
