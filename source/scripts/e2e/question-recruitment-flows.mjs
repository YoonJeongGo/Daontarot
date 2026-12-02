import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fromJSON } from "seroval";
import { createHarness, digest, readPrivateJson } from "./isolated-harness.mjs";

// Root only. Existing synthetic identities, 2 explicit policies/3 tickets/3 public requests.
// No private-question conversion, fixture/clock/limit mutation, provider or delivery calls.
export async function runQuestionRecruitment(h) {
  const { ensure, expect, ok, rpc, step, visit } = h,
    customer = "customer_a",
    C = "assigned_counselor",
    D = "unrelated_counselor";
  const file = path.join(
    h.config.outputDirectory,
    "question-recruitment-owned-flow.local-secret.json",
  );
  const state = fs.existsSync(file)
    ? readPrivateJson(file)
    : {
        schemaVersion: 1,
        projectId: h.target.projectId,
        syntheticOnly: true,
        owner: h.actorId(customer),
        marker: "합성 모집 " + h.runId,
        policies: {},
        tickets: {},
        questions: {},
        requests: {},
        appWrites: {},
        completed: {},
        profiles: {},
      };
  ensure(
    state.schemaVersion === 1 &&
      state.projectId === h.target.projectId &&
      state.syntheticOnly &&
      state.owner === h.actorId(customer),
    "QWR_OWNED_STATE_REQUIRED",
  );
  const save = () => fs.writeFileSync(file, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
  const request = (k) => {
    state.requests[k] ??= randomUUID();
    save();
    return state.requests[k];
  };
  const proof = (h.proof.questionRecruitment = {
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
    publicRecruitment: true,
    syntheticOnly: true,
    maximumPolicies: 2,
    maximumTickets: 3,
    maximumRequests: 3,
    operatingPolicy: false,
    ticketRule:
      "hold at creation; consume on first answer; restore only with zero answers; partial expiry/cancel retains consumption",
    applicationMutations: [],
    resumedReceipts: [],
    directDatabaseWrites: 0,
    serverTimeChanges: 0,
    quotaChanges: 0,
    realPayments: 0,
    externalDeliveries: 0,
  });
  const complete = (k, details = {}) => {
    state.completed[k] = {
      runId: h.runId,
      sourceFingerprint: h.proof.sourceFingerprint,
      checkedAt: new Date().toISOString(),
      ...details,
    };
    save();
  };
  const resume = (k) => {
    ensure(state.completed[k], "QWR_ORIGINAL_PROOF_REQUIRED");
    proof.resumedReceipts.push({ key: k, ...state.completed[k] });
  };
  const need = (k) => ensure(state.questions[k], "QWR_OWNED_REQUEST_REQUIRED_" + k);
  const opts = (role) => rpc(role, "qwr_options").then((r) => ok(r, "QWR_OPTIONS_REQUIRED"));
  const get = async (k, role = customer) => {
    need(k);
    return ok(await rpc(role, "qwr_get", { _id: state.questions[k] }), "QWR_CURRENT_ITEM_REQUIRED")
      .item;
  };
  const list = async (role = customer, patch = {}) =>
    ok(
      await rpc(role, "qwr_list", {
        _scope: "public",
        _kind: "all",
        _status: "all",
        _sort: "recent",
        _page: 1,
        ...patch,
      }),
      "QWR_LIST_REQUIRED",
    );
  const reject = (r, domain) =>
    ensure(
      !r.ok &&
        ![401, 429].includes(r.status) &&
        (r.data?.message === domain || r.data?.code === domain),
      "QWR_EXACT_DOMAIN_" + domain,
    );
  const act = (role, q, action, key, choice = null, body = "") =>
    rpc(role, "qwr_action", {
      _id: q.id,
      _action: action,
      _expected_revision: q.revision,
      _counselor_id: action === "join" ? (state.profiles[role] ?? null) : null,
      _body: body,
      _choice: choice,
      _reason: "",
      _request_id: request(key),
    });
  async function click(role, button, key, match) {
    const page = h.sessions.get(role).page;
    const pending = page.waitForRequest(
      (req) =>
        req.method() === "POST" &&
        new URL(req.url()).origin === h.target.appOrigin &&
        new URL(req.url()).pathname.startsWith("/_server") &&
        match.every((s) => req.postData()?.includes(s)),
    );
    // Observe both promises immediately: a selector failure must not leave the
    // request waiter to reject unhandled while a later phase is recording evidence.
    const [req] = await Promise.all([pending, button.click()]);
    const decoded = fromJSON(JSON.parse(req.postData()));
    ensure(
      decoded?.data && typeof decoded.data.requestId === "string",
      "QWR_REAL_REQUEST_ID_REQUIRED",
    );
    state.appWrites[key] = {
      data: decoded.data,
      bodySha256: digest(req.postData()),
      runId: h.runId,
      sourceFingerprint: h.proof.sourceFingerprint,
    };
    save();
    const response = await req.response();
    ensure(response?.ok(), "QWR_APPLICATION_RESPONSE_REQUIRED");
    await response.finished();
    proof.applicationMutations.push({
      key,
      status: response.status(),
      bodySha256: state.appWrites[key].bodySha256,
    });
  }
  async function detail(k, role = customer) {
    const page = await visit(role, "/question-requests?scope=public&id=" + state.questions[k]);
    await expect(page.getByTestId("recruitment-detail-" + state.questions[k])).toBeVisible();
    return page;
  }
  async function policy(k, minutes, ui = false) {
    const title = state.marker + " " + k;
    const dashboard = () =>
      rpc("admin", "qwf_admin_dashboard", { _page: 1 }).then((r) =>
        ok(r, "QWR_ADMIN_METADATA_REQUIRED"),
      );
    const rows = (await dashboard()).policies.filter((p) => p.title === title);
    ensure(rows.length <= 1, "QWR_POLICY_AMBIGUOUS");
    if (!state.policies[k] && rows.length) state.policies[k] = rows[0].id;
    if (!state.policies[k]) {
      if (ui) {
        const page = await visit("admin", "/admin");
        await page.getByRole("link", { name: "질문 의뢰 관리", exact: true }).click();
        const form = page.getByTestId("recruitment-policy");
        await form.getByLabel("공개 정책 이름", { exact: true }).fill(title);
        await form.getByRole("spinbutton", { name: "모집 목표(명)", exact: true }).fill("2");
        await form
          .getByRole("spinbutton", { name: "모집 기한(분)", exact: true })
          .fill(String(minutes));
        await click(
          "admin",
          form.getByRole("button", { name: "공개 정책 만들기", exact: true }),
          "policy-" + k,
          [title],
        );
        await expect
          .poll(async () => (await dashboard()).policies.filter((p) => p.title === title).length)
          .toBe(1);
        state.policies[k] = (await dashboard()).policies.find((p) => p.title === title).id;
      } else
        state.policies[k] = ok(
          await rpc("admin", "qwr_admin_policy", {
            _title: title,
            _deadline_minutes: minutes,
            _target_count: 2,
            _request_id: request("policy-" + k),
          }),
          "QWR_POLICY_CREATE",
        ).id;
      save();
    }
    const p = (await dashboard()).policies.find((p) => p.id === state.policies[k]);
    ensure(
      p?.scope === "public" && p.targetCount === 2 && p.deadlineMinutes === minutes,
      "QWR_POLICY_SNAPSHOT_CHANGED",
    );
  }
  async function ticket(k, policyKey, ui = false) {
    if (!state.tickets[k]) {
      const known = new Set(Object.values(state.tickets)),
        rows = (await opts(customer)).tickets.filter(
          (t) => t.policyId === state.policies[policyKey] && !known.has(t.id),
        );
      ensure(rows.length <= 1, "QWR_TICKET_AMBIGUOUS");
      if (rows.length) {
        ensure(
          state.appWrites["issue-" + k] || state.requests["issue-" + k],
          "QWR_OWNED_ISSUANCE_REQUIRED",
        );
        state.tickets[k] = rows[0].id;
      } else if (ui) {
        const page = await visit("admin", "/admin/question-requests");
        await page
          .getByRole("combobox", { name: "받을 회원", exact: true })
          .selectOption(state.owner);
        await page
          .getByRole("combobox", { name: "발급 정책", exact: true })
          .selectOption(state.policies[policyKey]);
        await click(
          "admin",
          page.getByRole("button", { name: "이용권 1장 발급", exact: true }),
          "issue-" + k,
          [state.owner, state.policies[policyKey]],
        );
        await expect
          .poll(
            async () =>
              (await opts(customer)).tickets.filter(
                (t) => t.policyId === state.policies[policyKey] && !known.has(t.id),
              ).length,
          )
          .toBe(1);
        state.tickets[k] = (await opts(customer)).tickets.find(
          (t) => t.policyId === state.policies[policyKey] && !known.has(t.id),
        ).id;
      } else
        state.tickets[k] = ok(
          await rpc("admin", "qwf_admin_issue", {
            _owner_id: state.owner,
            _policy_id: state.policies[policyKey],
            _request_id: request("issue-" + k),
          }),
          "QWR_TICKET_ISSUE",
        ).id;
      save();
    }
  }
  async function create(k, kind, ui = false) {
    if (!state.questions[k]) {
      const [found] = await h.handle
        .sql`SELECT id FROM private.question_workflows WHERE ticket_id=${state.tickets[k]}::uuid AND visibility='public'`;
      if (found) state.questions[k] = found.id;
      else if (ui) {
        const page = await visit(customer, "/mypage");
        await page.getByRole("link", { name: "질문 의뢰", exact: true }).click();
        await page.getByRole("button", { name: "질문하기", exact: true }).click();
        const form = page.getByTestId("recruitment-create");
        await form.getByRole("combobox", { name: "의뢰 방식", exact: true }).selectOption("public");
        await form
          .getByRole("combobox", { name: "이용권", exact: true })
          .selectOption(state.tickets[k]);
        await form.getByRole("combobox", { name: "질문 유형", exact: true }).selectOption(kind);
        await form.getByLabel("제목", { exact: true }).fill(state.marker + " " + k);
        await form
          .getByLabel("질문 내용", { exact: true })
          .fill("합성 공개 질문입니다. 실제 상담이나 결제 요청이 아닙니다.");
        if (kind === "choice")
          await form.getByRole("textbox", { name: /^선택지/ }).fill("첫 번째\n두 번째");
        await form.getByRole("checkbox").check();
        await click(
          customer,
          form.getByRole("button", { name: "의뢰 보내기", exact: true }),
          "create-" + k,
          [state.tickets[k], state.marker],
        );
        await expect
          .poll(
            async () =>
              (
                await h.handle
                  .sql`SELECT id FROM private.question_workflows WHERE ticket_id=${state.tickets[k]}::uuid`
              ).length,
          )
          .toBe(1);
        state.questions[k] = (
          await h.handle
            .sql`SELECT id FROM private.question_workflows WHERE ticket_id=${state.tickets[k]}::uuid`
        )[0].id;
      } else
        state.questions[k] = ok(
          await rpc(customer, "qwr_create", {
            _ticket_id: state.tickets[k],
            _title: state.marker + " " + k,
            _body: "합성 공개 질문 내용",
            _kind: kind,
            _options: kind === "choice" ? ["첫 번째", "두 번째"] : [],
            _request_id: request("create-" + k),
          }),
          "QWR_CREATE",
        ).item.id;
      save();
    }
    return get(k);
  }
  async function uiJoinAnswer(role, k, choice) {
    let q = await get(k, role);
    if (!q.joined) {
      const page = await detail(k, role);
      await page
        .getByRole("combobox", { name: "참여할 상담사", exact: true })
        .selectOption(state.profiles[role]);
      await click(
        role,
        page.getByRole("button", { name: "참여 수락", exact: true }),
        "join-" + k + "-" + role,
        [q.id, '"join"'],
      );
      await expect.poll(async () => (await get(k, role)).joined).toBe(true);
    }
    q = await get(k, role);
    if (!q.myAnswer) {
      const page = await detail(k, role);
      if (q.kind === "choice")
        await page
          .getByRole("combobox", { name: "답변 선택", exact: true })
          .selectOption(String(choice));
      await page.getByLabel("답변 내용", { exact: true }).fill("합성 상담사 답변 " + role);
      await click(
        role,
        page.getByRole("button", { name: "답변 보내기", exact: true }),
        "answer-" + k + "-" + role,
        [q.id, '"answer"'],
      );
      await expect.poll(async () => (await get(k, role)).myAnswer).toBe(true);
    }
  }
  const baseline = async () => {
    const rows = await h.handle
      .sql`SELECT (SELECT COALESCE(jsonb_agg(to_jsonb(q) ORDER BY id),'[]'::jsonb)FROM private.question_workflows q WHERE visibility='private') AS private_questions,(SELECT COALESCE(jsonb_agg(to_jsonb(q)ORDER BY id),'[]'::jsonb)FROM private.qna_questions q) AS free_questions,(SELECT COALESCE(jsonb_agg(to_jsonb(q)ORDER BY id),'[]'::jsonb)FROM private.qna_answers q)AS free_answers`;
    return digest(rows[0]);
  };
  let before;
  let ready = false;
  await step(
    "recruitment_explicit_trial_gate_two_existing_distinct_counselors_and_ticket_budget",
    "admin",
    async () => {
      const [gate] = await h.handle
        .sql`SELECT allow_test FROM private.question_workflow_settings WHERE singleton`;
      ensure(gate?.allow_test, "QWR_EXPLICIT_TEST_GATE_REQUIRED");
      for (const role of [C, D]) {
        const data = await opts(role);
        ensure(
          data.kind === "counselor" && data.myCounselors.length,
          "QWR_EXISTING_ELIGIBLE_COUNSELOR_REQUIRED",
        );
        state.profiles[role] ??= data.myCounselors[0].id;
        ensure(
          data.myCounselors.some((x) => x.id === state.profiles[role]),
          "QWR_CURRENT_ASSIGNEE_REQUIRED",
        );
      }
      ensure(
        h.actorId(C) !== h.actorId(D) && state.profiles[C] !== state.profiles[D],
        "QWR_TWO_REAL_IDENTITIES_REQUIRED",
      );
      ensure(
        (await opts(customer)).tickets.length + 3 - Object.keys(state.tickets).length <= 50,
        "QWR_RETAINED_TICKET_CAP_NO_BYPASS",
      );
      save();
      before = await baseline();
      ready = true;
    },
  );
  if (!ready) return proof;
  await step("recruitment_admin_UI_versioned_policy_and_one_ticket", "admin", async () => {
    await policy("normal", 60, true);
    await ticket("normal", "normal", true);
    if (state.completed.setup) resume("setup");
    else complete("setup");
  });
  await step(
    "recruitment_customer_UI_explicit_public_choice_and_anonymous_projection",
    customer,
    async () => {
      const q = await create("normal", "choice", true);
      const anonymous = await get("normal", "anonymous");
      ensure(
        anonymous.title === q.title &&
          anonymous.visibility === "public" &&
          !("ticketId" in anonymous) &&
          !("ownerId" in anonymous) &&
          !("events" in anonymous),
        "QWR_PUBLIC_PROJECTION",
      );
      if (state.completed.create) resume("create");
      else complete("create", { id: q.id });
    },
  );
  await step("recruitment_two_different_counselors_UI_answers_and_target_close", C, async () => {
    need("normal");
    if (state.completed.answers) {
      resume("answers");
      const q = await get("normal");
      ensure(
        q.status === "closed" && q.answerCount === 2 && q.participantCount === 2,
        "QWR_OWNED_NORMAL_RESULT_CHANGED",
      );
      return;
    }
    await uiJoinAnswer(C, "normal", 0);
    await uiJoinAnswer(D, "normal", 1);
    const q = await get("normal");
    ensure(
      q.status === "closed" &&
        q.answerCount === 2 &&
        q.participantCount === 2 &&
        JSON.stringify(q.choiceCounts) === "[1,1]" &&
        q.ticketState === "consumed",
      "QWR_MULTI_ANSWER_FINAL_MISMATCH",
    );
    complete("answers", { differentActors: 2, answerCount: 2, ticketConsumed: 1 });
  });
  await step(
    "recruitment_current_caller_exact_retries_and_no_duplicate_or_admin_body_leak",
    customer,
    async () => {
      const q = await get("normal");
      const captured = state.appWrites["create-normal"]?.data;
      if (captured) {
        const r = ok(
          await rpc(customer, "qwr_create", {
            _ticket_id: captured.ticketId,
            _title: captured.title,
            _body: captured.body,
            _kind: captured.kind,
            _options: captured.options,
            _request_id: captured.requestId,
          }),
          "QWR_CREATE_REPLAY",
        );
        ensure(
          r.replayed && r.item.id === q.id && r.item.answerCount === 2,
          "QWR_SAME_CREATE_REQUIRED",
        );
      }
      const answer = state.appWrites["answer-normal-" + C]?.data;
      if (answer) {
        const r = ok(
          await rpc(C, "qwr_action", {
            _id: answer.id,
            _action: answer.action,
            _expected_revision: answer.expectedRevision,
            _counselor_id: answer.counselorId,
            _body: answer.body,
            _choice: answer.choice,
            _reason: answer.reason,
            _request_id: answer.requestId,
          }),
          "QWR_ANSWER_REPLAY",
        );
        ensure(r.replayed && r.item.answerCount === 2, "QWR_CURRENT_REPLAY_STATE");
      }
      reject(await act(customer, q, "join", "self-denial"), "QWF_FORBIDDEN");
      reject(await act("customer_b", q, "close", "other-close-denial"), "QWF_FORBIDDEN");
      reject(await rpc("ops_viewer", "qwr_admin_list", { _page: 1 }), "SUPPORT_FORBIDDEN");
      for (const role of [customer, "customer_b", C, D, "admin"])
        for (const action of ["close", "accept", "answer"])
          reject(
            await rpc(role, "qwf_action", {
              _id: q.id,
              _action: action,
              _expected_revision: q.revision,
              _body: "기존 경로 거부 검사",
              _choice: null,
              _reason: "기존 경로 권한 확인",
              _request_id: request("legacy-denial-" + role + "-" + action),
            }),
            "QWF_NOT_FOUND",
          );
      const meta = ok(await rpc("admin", "qwr_admin_list", { _page: 1 }), "QWR_ADMIN_LIST");
      ensure(
        !JSON.stringify(meta).includes(q.body) && !JSON.stringify(meta).includes(q.title),
        "QWR_ADMIN_BODY_LEAK",
      );
      const events = await h.handle
        .sql`SELECT kind,count(*)::int AS n FROM private.question_workflow_events WHERE question_id=${q.id}::uuid AND kind IN('consume','restore','close','answer') GROUP BY kind`;
      ensure(
        events.find((e) => e.kind === "consume")?.n === 1 &&
          !events.some((e) => e.kind === "restore") &&
          events.find((e) => e.kind === "answer")?.n === 2,
        "QWR_IMMUTABLE_LEDGER",
      );
      proof.normalLedger = events;
    },
  );
  await step("recruitment_partial_answer_natural_deadline_setup", C, async () => {
    await policy("expiry", 2);
    await ticket("partial", "expiry");
    let q = await create("partial", "text");
    state.partialDeadline ??= q.deadlineAt;
    ensure(q.deadlineAt === state.partialDeadline, "QWR_ORIGINAL_DEADLINE_PRESERVED");
    save();
    if (state.completed.partial_answer) {
      resume("partial_answer");
      return;
    }
    q = await get("partial", C);
    if (!q.joined) {
      q = ok(await act(C, q, "join", "partial-join"), "QWR_PARTIAL_JOIN").item;
    }
    if (!q.myAnswer)
      q = ok(
        await act(C, q, "answer", "partial-answer", null, "기한 만료용 합성 답변"),
        "QWR_PARTIAL_ANSWER",
      ).item;
    ensure(q.answerCount === 1 && q.status !== "closed", "QWR_PARTIAL_ANSWER_REQUIRED");
    complete("partial_answer", { deadline: state.partialDeadline });
  });
  await step(
    "recruitment_actual_answer_close_race_has_single_use_or_restore",
    customer,
    async () => {
      await ticket("race", "normal");
      let q = await create("race", "text");
      if (state.completed.race) {
        resume("race");
        const [sum] = await h.handle
          .sql`SELECT count(*)::int AS n FROM private.question_workflow_events WHERE question_id=${q.id}::uuid AND kind IN('consume','restore')`;
        ensure(sum.n === 1, "QWR_PRIOR_RACE_LEDGER_CHANGED");
        return;
      }
      if (!state.completed.join_race) {
        state.joinRaceAttempt ??= { id: q.id, revision: q.revision, runId: h.runId };
        save();
        const original = { ...q, revision: state.joinRaceAttempt.revision };
        const joined = await Promise.all([
          act(C, original, "join", "race-join-c"),
          act(D, original, "join", "race-join-d"),
        ]);
        ensure(joined.filter((r) => r.ok).length === 1, "QWR_ONE_CAS_JOIN_WINNER");
        reject(
          joined.find((r) => !r.ok),
          "QWF_STALE",
        );
        const retryRole = joined[0].ok ? D : C;
        q = await get("race", retryRole);
        if (!q.joined)
          q = ok(
            await act(retryRole, q, "join", "race-join-current-retry"),
            "QWR_FRESH_REVISION_JOIN",
          ).item;
        ensure(q.participantCount === 2, "QWR_EXACT_GOAL_CAPACITY");
        complete("join_race", {
          firstAttempt: state.joinRaceAttempt,
          currentActualRace: state.joinRaceAttempt.runId === h.runId,
        });
      } else resume("join_race");
      q = await get("race");
      state.raceAttempt ??= { id: q.id, revision: q.revision, runId: h.runId };
      save();
      const original = { ...q, revision: state.raceAttempt.revision };
      const results = await Promise.all([
        act(C, original, "answer", "race-answer", null, "경합 합성 답변"),
        act(customer, original, "close", "race-close"),
      ]);
      ensure(results.filter((r) => r.ok).length === 1, "QWR_ONE_RACE_WINNER_REQUIRED");
      reject(
        results.find((r) => !r.ok),
        "QWF_STALE",
      );
      q = await get("race");
      if (q.status !== "closed")
        q = ok(await act(customer, q, "close", "race-final-close"), "QWR_RACE_FINAL_CLOSE").item;
      const rows = await h.handle
        .sql`SELECT kind,count(*)::int n FROM private.question_workflow_events WHERE question_id=${q.id}::uuid AND kind IN('consume','restore')GROUP BY kind`;
      ensure(
        rows.length === 1 &&
          rows[0].n === 1 &&
          (q.answerCount === 1 ? rows[0].kind === "consume" : rows[0].kind === "restore"),
        "QWR_RACE_LEDGER_MISMATCH",
      );
      complete("race", { winner: rows[0].kind, answerCount: q.answerCount });
      proof.race = {
        sameRevision: state.raceAttempt.revision,
        currentActualRace: state.raceAttempt.runId === h.runId,
        ledger: rows,
      };
    },
  );
  await step("recruitment_filters_back_reload_profile_preview_and_relogin", customer, async () => {
    const page = await visit(
      customer,
      "/question-requests?scope=public&kind=choice&status=closed&sort=answers&page=999",
    );
    await expect(page.getByTestId("recruitment-card-" + state.questions.normal)).toBeVisible();
    await expect.poll(() => new URL(page.url()).searchParams.get("page") ?? "1").toBe("1");
    await page
      .getByTestId("recruitment-card-" + state.questions.normal)
      .getByRole("link")
      .click();
    const detailCard = page.getByTestId("recruitment-detail-" + state.questions.normal);
    await expect(detailCard).toContainText("답변 2개");
    await expect(detailCard).toContainText("50%");
    const links = detailCard.locator('a[href^="/counselors/"]');
    ensure((await links.count()) === 2, "QWR_COUNSELOR_PROFILE_LINKS");
    await detailCard
      .getByRole("button", { name: "상담사 소개·후기 보기", exact: true })
      .first()
      .click();
    await expect(detailCard.getByText(/공개 후기 \d+개/).first()).toBeVisible();
    await page.getByRole("button", { name: "목록으로", exact: true }).click();
    ensure(
      new URL(page.url()).searchParams.get("kind") === "choice" &&
        new URL(page.url()).searchParams.get("status") === "closed",
      "QWR_FILTER_RETURN_CHANGED",
    );
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("recruitment-card-" + state.questions.normal)).toBeVisible();
    await h.login(customer, h.sessions.get(customer));
    const again = await detail("normal");
    await expect(again.getByTestId("recruitment-detail-" + state.questions.normal)).toContainText(
      "사용 완료",
    );
    const participated = await list(D, { _scope: "participating" });
    ensure(
      participated.items.some((x) => x.id === state.questions.normal),
      "QWR_PARTICIPATING_HISTORY",
    );
  });
  await step("recruitment_admin_reasoned_inspection_public_hide_and_restore", "admin", async () => {
    if (state.completed.moderation) {
      resume("moderation");
      ensure(!(await get("normal")).hidden, "QWR_PRIOR_PUBLICATION_CHANGED");
      return;
    }
    const page = await visit("admin", "/admin/question-requests"),
      panel = page.locator("section").filter({ has: page.getByTestId("recruitment-policy") });
    await panel
      .getByRole("combobox", { name: "공개 의뢰", exact: true })
      .selectOption(state.questions.normal);
    await panel
      .getByRole("textbox", { name: "공개 의뢰 처리 사유", exact: true })
      .fill("합성 공개 질문과 답변 확인");
    await click(
      "admin",
      panel.getByRole("button", { name: "사유 남기고 열람", exact: true }),
      "inspect-normal",
      [state.questions.normal, "합성 공개 질문"],
    );
    await expect(page.getByTestId("recruitment-detail-" + state.questions.normal)).toBeVisible();
    await click(
      "admin",
      panel.getByRole("button", { name: "공개 중단", exact: true }),
      "hide-normal",
      [state.questions.normal, '"hide"'],
    );
    await expect.poll(async () => (await get("normal")).hidden).toBe(true);
    reject(await rpc("anonymous", "qwr_get", { _id: state.questions.normal }), "QWF_NOT_FOUND");
    await click(
      "admin",
      panel.getByRole("button", { name: "공개 재개", exact: true }),
      "unhide-normal",
      [state.questions.normal, '"unhide"'],
    );
    await expect.poll(async () => (await get("normal")).hidden).toBe(false);
    ensure((await get("normal", "anonymous")).answerCount === 2, "QWR_PUBLIC_RESULTS_RESTORED");
    complete("moderation");
  });
  await step(
    "recruitment_partial_expiry_uses_real_server_time_and_retains_one_consumption",
    customer,
    async () => {
      need("partial");
      if (state.completed.expiry) {
        resume("expiry");
        const q = await get("partial");
        ensure(
          q.status === "closed" &&
            q.closedReason === "expired" &&
            q.answerCount === 1 &&
            q.ticketState === "consumed",
          "QWR_PRIOR_EXPIRY_CHANGED",
        );
        return;
      }
      const [clock] = await h.handle.sql`SELECT now()::text AS now_exact`;
      const wait = Date.parse(state.partialDeadline) - Date.parse(clock.now_exact);
      ensure(wait < 180000, "QWR_BOUNDED_NATURAL_WAIT");
      await expect
        .poll(
          async () => {
            const [now] = await h.handle
              .sql`SELECT now()>=${state.partialDeadline}::timestamptz AS due`;
            return now.due;
          },
          { timeout: Math.max(20000, wait + 20000), intervals: [1000, 3000, 5000] },
        )
        .toBe(true);
      const priorExpiryState = await get("partial");
      ok(
        await rpc(customer, "qwr_refresh", { _id: state.questions.partial }),
        "QWR_EXPLICIT_EXPIRY_REFRESH",
      );
      const q = await get("partial");
      ensure(
        q.status === "closed" &&
          q.closedReason === "expired" &&
          q.answerCount === 1 &&
          q.ticketState === "consumed",
        "QWR_PARTIAL_EXPIRED_ENTITLEMENT",
      );
      ok(await rpc(customer, "qwr_refresh", { _id: q.id }), "QWR_REPEAT_REFRESH");
      const rows = await h.handle
        .sql`SELECT kind,count(*)::int n FROM private.question_workflow_events WHERE question_id=${q.id}::uuid AND kind IN('consume','restore','close') GROUP BY kind`;
      ensure(
        rows.length === 2 &&
          rows.every((r) => r.n === 1) &&
          !rows.some((r) => r.kind === "restore"),
        "QWR_PARTIAL_EXPIRY_LEDGER",
      );
      complete("expiry", {
        originalDeadline: state.partialDeadline,
        execution:
          priorExpiryState.status === "closed"
            ? "already_reconciled_by_authenticated_refresh"
            : "explicit_authenticated_refresh_after_natural_deadline",
        independentCron: false,
      });
      proof.partialExpiry = state.completed.expiry;
    },
  );
  await step(
    "recruitment_360_390_768_1365_large_font_keyboard_and_existing_private_preservation",
    customer,
    async () => {
      const page = await detail("normal");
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
          .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
          .toBeLessThanOrEqual(1);
        await h.screenshot(customer, `recruitment-${view.width}-${view.font}`);
      }
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "";
      });
      await page.getByRole("button", { name: "목록으로", exact: true }).focus();
      await page.keyboard.press("Enter");
      await expect(page.getByRole("combobox", { name: "질문 유형", exact: true })).toBeVisible();
      ensure((await baseline()) === before, "QWR_EXISTING_PRIVATE_AND_FREE_QNA_CHANGED");
      proof.originalPrivateAndFreeQnaPreserved = true;
      proof.physicalDevice = "NOT_RUN";
    },
  );
  await step(
    "recruitment_play_entry_and_anonymous_protected_destinations",
    "anonymous",
    async () => {
      const page = await visit("anonymous", "/play");
      await page.getByRole("link", { name: "질문 의뢰", exact: true }).click();
      await page.waitForURL((u) => u.pathname === "/question-requests");
      await expect(page.getByRole("heading", { name: "질문 의뢰", exact: true })).toBeVisible();
      await expect(page.getByRole("combobox", { name: "질문 유형", exact: true })).toBeVisible();
      const clickedTypes = [];
      for (const kind of ["choice", "text", "all"]) {
        await page.getByRole("combobox", { name: "질문 유형", exact: true }).selectOption(kind);
        await expect.poll(() => new URL(page.url()).searchParams.get("kind") ?? "all").toBe(kind);
        const expected = await list("anonymous", { _kind: kind });
        ensure(
          expected.items.every(
            (q) => q.visibility === "public" && (kind === "all" || q.kind === kind),
          ),
          "QWR_CLICKED_PUBLIC_TYPE_FILTER_REQUIRED",
        );
        await expect
          .poll(() =>
            page
              .locator('[data-testid^="recruitment-card-"]')
              .evaluateAll((cards) =>
                cards.map((card) => card.dataset.testid.slice("recruitment-card-".length)),
              ),
          )
          .toEqual(expected.items.map((q) => q.id));
        clickedTypes.push({
          kind,
          publicResults: expected.total,
          visibleItems: expected.items.length,
        });
      }
      const destinations = [];
      for (const [label, key, value] of [
        ["내 의뢰", "scope", "mine"],
        ["질문하기", "write", "true"],
      ]) {
        await visit("anonymous", "/question-requests");
        await page.getByRole("button", { name: label, exact: true }).click();
        const login = page.getByRole("link", { name: "로그인 후 이용", exact: true });
        await expect(login).toBeVisible();
        const href = new URL(await login.getAttribute("href"), h.target.appOrigin);
        ensure(href.pathname === "/login", "QWR_LOGIN_DESTINATION_REQUIRED");
        const target = new URL(href.searchParams.get("redirectTo"), h.target.appOrigin);
        ensure(
          target.origin === h.target.appOrigin &&
            target.pathname === "/question-requests" &&
            target.searchParams.get(key) === value,
          "QWR_ORIGINAL_PROTECTED_DESTINATION_REQUIRED",
        );
        await login.click();
        await page.waitForURL((u) => u.pathname === "/login");
        ensure(
          new URL(page.url()).searchParams.get("redirectTo") ===
            href.searchParams.get("redirectTo"),
          "QWR_LOGIN_RETURN_QUERY_CHANGED",
        );
        destinations.push({ action: label, destination: target.pathname + target.search });
      }
      proof.playEntry = {
        clicked: true,
        anonymousPublicList: true,
        clickedTypes,
        protectedDestinations: destinations,
      };
    },
  );
  return proof;
}
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  let h;
  try {
    const i = process.argv.indexOf("--config");
    h = await createHarness({
      configPath: i >= 0 ? process.argv[i + 1] : process.argv[2],
      label: "question-recruitment",
      minimumSql: 145,
    });
    await h.ready();
    await runQuestionRecruitment(h);
  } catch (e) {
    if (h)
      await h.step("recruitment_unexpected", "admin", async () => {
        throw e;
      });
    else
      console.log(
        JSON.stringify({
          status: "NOT_RUN",
          code: e.safeCode ?? e.code ?? "HARNESS_PREFLIGHT_FAILED",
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
