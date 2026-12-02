import fs from "node:fs";
import path from "node:path";
import { createHarness, digest, readPrivateJson } from "./isolated-harness.mjs";

// Root-coordinated only. Existing synthetic identities/questions/review are read.
// The sole requested mutation is an owner's first followup through the real UI.
// Normal question reads may execute the existing deadline refresh; changes are recorded.
// No booking/profile creation, historical timestamp change, or old body overwrite.
export async function runQuestionFollowup(h) {
  const { ensure, expect, ok, rpc, step, visit } = h;
  const plan = h.config.questionFollowup;
  const proof = (h.proof.questionFollowup = {
    originalIds: ["CM-0154", "CM-0151"],
    syntheticOnly: true,
    directDatabaseWrites: 0,
    newFollowups: 0,
    currentReads: 0,
    existingFollowupRechecks: 0,
    serverTimeChanges: 0,
    realPayments: 0,
    externalCalls: 0,
    visibilityCoverage: {},
    viewportChecks: [],
  });
  const blocked = (code) => Object.assign(new Error(code), { safeCode: code, blocked: true });
  if (!plan) {
    await step("question_followup_explicit_owned_plan", "customer_a", async () => {
      throw blocked("OWNED_REVIEW_AND_QUESTION_PLAN_REQUIRED");
    });
    return proof;
  }
  ensure(
    plan.ownerRole === "customer_a" &&
      [plan.reviewId, plan.counselorId, plan.questionId].every((id) =>
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id ?? ""),
      ),
    "EXPLICIT_REVIEW_COUNSELOR_QUESTION_REQUIRED",
  );
  const owner = plan.ownerRole;
  const file = path.join(h.config.outputDirectory, "question-followup-owned.local-secret.json");
  const state = fs.existsSync(file)
    ? readPrivateJson(file)
    : {
        schemaVersion: 1,
        projectId: h.target.projectId,
        syntheticOnly: true,
        owner: h.actorId(owner),
        reviewId: plan.reviewId,
        counselorId: plan.counselorId,
        questionId: plan.questionId,
        body: "상담 후 제 상황을 다시 살펴본 경험을 남깁니다. 합성 후속 기록 " + h.runId,
        receipt: null,
      };
  ensure(
    state.schemaVersion === 1 &&
      state.projectId === h.target.projectId &&
      state.syntheticOnly === true &&
      state.owner === h.actorId(owner) &&
      state.reviewId === plan.reviewId &&
      state.counselorId === plan.counselorId &&
      state.questionId === plan.questionId,
    "OWNED_FOLLOWUP_STATE_MISMATCH",
  );
  const save = () => fs.writeFileSync(file, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
  const sql = h.handle.sql;
  let review,
    question,
    privateQuestions,
    before,
    ready = false,
    followup,
    questionStatesBefore;
  const questionStates = () => sql`
    SELECT q.id,q.status,q.revision,q.closed_reason,t.state AS ticket_state
    FROM private.question_workflows q JOIN private.question_workflow_tickets t ON t.id=q.ticket_id
    JOIN auth.users u ON u.id=q.owner_id WHERE u.email LIKE '%.invalid' ORDER BY q.id`;
  const publicReviews = async () => {
    proof.currentReads++;
    return ok(
      await rpc("anonymous", "list_tarotist_review_extensions", {
        _tarotist_id: plan.counselorId,
        _sort: "followup",
        _page: 1,
        _size: 10,
        _concern: "",
        _style: "",
        _followup_only: true,
      }),
      "PUBLIC_FOLLOWUP_READ_FAILED",
    );
  };
  const extension = async () => {
    proof.currentReads++;
    return ok(
      await rpc(owner, "get_review_extensions", { _review_id: plan.reviewId }),
      "OWN_FOLLOWUP_READ_FAILED",
    );
  };
  const allQuestionPages = async (role, scope) => {
    const items = [];
    let total = null;
    for (let page = 1; page <= 100; page++) {
      const result = ok(
        await rpc(role, "qwr_list", {
          _scope: scope,
          _kind: "all",
          _status: "all",
          _sort: "recent",
          _page: page,
        }),
        "AUTHORIZED_QUESTION_LIST_FAILED",
      );
      proof.currentReads++;
      total ??= result.total;
      ensure(total === result.total && result.page === page, "QUESTION_LIST_CHANGED_DURING_READ");
      items.push(...result.items);
      if (items.length >= total) {
        ensure(
          items.length === total && new Set(items.map((q) => q.id)).size === total,
          "QUESTION_LIST_COUNT_OR_DUPLICATE",
        );
        return { items, total, first: items.slice(0, result.size) };
      }
    }
    throw blocked("QUESTION_LIST_REQUIRES_MORE_THAN_100_PAGES");
  };
  await step("question_followup_owned_fixture_readonly_preflight", owner, async () => {
    [review] = await sql`
      SELECT r.id,r.customer_id,r.booking_id,r.tarotist_id,r.body,r.rating,r.created_at,
       r.hidden_at,r.deleted_at,t.is_active,b.payment_environment,b.status,b.completed_at,b.user_id AS booking_owner,u.email,
       ((b.booking_date+b.booking_time+b.duration_min*interval '1 minute') AT TIME ZONE 'Asia/Seoul'<=now()) AS ended
      FROM private.consultation_reviews r JOIN public.tarotists t ON t.id=r.tarotist_id
      JOIN public.bookings b ON b.id=r.booking_id JOIN auth.users u ON u.id=r.customer_id
      WHERE r.id=${plan.reviewId}`;
    ensure(
      review &&
        review.customer_id === h.actorId(owner) &&
        review.tarotist_id === plan.counselorId &&
        review.email.endsWith(".invalid") &&
        review.is_active &&
        !review.hidden_at &&
        !review.deleted_at &&
        review.payment_environment === "live" &&
        review.booking_owner === h.actorId(owner) &&
        (review.status === "completed" || review.completed_at) &&
        review.ended &&
        review.body,
      "EXISTING_SYNTHETIC_COMPLETED_PUBLIC_REVIEW_REQUIRED",
    );
    question = ok(
      await rpc("anonymous", "qwr_get", { _id: plan.questionId }),
      "PUBLIC_ANSWERED_QUESTION_REQUIRED",
    ).item;
    ensure(
      question.visibility === "public" &&
        !question.hidden &&
        question.answers.some((a) => a.counselor?.id === plan.counselorId),
      "QUESTION_SAME_COUNSELOR_ANSWER_REQUIRED",
    );
    privateQuestions = await sql`
      SELECT q.id,q.title,q.owner_id,q.counselor_user_id FROM private.question_workflows q
      JOIN auth.users u ON u.id=q.owner_id WHERE q.visibility='private' AND u.email LIKE '%.invalid'`;
    ensure(
      privateQuestions.some((q) => q.owner_id === h.actorId("customer_a")) &&
        privateQuestions.some(
          (q) => ![q.owner_id, q.counselor_user_id].includes(h.actorId("customer_b")),
        ),
      "EXISTING_OWNER_AND_UNAUTHORIZED_VIEWER_QUESTION_REQUIRED",
    );
    const active = await sql`
      SELECT user_id FROM private.question_workflow_participants WHERE active
      AND user_id IN (${h.actorId("customer_a")},${h.actorId("customer_b")},
       ${h.actorId("assigned_counselor")},${h.actorId("unrelated_counselor")})`;
    ensure(
      active.some((p) => p.user_id === h.actorId(owner)),
      "ACTIVE_EXISTING_PRIVATE_QUESTION_OWNER_REQUIRED",
    );
    before = await publicReviews();
    questionStatesBefore = await questionStates();
    proof.fixture = {
      reviewSha256: digest(plan.reviewId),
      questionSha256: digest(plan.questionId),
      existingCompletedBookingReadOnly: true,
      existingPrivateQuestionCount: privateQuestions.length,
      secondOwnerPositiveCase: privateQuestions.some((q) => q.owner_id === h.actorId("customer_b"))
        ? "AVAILABLE"
        : "NOT_RUN_NO_EXISTING_SECOND_OWNER_QUESTION",
    };
    ready = true;
  });
  if (!ready) return proof;

  await step("owner_first_followup_real_application_save_or_explicit_recheck", owner, async () => {
    const current = await extension();
    if (current.followup) {
      // Preserve any prior body. A read is not counted as a new successful save.
      followup = current.followup;
      proof.existingFollowupRechecks++;
      proof.followupWriteStatus = "EXISTING_READ_ONLY";
      return;
    }
    if (plan.allowCreateFollowup !== true) throw blocked("FIRST_FOLLOWUP_WRITE_NOT_AUTHORIZED");
    ensure(!state.receipt, "PRIOR_FOLLOWUP_DISAPPEARED_REVIEW_REQUIRED");
    save();
    const page = await visit(owner, "/my-reviews");
    // Locate the known owner's exact original body; never another user's form.
    let card = page.getByTestId("my-review-card").filter({ hasText: review.body });
    for (let n = 0; n < 100; n++) {
      await expect(page.getByRole("heading", { name: "내 후기", exact: true })).toBeVisible();
      await expect(page.getByText(/^내 후기 \d+개$/)).toBeVisible();
      if ((await card.count()) === 1) break;
      const next = page.getByRole("button", { name: "다음", exact: true });
      ensure((await next.count()) === 1 && (await next.isEnabled()), "OWN_REVIEW_NOT_IN_UI_LIST");
      await next.click();
      await expect(page.getByText("불러오는 중", { exact: true })).toHaveCount(0);
    }
    await expect(card).toHaveCount(1);
    const management = card.getByRole("button", { name: "후기 작성·관리", exact: true });
    if (await management.count()) await management.click();
    await card.getByTestId("review-followup-body").fill(state.body);
    const pending = page.waitForRequest(
      (req) =>
        req.method() === "POST" &&
        new URL(req.url()).origin === h.target.appOrigin &&
        new URL(req.url()).pathname.startsWith("/_server") &&
        req.postData()?.includes(plan.reviewId) &&
        req.postData()?.includes(state.body),
    );
    const [request] = await Promise.all([
      pending,
      card.getByRole("button", { name: "후속 후기 저장", exact: true }).click(),
    ]);
    const response = await request.response();
    ensure(response?.ok(), "FOLLOWUP_APPLICATION_RESPONSE_REQUIRED");
    await response.finished();
    const saved = await extension();
    ensure(saved.followup?.body === state.body, "FOLLOWUP_PERSISTENCE_MISMATCH");
    followup = saved.followup;
    state.receipt = {
      runId: h.runId,
      sourceFingerprint: h.proof.sourceFingerprint,
      requestSha256: digest(request.postData()),
      createdAt: followup.createdAt,
      revision: saved.revision,
    };
    save();
    proof.newFollowups++;
    proof.followupWriteStatus = "NEW_REAL_UI_SAVE";
    proof.applicationMutation = state.receipt;
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByText(state.body, { exact: true })).toBeVisible();
    // An actual new login and read are separate from the first save.
    await h.login(owner, h.sessions.get(owner));
    ensure((await extension()).followup?.body === state.body, "FOLLOWUP_RELOGIN_PERSISTENCE");
  });

  await step(
    "followup_unscored_public_projection_and_same_counselor_library",
    "anonymous",
    async () => {
      ensure(followup, "FOLLOWUP_READ_OR_SAVE_REQUIRED");
      const after = await publicReviews();
      ensure(
        digest(after.stats) === digest(before.stats) &&
          digest(after.distribution) === digest(before.distribution),
        "FOLLOWUP_CHANGED_RATING_OR_REVIEW_COUNT",
      );
      const item = after.items.find((r) => r.id === plan.reviewId);
      ensure(item?.followup?.body === followup.body, "FOLLOWUP_NOT_IN_PUBLIC_PREVIEW_PAGE");
      const library = ok(
        await rpc("anonymous", "list_review_library", {
          _tarotist_id: plan.counselorId,
          _mode: "followup",
          _concern: "",
          _page: 1,
          _size: 10,
        }),
        "FOLLOWUP_LIBRARY_REQUIRED",
      );
      const serialized = JSON.stringify({ after, library });
      ensure(
        !serialized.includes(review.customer_id) && !serialized.includes(review.booking_id),
        "PUBLIC_REVIEW_OWNER_OR_BOOKING_LEAK",
      );
      ensure(
        library.items.every((r) => r.tarotistId === plan.counselorId && r.followup?.body) &&
          library.items.some((r) => r.id === plan.reviewId),
        "FOLLOWUP_LIBRARY_COUNSELOR_FILTER_MISMATCH",
      );
      proof.ratingAndCountUnchanged = true;
      proof.publicProjectionProtected = true;
    },
  );

  const returnRoute =
    "/question-requests?scope=all&kind=" + question.kind + "&sort=answers&id=" + plan.questionId;
  const returnedConditions = (url) => {
    const u = new URL(url, h.target.appOrigin);
    const p = u.searchParams;
    return {
      pathname: u.pathname,
      hash: u.hash,
      scope: p.get("scope") ?? "public",
      kind: p.get("kind") ?? "all",
      status: p.get("status") ?? "all",
      sort: p.get("sort") ?? "recent",
      page: Number(p.get("page") ?? 1),
      id: p.get("id"),
      write: p.get("write") === "true",
      position: Number(p.get("position") ?? 0),
      unexpectedKeys: [...p.keys()].filter(
        (key) =>
          !["scope", "kind", "status", "sort", "page", "id", "write", "position"].includes(key),
      ),
    };
  };
  const verifyReturn = async (page, mode) => {
    await expect(page.getByTestId("recruitment-detail-" + plan.questionId)).toBeVisible();
    const expected = returnedConditions(returnRoute);
    const actual = returnedConditions(page.url());
    proof.questionReturnChecks ??= [];
    proof.questionReturnChecks.push({ mode, expected, actual });
    ensure(
      JSON.stringify(actual) === JSON.stringify(expected),
      mode === "browser_back"
        ? "BROWSER_BACK_LOST_QUESTION_FILTERS"
        : "EXPLICIT_RETURN_LOST_QUESTION_FILTERS",
    );
  };
  const showPreview = async (role) => {
    const page = await visit(role, returnRoute);
    const detail = page.getByTestId("recruitment-detail-" + plan.questionId);
    const answer = detail
      .getByRole("heading", { name: "상담사 답변", exact: true })
      .locator("..")
      .locator(":scope > div")
      .filter({ has: page.locator(`a[href="/counselors/${plan.counselorId}"]`) });
    await expect(answer).toHaveCount(1);
    await answer.getByRole("button", { name: "상담사 소개·후기 보기", exact: true }).click();
    await expect(answer.getByRole("heading", { name: "일반 후기", exact: true })).toBeVisible();
    await expect(answer.getByRole("heading", { name: "후속 후기", exact: true })).toBeVisible();
    await expect(answer.getByText(followup.body, { exact: true })).toBeVisible();
    return { page, answer };
  };
  await step("question_preview_followup_list_browser_back_and_explicit_return", owner, async () => {
    ensure(followup, "FOLLOWUP_READ_OR_SAVE_REQUIRED");
    const { page, answer } = await showPreview(owner);
    await answer.getByRole("link", { name: "후속 후기 전체보기", exact: true }).click();
    await page.waitForURL(
      (u) => u.pathname === "/reviews" && u.searchParams.get("mode") === "followup",
    );
    ensure(
      new URL(page.url()).searchParams.get("tarotistId") === plan.counselorId,
      "REVIEW_LINK_COUNSELOR_MISMATCH",
    );
    await expect(page.getByRole("combobox", { name: "후기 보기", exact: true })).toHaveValue(
      "followup",
    );
    await expect(
      page.getByTestId("review-library-card").getByText(followup.body, { exact: true }),
    ).toBeVisible();
    const back = page.getByRole("link", { name: "질문으로 돌아가기", exact: true });
    await expect(back).toHaveAttribute("href", returnRoute);
    await page.goBack({ waitUntil: "domcontentloaded" });
    await verifyReturn(page, "browser_back");
    const second = await showPreview(owner);
    await second.answer.getByRole("link", { name: "후속 후기 전체보기", exact: true }).click();
    await expect(page.getByRole("heading", { name: "후기 모음", exact: true })).toBeVisible();
    await page.getByRole("combobox", { name: "후기 보기", exact: true }).selectOption("all");
    await expect(back).toHaveAttribute("href", returnRoute);
    await back.click();
    await verifyReturn(page, "explicit_return");
    proof.questionAndFiltersPreserved = true;
  });

  for (const role of [
    "anonymous",
    "customer_a",
    "customer_b",
    "assigned_counselor",
    "unrelated_counselor",
    "admin",
  ]) {
    await step("public_plus_only_authorized_private_question_api_and_ui", role, async () => {
      const actor = role === "anonymous" ? null : h.actorId(role);
      const active = actor
        ? await sql`SELECT 1 FROM private.question_workflow_participants WHERE user_id=${actor} AND active`
        : [];
      const permitted = privateQuestions.filter(
        (q) => active.length && [q.owner_id, q.counselor_user_id].includes(actor),
      );
      const forbidden = privateQuestions.filter((q) => !permitted.includes(q));
      const published = await allQuestionPages(role, "public");
      const mixed = await allQuestionPages(role, "all");
      const expected = [...published.items.map((q) => q.id), ...permitted.map((q) => q.id)].sort();
      ensure(
        digest(mixed.items.map((q) => q.id).sort()) === digest(expected),
        "MIXED_QUESTION_VISIBILITY_OR_COUNT_MISMATCH",
      );
      const serialized = JSON.stringify(mixed);
      for (const q of forbidden)
        ensure(
          !serialized.includes(q.id) && !serialized.includes(q.title),
          "PRIVATE_QUESTION_API_LEAK",
        );
      const page = await visit(role, "/question-requests?scope=all");
      await expect(
        page.getByRole("status").filter({ hasText: `${mixed.total}개 의뢰` }),
      ).toBeVisible();
      for (const q of mixed.first)
        await expect(page.getByText(q.title, { exact: true })).toBeVisible();
      const body = await page.locator("body").innerText();
      for (const q of forbidden) ensure(!body.includes(q.title), "PRIVATE_QUESTION_TITLE_UI_LEAK");
      await page.getByRole("button", { name: "공개 모집", exact: true }).click();
      await expect(
        page.getByRole("status").filter({ hasText: `${published.total}개 의뢰` }),
      ).toBeVisible();
      await page.getByRole("button", { name: "전체", exact: true }).click();
      await expect(
        page.getByRole("status").filter({ hasText: `${mixed.total}개 의뢰` }),
      ).toBeVisible();
      proof.visibilityCoverage[role] = {
        publicCount: published.total,
        authorizedPrivateCount: permitted.length,
        total: mixed.total,
        forbiddenTitlesAndIdsAbsent: true,
      };
    });
  }

  await step("followup_preview_responsive_and_keyboard_navigation", owner, async () => {
    ensure(followup, "FOLLOWUP_READ_OR_SAVE_REQUIRED");
    const { page, answer } = await showPreview(owner);
    for (const width of [360, 390, 768, 1365]) {
      await page.setViewportSize({ width, height: 900 });
      const link = answer.getByRole("link", { name: "후속 후기 전체보기", exact: true });
      await link.scrollIntoViewIfNeeded();
      await expect(link).toBeVisible();
      ensure(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        "FOLLOWUP_PREVIEW_HORIZONTAL_OVERFLOW",
      );
      proof.viewportChecks.push({ width, fontScale: 1, horizontalOverflow: false });
      await h.screenshot(owner, "preview-" + width);
    }
    await page.setViewportSize({ width: 390, height: 900 });
    await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
    ensure(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      "FOLLOWUP_PREVIEW_LARGE_TEXT_OVERFLOW",
    );
    proof.viewportChecks.push({ width: 390, fontScale: 2, horizontalOverflow: false });
    const link = answer.getByRole("link", { name: "후속 후기 전체보기", exact: true });
    await link.focus();
    await expect(link).toBeFocused();
    await link.press("Enter");
    await expect(page.getByRole("heading", { name: "후기 모음", exact: true })).toBeVisible();
    await h.screenshot(owner, "library-390-keyboard");
    await page.evaluate(() => (document.documentElement.style.fontSize = ""));
    await page.setViewportSize({ width: 1365, height: 900 });
  });
  proof.visibilityMutationChecks = {
    hidden: "NOT_RUN_NATIVE_USE_PGLITE_SEPARATELY",
    deleted: "NOT_RUN_NATIVE_USE_PGLITE_SEPARATELY",
    inactiveCounselor: "NOT_RUN_NATIVE_USE_PGLITE_SEPARATELY",
    reason:
      "Existing review/profile fixtures are preserved; this flow creates only a first followup when explicitly enabled.",
  };
  const questionStatesAfter = await questionStates();
  proof.existingQuestionRefresh = {
    beforeSha256: digest(questionStatesBefore),
    afterSha256: digest(questionStatesAfter),
    changed: questionStatesAfter
      .filter(
        (row) =>
          digest(row) !== digest(questionStatesBefore.find((before) => before.id === row.id)),
      )
      .map((row) => ({
        idSha256: digest(row.id),
        status: row.status,
        closedReason: row.closed_reason,
        ticketState: row.ticket_state,
      })),
  };
  return proof;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  let h;
  try {
    const i = process.argv.indexOf("--config");
    h = await createHarness({
      configPath: i >= 0 ? process.argv[i + 1] : process.argv[2],
      label: "question-followup",
      minimumSql: 148,
    });
    await h.ready();
    await runQuestionFollowup(h);
  } catch (error) {
    if (h)
      await h.step("question_followup_unexpected", "customer_a", async () => {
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
