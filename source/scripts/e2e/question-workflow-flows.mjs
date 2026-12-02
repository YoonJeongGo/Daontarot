import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createHarness, digest, readPrivateJson } from "./isolated-harness.mjs";

// Root-only actual Auth/UI runner. Two explicit trial policies, at most three retained
// synthetic tickets and three requests. Reruns resume their original identities and receipts.
// No cleanup, clock changes, ticket reset, paid requests, free-Q&A edits or external services.
export async function runQuestionWorkflows(h) {
  const { ensure, expect, step, rpc, ok, visit } = h;
  const file = path.join(
    h.config.outputDirectory,
    "question-workflows-owned-flow.local-secret.json",
  );
  const freshState = !fs.existsSync(file);
  const state = freshState
    ? {
        schemaVersion: 1,
        projectId: h.target.projectId,
        syntheticOnly: true,
        owner: h.actorId("customer_a"),
        counselor: h.actorId("assigned_counselor"),
        marker: "합성 질문 " + h.runId,
        policies: {},
        tickets: {},
        questions: {},
        requests: {},
        completed: {},
        appRequests: [],
      }
    : readPrivateJson(file);
  ensure(
    state.schemaVersion === 1 &&
      state.projectId === h.target.projectId &&
      state.syntheticOnly === true &&
      state.owner === h.actorId("customer_a") &&
      state.counselor === h.actorId("assigned_counselor"),
    "QWF_OWNED_STATE_MISMATCH",
  );
  const save = () => fs.writeFileSync(file, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
  const request = (key) => {
    state.requests[key] ??= randomUUID();
    save();
    return state.requests[key];
  };
  const receipt = (key, details = {}) => {
    state.completed[key] = {
      runId: h.runId,
      sourceFingerprint: h.proof.sourceFingerprint,
      checkedAt: new Date().toISOString(),
      ...details,
    };
    save();
  };
  const proof = (h.proof.questionWorkflows = {
    originalIds: [
      "CM-0013-10",
      "CM-0144-05",
      "CM-0151",
      "CM-0152",
      "CM-0153",
      "CM-0154",
      "CM-0155-01",
      "CM-0156-01",
    ],
    designatedCounselorOnly: true,
    publicRecruitment: "OUT_OF_THIS_DESIGNATED_FLOW",
    syntheticTicketsOnly: true,
    realSales: 0,
    refunds: 0,
    externalCalls: 0,
    deletedRecords: 0,
    clockChanges: 0,
    maximumTickets: 3,
    freshState,
    applicationMutations: [],
    resumedReceipts: [],
  });
  const resume = (key) => {
    ensure(state.completed[key], "QWF_PRIOR_PROOF_REQUIRED_" + key);
    proof.resumedReceipts.push({ key, ...state.completed[key] });
  };
  save();
  const dashboard = async (role = "customer_a", page = 1) =>
    ok(await rpc(role, "qwf_dashboard", { _page: page }), "QWF_DASHBOARD");
  const admin = async () =>
    ok(await rpc("admin", "qwf_admin_dashboard", { _page: 1 }), "QWF_ADMIN_DASHBOARD");
  async function all(role = "customer_a") {
    const first = await dashboard(role),
      items = [...first.items];
    for (let i = 2; i <= Math.ceil(first.total / first.size); i++)
      items.push(...(await dashboard(role, i)).items);
    return items;
  }
  const item = async (key) => (await all()).find((i) => i.id === state.questions[key]);
  const action = (role, q, kind, key, body = "", choice = null, reason = "") =>
    rpc(role, "qwf_action", {
      _id: q.id,
      _action: kind,
      _expected_revision: q.revision,
      _body: body,
      _choice: choice,
      _reason: reason,
      _request_id: request(key),
    });
  const deny = (r, code, kind) => {
    h.reject(r, code);
    ensure(JSON.stringify(r.data).includes(kind), code + "_DOMAIN_ERROR");
  };
  async function hydrated(locator) {
    await expect
      .poll(() =>
        locator.evaluate((el) => {
          const own = Object.keys(el).some(
            (k) => k.startsWith("__reactProps$") && typeof el[k].onClick === "function",
          );
          const form = el.closest("form");
          return (
            own ||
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
  async function click(role, locator, label) {
    await h.fresh(role, "qwf-ui:" + label);
    await expect(locator).toBeEnabled();
    await hydrated(locator);
    const page = h.sessions.get(role).page;
    const captured = page.waitForRequest(
      (r) =>
        r.method() === "POST" &&
        new URL(r.url()).origin === h.target.appOrigin &&
        new URL(r.url()).pathname.startsWith("/_server"),
    );
    await locator.click();
    const req = await captured;
    const entry = {
      label,
      role,
      runId: h.runId,
      sourceFingerprint: h.proof.sourceFingerprint,
      bodySha256: digest(req.postDataBuffer() ?? Buffer.alloc(0)),
      checkedAt: new Date().toISOString(),
    };
    state.appRequests.push(entry);
    save();
    const response = await req.response();
    ensure(
      response && response.status() !== 401 && response.status() < 500,
      "QWF_APP_REQUEST_FAILED",
    );
    entry.responseStatus = response.status();
    proof.applicationMutations.push(entry);
    save();
  }
  async function menu(role = "customer_a", management = false) {
    const page = await visit(role, management ? "/admin" : "/mypage");
    await page
      .getByRole("link", { name: management ? "질문 의뢰 관리" : "질문 의뢰", exact: true })
      .click();
    await page.waitForURL(
      (u) => u.pathname === (management ? "/admin/question-requests" : "/question-requests"),
    );
    await expect(
      page.getByRole("heading", { name: management ? "질문 의뢰 관리" : "질문 의뢰", exact: true }),
    ).toBeVisible();
    if (management)
      await expect(page.getByRole("textbox", { name: "정책 이름", exact: true })).toBeVisible();
    else {
      await page
        .getByRole("button", {
          name: role === "assigned_counselor" ? "참여 의뢰" : "내 의뢰",
          exact: true,
        })
        .click();
      await expect(page.getByRole("button", { name: "새로고침", exact: true })).toBeVisible();
    }
    return page;
  }
  async function policy(key, minutes, ui = false) {
    const title = state.marker + " " + key;
    const existing = (await admin()).policies.filter((p) => p.title === title);
    ensure(existing.length <= 1, "QWF_POLICY_AMBIGUOUS");
    if (!state.policies[key] && existing.length) state.policies[key] = existing[0].id;
    if (!state.policies[key]) {
      if (ui) {
        const page = await menu("admin", true);
        await page.getByRole("textbox", { name: "정책 이름", exact: true }).fill(title);
        await page
          .getByRole("spinbutton", { name: "답변 기한(분)", exact: true })
          .fill(String(minutes));
        await click(
          "admin",
          page.getByRole("button", { name: "정책 만들기", exact: true }),
          "policy_" + key,
        );
        await expect
          .poll(async () => (await admin()).policies.filter((p) => p.title === title).length)
          .toBe(1);
        state.policies[key] = (await admin()).policies.find((p) => p.title === title).id;
      } else
        state.policies[key] = ok(
          await rpc("admin", "qwf_admin_policy", {
            _title: title,
            _deadline_minutes: minutes,
            _request_id: request("policy-" + key),
          }),
          "QWF_POLICY",
        ).id;
      save();
    }
    const p = (await admin()).policies.find((p) => p.id === state.policies[key]);
    ensure(p?.deadlineMinutes === minutes, "QWF_POLICY_CHANGED");
    return p.id;
  }
  async function ticket(key, policyKey, ui = false) {
    if (!state.tickets[key]) {
      const known = new Set(Object.values(state.tickets));
      const unassigned = (await dashboard()).tickets.filter(
        (t) => t.policyId === state.policies[policyKey] && !known.has(t.id),
      );
      ensure(unassigned.length <= 1, "QWF_TICKET_AMBIGUOUS");
      if (unassigned.length) {
        ensure(
          state.appRequests.some((r) => r.label === "issue_" + key) ||
            state.requests["issue-" + key],
          "QWF_UNOWNED_ISSUANCE",
        );
        state.tickets[key] = unassigned[0].id;
      } else if (ui) {
        const page = await menu("admin", true);
        await page
          .getByRole("combobox", { name: "받을 회원", exact: true })
          .selectOption(state.owner);
        await page
          .getByRole("combobox", { name: "발급 정책", exact: true })
          .selectOption(state.policies[policyKey]);
        await click(
          "admin",
          page.getByRole("button", { name: "이용권 1장 발급", exact: true }),
          "issue_" + key,
        );
        await expect
          .poll(
            async () =>
              (await dashboard()).tickets.filter(
                (t) => t.policyId === state.policies[policyKey] && !known.has(t.id),
              ).length,
          )
          .toBe(1);
        state.tickets[key] = (await dashboard()).tickets.find(
          (t) => t.policyId === state.policies[policyKey] && !known.has(t.id),
        ).id;
      } else
        state.tickets[key] = ok(
          await rpc("admin", "qwf_admin_issue", {
            _owner_id: state.owner,
            _policy_id: state.policies[policyKey],
            _request_id: request("issue-" + key),
          }),
          "QWF_ISSUE",
        ).id;
      save();
    }
    return state.tickets[key];
  }
  async function create(key, ui = false, kind = "text") {
    if (!state.questions[key]) {
      const own = (await all()).filter((q) => q.ticketId === state.tickets[key]);
      ensure(own.length <= 1, "QWF_REQUEST_AMBIGUOUS");
      if (own.length) state.questions[key] = own[0].id;
      else if (ui) {
        const page = await menu();
        await page.getByRole("button", { name: "질문하기", exact: true }).click();
        await page
          .getByRole("combobox", { name: "의뢰 방식", exact: true })
          .selectOption("private");
        await page
          .getByRole("combobox", { name: "이용권", exact: true })
          .selectOption(state.tickets[key]);
        await page
          .getByRole("combobox", { name: "상담사", exact: true })
          .selectOption(state.counselorId);
        await page
          .getByRole("textbox", { name: "제목", exact: true })
          .fill(state.marker + " 의뢰 " + key);
        await page
          .getByRole("textbox", { name: "질문 내용", exact: true })
          .fill("합성 비공개 질문 본문 " + key);
        await page.getByRole("combobox", { name: "질문 유형", exact: true }).selectOption(kind);
        if (kind === "choice")
          await page
            .getByRole("textbox", { name: "선택지", exact: true })
            .fill("첫 번째 선택\n두 번째 선택");
        await click(
          "customer_a",
          page.getByRole("button", { name: "의뢰 보내기", exact: true }),
          "create_" + key,
        );
        await expect
          .poll(async () => (await all()).filter((q) => q.ticketId === state.tickets[key]).length)
          .toBe(1);
        state.questions[key] = (await all()).find((q) => q.ticketId === state.tickets[key]).id;
      } else
        state.questions[key] = ok(
          await rpc("customer_a", "qwf_create", {
            _ticket_id: state.tickets[key],
            _counselor_id: state.counselorId,
            _title: state.marker + " 의뢰 " + key,
            _body: "합성 비공개 질문 본문 " + key,
            _kind: kind,
            _options: kind === "choice" ? ["첫 번째 선택", "두 번째 선택"] : [],
            _request_id: request("create-" + key),
          }),
          "QWF_CREATE",
        ).item.id;
      save();
    }
    return item(key);
  }
  const baseline = {};
  const tables = [
    "public.bookings",
    "public.profiles",
    "private.inquiry_messages",
    "private.qna_questions",
    "private.qna_answers",
    "private.benefit_coupons",
    "private.benefit_events",
  ];
  for (const table of tables)
    baseline[table] = digest(
      (
        await h.handle.sql.unsafe(
          `SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY to_jsonb(x)::text),'[]'::jsonb) data FROM ${table} x`,
        )
      )[0].data,
    );
  await step("question_explicit_trial_gate_and_existing_actor_identity", "admin", async () => {
    const [settings] = await h.handle
      .sql`SELECT allow_test FROM private.question_workflow_settings WHERE singleton`;
    const participants = await h.handle
      .sql`SELECT user_id,kind,active FROM private.question_workflow_participants`;
    ensure(
      settings?.allow_test &&
        participants.some((p) => p.user_id === state.owner && p.active && p.kind === "customer") &&
        participants.some(
          (p) => p.user_id === state.counselor && p.active && p.kind === "counselor",
        ),
      "QWF_PRIVATE_ALLOWLIST_REQUIRED",
    );
    const candidates = (await dashboard()).counselors;
    const assigned = await h.handle
      .sql`SELECT id FROM public.tarotists WHERE user_id=${state.counselor} AND is_active ORDER BY id`;
    const selected =
      h.config.questionWorkflowCounselorId ??
      h.config.purposeCounselorId ??
      h.fixture.assignedCounselorId;
    ensure(
      assigned.some((p) => p.id === selected) && candidates.some((p) => p.id === selected),
      "QWF_EXISTING_ASSIGNED_COUNSELOR_REQUIRED",
    );
    if (state.counselorId) ensure(state.counselorId === selected, "QWF_COUNSELOR_CHANGED");
    state.counselorId = selected;
    save();
  });
  await step("question_admin_ui_policy_and_one_ticket_issue", "admin", async () => {
    await policy("normal", 60, true);
    await ticket("normal", "normal", true);
    if (state.completed.admin_setup) resume("admin_setup");
    else receipt("admin_setup");
  });
  await step("question_start_real_clock_expiry_request", "customer_a", async () => {
    await policy("expiry", 1);
    await ticket("expiry", "expiry");
    const q = await create("expiry");
    ensure(
      q.status === "requested" || (q.status === "closed" && q.closedReason === "expired"),
      "QWF_EXPIRY_STAGE_STATE",
    );
    state.expiryDeadline ??= q.deadlineAt;
    ensure(state.expiryDeadline === q.deadlineAt, "QWF_DEADLINE_CHANGED");
    save();
    proof.expiryDeadline = q.deadlineAt;
  });
  await step("question_customer_ui_private_choice_request_and_refresh", "customer_a", async () => {
    const q = await create("normal", true, "choice");
    const page = await menu();
    const row = page.getByTestId("question-request-" + q.id);
    await expect(row).toContainText("합성 비공개 질문 본문 normal");
    await page.reload();
    await expect(page.getByTestId("question-request-" + q.id)).toContainText(q.title);
    ensure(q.kind === "choice" && q.options.length === 2, "QWF_CHOICE_STORAGE");
    if (state.completed.customer_create) resume("customer_create");
    else receipt("customer_create");
  });
  await step("question_current_sessions_exact_private_access_denials", "customer_b", async () => {
    const q = await item("normal");
    for (const role of ["customer_b", "unrelated_counselor"]) {
      ensure(!(await all(role)).some((x) => x.id === q.id), "QWF_UNRELATED_LIST_LEAK");
      deny(
        await action(role, q, "answer", "denial-" + role, "허용되지 않는 답변", 0),
        "QWF_UNRELATED_WRITE",
        "QWF_NOT_FOUND",
      );
    }
    for (const role of ["customer_a", "assigned_counselor", "ops_viewer"])
      deny(
        await rpc(role, "qwf_admin_inspect", {
          _id: q.id,
          _reason: "합성 권한 확인",
          _request_id: request("inspect-denial-" + role),
        }),
        "QWF_ADMIN_INSPECTION_GUARD",
        "SUPPORT_FORBIDDEN",
      );
    deny(
      await rpc("ops_viewer", "qwf_dashboard", { _page: 1 }),
      "QWF_OPS_PRIVATE_DENIED",
      "QWF_FORBIDDEN",
    );
    deny(
      await rpc("admin", "qwf_admin_inspect", {
        _id: q.id,
        _reason: "짧음",
        _request_id: request("inspect-short"),
      }),
      "QWF_REASON_GUARD",
      "QWF_REASON_REQUIRED",
    );
    const metadata = await admin();
    ensure(
      !JSON.stringify(metadata).includes("합성 비공개 질문 본문") &&
        !JSON.stringify(metadata).includes(q.title),
      "QWF_ADMIN_METADATA_LEAK",
    );
    const stranger = await menu("customer_b");
    await expect(stranger.locator("body")).not.toContainText(q.title);
    const ordinary = await visit("customer_b", "/admin/question-requests");
    await expect(ordinary.getByRole("alert")).toContainText("접근 권한");
  });
  await step("question_admin_reasoned_ui_inspection_and_audit", "admin", async () => {
    const q = await item("normal"),
      page = await menu("admin", true);
    const privateAdmin = page.locator("section").filter({
      has: page.getByRole("combobox", { name: "조회할 의뢰", exact: true }),
    });
    await expect(privateAdmin).toHaveCount(1);
    await privateAdmin
      .getByRole("combobox", { name: "조회할 의뢰", exact: true })
      .selectOption(q.id);
    await privateAdmin
      .getByRole("textbox", { name: "조회·처리 사유", exact: true })
      .fill("합성 고객의 문의 내용 확인");
    await click(
      "admin",
      privateAdmin.getByRole("button", { name: "사유 남기고 열람", exact: true }),
      "inspect_normal",
    );
    await expect(privateAdmin.getByTestId("question-request-" + q.id)).toContainText(q.body);
    ensure(
      (await admin()).events.some(
        (e) =>
          e.questionId === q.id &&
          e.kind === "inspect" &&
          e.actorId === h.actorId("admin") &&
          e.reason === "합성 고객의 문의 내용 확인",
      ),
      "QWF_INSPECTION_AUDIT",
    );
  });
  await step(
    "question_assigned_counselor_ui_accept_and_answer_once",
    "assigned_counselor",
    async () => {
      let q = await item("normal");
      if (q.answer) {
        ensure(
          q.answer.choice === 1 && q.answer.body === "합성 상담사의 선택 설명",
          "QWF_PRIOR_ANSWER_MISMATCH",
        );
        if (state.completed.counselor_answer) resume("counselor_answer");
        else {
          ensure(
            state.appRequests.some((r) => r.label === "answer_normal"),
            "QWF_ANSWER_APPLICATION_PROOF_REQUIRED",
          );
          receipt("counselor_answer", { recoveredAfterResponseLoss: true });
        }
        return;
      }
      const page = await menu("assigned_counselor");
      let row = page.getByTestId("question-request-" + q.id);
      if (q.status === "requested") {
        await click(
          "assigned_counselor",
          row.getByRole("button", { name: "의뢰 수락", exact: true }),
          "accept_normal",
        );
        await expect(row.getByRole("textbox", { name: "답변 내용", exact: true })).toBeVisible();
        q = await item("normal");
      }
      ensure(q.status === "accepted", "QWF_ACCEPT_REQUIRED");
      await row.getByRole("combobox", { name: "선택 답변", exact: true }).selectOption("1");
      await row
        .getByRole("textbox", { name: "답변 내용", exact: true })
        .fill("합성 상담사의 선택 설명");
      await click(
        "assigned_counselor",
        row.getByRole("button", { name: "답변 보내기", exact: true }),
        "answer_normal",
      );
      await expect(row).toContainText("합성 상담사의 선택 설명");
      q = await item("normal");
      ensure(q.status === "answered" && q.answer?.choice === 1, "QWF_ANSWER_NOT_STORED");
      ensure(
        (await dashboard()).tickets.find((t) => t.id === state.tickets.normal)?.state ===
          "consumed",
        "QWF_TICKET_NOT_CONSUMED",
      );
      receipt("counselor_answer");
    },
  );
  await step("question_customer_ui_close_and_real_relogin_history", "customer_a", async () => {
    let q = await item("normal");
    const page = await menu();
    const row = page.getByTestId("question-request-" + q.id);
    if (q.status !== "closed") {
      ensure(q.answer, "QWF_ANSWER_REQUIRED_BEFORE_CLOSE");
      await click(
        "customer_a",
        row.getByRole("button", { name: "의뢰 마감", exact: true }),
        "close_normal",
      );
      await expect(row).toContainText("마감");
      receipt("normal_close");
    } else if (state.completed.normal_close) resume("normal_close");
    else {
      ensure(
        state.appRequests.some((r) => r.label === "close_normal"),
        "QWF_CLOSE_APPLICATION_PROOF_REQUIRED",
      );
      receipt("normal_close", { recoveredAfterResponseLoss: true });
    }
    await h.login("customer_a", h.sessions.get("customer_a"));
    await menu();
    await expect(page.getByTestId("question-request-" + q.id)).toContainText(
      "합성 상담사의 선택 설명",
    );
    q = await item("normal");
    ensure(
      q.status === "closed" &&
        q.events.filter((e) => e.kind === "consume").length === 1 &&
        !q.events.some((e) => e.kind === "restore"),
      "QWF_CLOSE_MONEY_LIKE_RESTORE",
    );
  });
  await step(
    "question_concurrent_answer_close_one_ledger_outcome_and_retry",
    "assigned_counselor",
    async () => {
      await ticket("race", "normal");
      let q = await create("race");
      if (state.completed.race) {
        ensure(q.status === state.completed.race.finalStatus, "QWF_RACE_STATE_CHANGED");
        resume("race");
        return;
      }
      if (q.status === "requested")
        q = ok(
          await action("assigned_counselor", q, "accept", "race-accept"),
          "QWF_RACE_ACCEPT",
        ).item;
      ensure(
        q.status === "accepted" ||
          (state.raceOriginal && ["answered", "closed"].includes(q.status)),
        "QWF_RACE_READY",
      );
      state.raceOriginal ??= { ...q };
      state.raceFirstAttempt ??= {
        runId: h.runId,
        sourceFingerprint: h.proof.sourceFingerprint,
        at: new Date().toISOString(),
      };
      save();
      const original = state.raceOriginal;
      const results = await Promise.all([
        action("assigned_counselor", original, "answer", "race-answer", "합성 경합 답변"),
        action("customer_a", original, "close", "race-close"),
      ]);
      ensure(results.filter((r) => r.ok).length === 1, "QWF_RACE_MUST_HAVE_ONE_WINNER");
      deny(
        results.find((r) => !r.ok),
        "QWF_RACE_STALE_DENIAL",
        "QWF_STALE",
      );
      const winner = results[0].ok ? "answer" : "close";
      const role = winner === "answer" ? "assigned_counselor" : "customer_a";
      const replay = ok(
        await action(
          role,
          original,
          winner,
          "race-" + winner,
          winner === "answer" ? "합성 경합 답변" : "",
        ),
        "QWF_RACE_RETRY",
      );
      ensure(replay.replayed === true, "QWF_RETRY_DUPLICATED");
      q = await item("race");
      ensure(
        q.events.filter((e) => ["consume", "restore"].includes(e.kind)).length === 1,
        "QWF_RACE_DOUBLE_LEDGER",
      );
      deny(
        await action(role, original, winner, "race-" + winner, "바뀐 요청 내용"),
        "QWF_PAYLOAD_SUBSTITUTION",
        "SUPPORT_REQUEST_CONFLICT",
      );
      receipt("race", { winner, finalStatus: q.status, firstAttempt: state.raceFirstAttempt });
    },
  );
  await step("question_real_clock_expiration_restores_exactly_once", "customer_a", async () => {
    ensure(state.expiryDeadline, "QWF_EXPIRY_NOT_CREATED");
    const deadline = Date.parse(state.expiryDeadline);
    ensure(Number.isFinite(deadline), "QWF_BAD_DEADLINE");
    // Bounded real-time wait, 1 second per browser wait. Root remains the only executor.
    const page = h.sessions.get("customer_a").page;
    for (let n = 0; Date.now() <= deadline + 300 && n < 65; n++) await page.waitForTimeout(1000);
    ensure(Date.now() > deadline, "QWF_DEADLINE_NOT_ELAPSED");
    const d = await dashboard();
    const q = (await all()).find((q) => q.id === state.questions.expiry);
    ensure(
      q?.status === "closed" &&
        q.closedReason === "expired" &&
        !q.answer &&
        q.events.filter((e) => e.kind === "restore").length === 1 &&
        d.tickets.find((t) => t.id === state.tickets.expiry)?.state === "available",
      "QWF_EXPIRY_RESTORE_FAILED",
    );
    await dashboard("assigned_counselor");
    ensure(
      (await item("expiry")).events.filter((e) => e.kind === "restore").length === 1,
      "QWF_RECONCILE_DUPLICATION",
    );
    await menu();
    await expect(page.getByTestId("question-request-" + q.id)).toContainText(
      "이용권을 복원했어요.",
    );
    if (state.completed.expiry) resume("expiry");
    else
      receipt("expiry", {
        originalDeadline: state.expiryDeadline,
        checkedAfter: new Date().toISOString(),
      });
  });
  await step("question_mobile_desktop_large_text_and_audit_layout", "customer_a", async () => {
    const page = await menu();
    for (const width of [390, 1365]) {
      await page.setViewportSize({ width, height: 900 });
      await h.screenshot("customer_a", "questions-" + width);
      ensure(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        "QWF_HORIZONTAL_OVERFLOW",
      );
    }
    await page.setViewportSize({ width: 390, height: 900 });
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "200%";
    });
    await h.screenshot("customer_a", "questions-390-font200");
    ensure(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      "QWF_LARGE_TEXT_OVERFLOW",
    );
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "";
    });
    const adminPage = await menu("admin", true);
    await adminPage.setViewportSize({ width: 390, height: 900 });
    await h.screenshot("admin", "questions-admin-390");
    ensure(
      await adminPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      "QWF_ADMIN_OVERFLOW",
    );
  });
  await step("question_preserve_existing_records_and_bounded_test_inventory", "admin", async () => {
    for (const table of tables) {
      const data = (
        await h.handle.sql.unsafe(
          `SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY to_jsonb(x)::text),'[]'::jsonb) data FROM ${table} x`,
        )
      )[0].data;
      ensure(digest(data) === baseline[table], "QWF_OLD_DATA_CHANGED_" + table);
    }
    ensure(
      Object.keys(state.tickets).length === 3 &&
        Object.keys(state.questions).length === 3 &&
        Object.keys(state.policies).length === 2,
      "QWF_TEST_WRITE_BUDGET",
    );
    proof.priorDataUnchanged = true;
    proof.trialPolicyIsOperatingPolicy = false;
    proof.scope = "designated requests, not public recruitment or paid commerce";
  });
}
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  let h;
  try {
    h = await createHarness({
      configPath: process.argv[2],
      label: "question-workflows",
      minimumSql: 138,
    });
    await h.ready();
    await runQuestionWorkflows(h);
  } catch (error) {
    if (h)
      await h.step("question_unexpected", "admin", async () => {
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
