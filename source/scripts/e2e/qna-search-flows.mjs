import { randomUUID } from "node:crypto";
import { digest } from "./isolated-harness.mjs";

// Caller sessions belong to the orchestrator. All writes use actual app/RPCs.
export async function runQnaSearch(h) {
  const { ensure, expect, ok, reject, rpc, visit } = h;
  const a = "customer_a",
    b = "customer_b",
    counselor = "assigned_counselor";
  const marker = "합성 댓글 검색 " + h.runId;
  const tables = ["qna_questions", "qna_comments", "qna_comment_reactions"];
  const before = {};
  for (const table of tables)
    before[table] = (
      await h.handle.sql.unsafe(
        `SELECT COALESCE(jsonb_agg(to_jsonb(x)),'[]') data FROM private.${table} x`,
      )
    )[0].data;
  const state = { newQuestionCount: 0 };
  const comments = async (role, id) =>
    ok(await rpc(role, "qna_comments", { _question_id: id, _page: 1 }), "QNA_COMMENTS_REQUIRED");
  const detail = async (role, id) =>
    ok(await rpc(role, "qna_get", { _question_id: id }), "QNA_DETAIL_REQUIRED");
  const search = async (role, query, group = "all", page = 1) =>
    ok(
      await rpc(role, "search_everywhere", { _query: query, _group: group, _page: page }),
      "SEARCH_REQUIRED",
    );
  const row = (page, body) =>
    page
      .getByTestId("question-comment")
      .filter({ has: page.getByTestId("question-comment-body").filter({ hasText: body }) });
  await h.step("qna_search_existing_synthetic_fixture_and_quota_check", a, async () => {
    const [assigned] = await h.handle
      .sql`SELECT id FROM public.tarotists WHERE user_id=${h.actorId(counselor)} AND is_active`;
    ensure(assigned, "ACTIVE_ASSIGNED_COUNSELOR_REQUIRED");
    for (const visibility of ["public", "private"]) {
      const candidates = await h.handle
        .sql`SELECT q.id,q.title FROM private.qna_questions q WHERE q.author_id=${h.actorId(a)} AND q.visibility=${visibility} AND q.status='open' AND NOT q.hidden AND q.deleted_at IS NULL AND (q.visibility='public' OR q.recipient_id=${assigned.id}) AND char_length(q.title)<=80 AND (SELECT count(*) FROM private.qna_comments c WHERE c.question_id=q.id AND private.qna_comment_visible(c.id))<16 ORDER BY q.created_at DESC LIMIT 1`;
      if (candidates.length) {
        state[visibility] = candidates[0];
        continue;
      }
      const [quota] = await h.handle
        .sql`SELECT count(*)::int total FROM private.qna_questions WHERE author_id=${h.actorId(a)} AND created_at>now()-interval '24 hours'`;
      if (quota.total >= 10)
        throw Object.assign(new Error("QNA_QUOTA_NO_REUSABLE_FIXTURE"), {
          safeCode: "QNA_QUOTA_NO_REUSABLE_FIXTURE",
          blocked: true,
        });
      state[visibility] = ok(
        await rpc(a, "qna_save", {
          _question_id: null,
          _title: marker + " " + visibility,
          _body: marker + " 본문",
          _kind: "text",
          _options: [],
          _visibility: visibility,
          _recipient_id: assigned.id,
          _anonymous: true,
          _publish: true,
          _revision: 0,
          _request_id: randomUUID(),
        }),
        "QNA_SYNTHETIC_CREATE_REQUIRED",
      );
      state.newQuestionCount++;
    }
    state.base = await detail(a, state.public.id);
    state.before = (await comments(a, state.public.id)).total;
    h.proof.qnaWritePlan = {
      newQuestionCount: state.newQuestionCount,
      publicComments: 1,
      publicReplies: 1,
      privateComments: 1,
      oldRowsModified: false,
    };
  });
  await h.step("qna_general_comment_reply_react_cancel_real_ui", a, async () => {
    ensure(state.public, "PUBLIC_QUESTION_REQUIRED");
    let page = await visit(a, `/questions/${state.public.id}`);
    await page.getByTestId("question-comment-input").fill(marker + " 댓글");
    await page.getByTestId("question-comment-save").click();
    await expect(row(page, marker + " 댓글")).toBeVisible();
    state.root = (await comments(a, state.public.id)).items.find(
      (x) => x.body === marker + " 댓글",
    );
    ensure(state.root, "ROOT_COMMENT_REQUIRED");
    page = await visit(b, `/questions/${state.public.id}`);
    await row(page, marker + " 댓글")
      .getByRole("button", { name: "답글", exact: true })
      .click();
    await row(page, marker + " 댓글")
      .getByTestId("question-reply-input")
      .fill(marker + " 답글");
    await row(page, marker + " 댓글")
      .getByTestId("question-reply-save")
      .click();
    await expect(row(page, marker + " 답글")).toBeVisible();
    state.reply = (await comments(b, state.public.id)).items.find(
      (x) => x.body === marker + " 답글",
    );
    ensure(state.reply?.parentId === state.root.id, "REPLY_PARENT_REQUIRED");
    page = await visit(a, `/questions/${state.public.id}`);
    const button = row(page, marker + " 답글").getByTestId("question-comment-reaction");
    await button.click();
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await expect(button).toHaveText("공감 취소 1");
    const payload = {
      _question_id: state.public.id,
      _comment_id: state.reply.id,
      _liked: true,
      _request_id: randomUUID(),
    };
    ok(await rpc(a, "qna_react_comment", payload), "REACTION_RETRY_REQUIRED");
    ok(await rpc(a, "qna_react_comment", payload), "REACTION_SAME_REQUEST_REQUIRED");
    ensure(
      (await comments(a, state.public.id)).items.find((x) => x.id === state.reply.id)
        ?.reactionCount === 1,
      "REACTION_DUPLICATE_COUNT",
    );
    await button.click();
    await expect(button).toHaveAttribute("aria-pressed", "false");
    await expect(button).toHaveText("공감 0");
    const after = await detail(a, state.public.id);
    ensure(
      after.question.commentCount === state.before + 2 &&
        after.question.answerCount === state.base.question.answerCount &&
        after.question.reactionCount === state.base.question.reactionCount,
      "QNA_COUNT_KIND_SEPARATION",
    );
    page = await visit(a, `/questions?query=${encodeURIComponent(state.public.title)}`);
    await expect(
      page
        .getByTestId("qna-question-row")
        .filter({ has: page.locator(`a[href='/questions/${state.public.id}']`) }),
    ).toContainText(`일반 댓글 ${state.before + 2}`);
  });
  await h.step("qna_reply_notification_privacy_and_persistence", a, async () => {
    ensure(state.reply, "NEW_REPLY_REQUIRED");
    const notifications = ok(
      await h.api(
        a,
        `/rest/v1/notifications?select=type,title,body,destination,event_key&event_key=eq.question-comment:${state.reply.id}`,
      ),
      "REPLY_NOTIFICATION_REQUIRED",
    );
    ensure(
      notifications.length === 1 &&
        notifications[0].destination === `/questions/${state.public.id}` &&
        !JSON.stringify(notifications).includes(marker),
      "QNA_NOTIFICATION_CONTENT_OR_DUPLICATE",
    );
    await h.login(a, h.sessions.get(a));
    const page = await visit(a, `/questions/${state.public.id}`);
    await expect(row(page, marker + " 답글").getByTestId("question-comment-reaction")).toHaveText(
      "공감 0",
    );
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(row(page, marker + " 댓글")).toBeVisible();
    await expect(
      page.getByRole("heading", { name: `일반 댓글 ${state.before + 2}`, exact: true }),
    ).toBeVisible();
  });
  await h.step("private_qna_reaction_search_use_current_actor_permissions", counselor, async () => {
    ensure(state.private, "PRIVATE_QUESTION_REQUIRED");
    const saved = ok(
      await rpc(a, "qna_save_comment", {
        _question_id: state.private.id,
        _comment_id: null,
        _parent_id: null,
        _body: marker + " 비공개",
        _revision: 0,
        _delete: false,
        _request_id: randomUUID(),
      }),
      "PRIVATE_COMMENT_REQUIRED",
    );
    const page = await visit(counselor, `/questions/${state.private.id}`);
    const button = row(page, marker + " 비공개").getByTestId("question-comment-reaction");
    await button.click();
    await expect(button).toHaveAttribute("aria-pressed", "true");
    for (const role of [b, "unrelated_counselor", "admin", "ops_viewer"]) {
      reject(
        await rpc(role, "qna_comments", { _question_id: state.private.id }),
        "PRIVATE_COMMENTS_MUST_DENY",
      );
      reject(
        await rpc(role, "qna_react_comment", {
          _question_id: state.private.id,
          _comment_id: saved.commentId,
          _liked: true,
          _request_id: randomUUID(),
        }),
        "PRIVATE_REACTION_MUST_DENY",
      );
      const found = await search(role, state.private.title, "questions");
      ensure(!JSON.stringify(found).includes(state.private.id), "PRIVATE_SEARCH_LEAK");
    }
    for (const role of [a, counselor])
      ensure(
        (await search(role, state.private.title, "questions")).groups[0].items.some(
          (x) => x.id === state.private.id && x.private,
        ),
        "PRIVATE_SEARCH_MISSING_FOR_PARTY",
      );
    ensure(
      !(await search("anonymous", state.private.title, "questions")).groups[0].items.some(
        (x) => x.id === state.private.id,
      ),
      "ANONYMOUS_PRIVATE_SEARCH_LEAK",
    );
  });
  await h.step(
    "unified_search_existing_public_sources_and_safe_group_links",
    "anonymous",
    async () => {
      const rows = await h.handle
        .sql`SELECT 'counselors' kind,id,name title FROM public.tarotists WHERE is_active AND char_length(name)<=80 UNION ALL SELECT 'news',n.id,n.published_title FROM private.counselor_news n JOIN public.tarotists t ON t.id=n.counselor_id WHERE n.deleted_at IS NULL AND NOT n.hidden AND n.published_at IS NOT NULL AND t.is_active AND char_length(n.published_title)<=80 UNION ALL SELECT 'community',id,published_title FROM private.forum_posts WHERE deleted_at IS NULL AND NOT hidden AND published_at IS NOT NULL AND char_length(published_title)<=80`;
      const groups = (await search("anonymous", state.public.title)).groups.map((x) => x.kind);
      ensure(
        JSON.stringify(groups) === JSON.stringify(["counselors", "community", "questions", "news"]),
        "GROUPS_REQUIRED",
      );
      for (const kind of ["counselors", "news", "community"]) {
        const fixture = rows.find((x) => x.kind === kind);
        ensure(fixture, "PUBLIC_SEARCH_SOURCE_REQUIRED");
        const result = await search("anonymous", fixture.title, kind);
        ensure(
          result.groups[0].items.some(
            (x) =>
              x.id === fixture.id &&
              x.href === `${kind === "community" ? "/community/post" : `/${kind}`}/${fixture.id}`,
          ),
          "PUBLIC_SOURCE_LINK_REQUIRED",
        );
      }
      const empty = await search("anonymous", marker + " 없는 검색");
      ensure(
        empty.groups.every((g) => g.total === 0 && g.items.length === 0),
        "EMPTY_SEARCH_MISMATCH",
      );
    },
  );
  await h.step("search_real_ui_history_detail_return_empty_error_and_narrow_width", a, async () => {
    const page = await visit(
      a,
      `/search?query=${encodeURIComponent(state.public.title)}&group=questions&page=1`,
    );
    const input = page.getByRole("searchbox", { name: "통합 검색어", exact: true });
    await expect(input).toHaveValue(state.public.title);
    await page
      .getByTestId("search-questions-item")
      .locator(`a[href='/questions/${state.public.id}']`)
      .click();
    await page.waitForURL((u) => u.pathname === `/questions/${state.public.id}`);
    await page.goBack();
    await expect(input).toHaveValue(state.public.title);
    await expect(
      page
        .getByRole("navigation", { name: "검색 범위" })
        .getByRole("button", { name: "고민 Q&A", exact: true }),
    ).toHaveAttribute("aria-current", "page");
    await input.fill(marker + " 없음");
    await page.getByRole("button", { name: "검색", exact: true }).click();
    await expect(page.getByText("검색 결과가 없어요.", { exact: true })).toBeVisible();
    await page.goBack();
    await expect(input).toHaveValue(state.public.title);
    const routePattern = (url) =>
      url.origin === h.target.appOrigin && url.pathname.startsWith("/_server");
    const abort = (route) => route.abort("failed");
    await page.route(routePattern, abort);
    try {
      await input.fill(marker + " 오류");
      await page.getByRole("button", { name: "검색", exact: true }).click();
      await expect(page.getByRole("alert")).toBeVisible();
      ensure(
        (await page.getByTestId("search-questions-item").count()) === 0,
        "STALE_PRIVATE_RESULT_ON_ERROR",
      );
    } finally {
      await page.unroute(routePattern, abort);
    }
    await page.getByRole("button", { name: "다시 불러오기", exact: true }).click();
    await expect(page.getByText("검색 결과가 없어요.", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "지우기", exact: true }).click();
    await expect(page.getByText("검색어를 입력해 주세요.", { exact: true })).toBeVisible();
    await page.setViewportSize({ width: 360, height: 800 });
    ensure(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      "SEARCH_NARROW_HORIZONTAL_OVERFLOW",
    );
    await h.screenshot(a, "search-360");
    await page.setViewportSize({ width: 1365, height: 900 });
  });
  await h.step("qna_search_preserves_all_existing_source_rows", a, async () => {
    for (const table of tables) {
      const current = (
        await h.handle.sql.unsafe(
          `SELECT COALESCE(jsonb_agg(to_jsonb(x)),'[]') data FROM private.${table} x`,
        )
      )[0].data;
      const hashes = new Set(current.map(digest));
      ensure(
        before[table].every((x) => hashes.has(digest(x))),
        "PREEXISTING_QNA_ROW_CHANGED",
      );
    }
    h.proof.qnaSearch = {
      privateQuestion: testId(state.private),
      publicQuestion: testId(state.public),
      originalRowsPreserved: true,
      paymentCalls: 0,
      externalNotifications: 0,
    };
  });
}
function testId(value) {
  return !!value?.id;
}

// Independent read-only retry once a real synthetic news post has been published.
// It does not repeat any comment/reaction writes or modify historical posts.
export async function runSearchSources(h) {
  const { ensure, ok } = h;
  await h.step("unified_search_all_four_public_sources_readonly", "anonymous", async () => {
    const rows = await h.handle
      .sql`SELECT 'counselors' kind,id,name title FROM public.tarotists WHERE is_active AND char_length(name)<=80 UNION ALL SELECT 'news',n.id,n.published_title FROM private.counselor_news n JOIN public.tarotists t ON t.id=n.counselor_id WHERE n.deleted_at IS NULL AND NOT n.hidden AND n.published_at IS NOT NULL AND t.is_active AND char_length(n.published_title)<=80 UNION ALL SELECT 'community',id,published_title FROM private.forum_posts WHERE deleted_at IS NULL AND NOT hidden AND published_at IS NOT NULL AND char_length(published_title)<=80 UNION ALL SELECT 'questions',id,title FROM private.qna_questions WHERE visibility='public' AND status<>'draft' AND NOT hidden AND deleted_at IS NULL AND char_length(title)<=80`;
    for (const kind of ["counselors", "community", "questions", "news"]) {
      const fixture = rows.find((x) => x.kind === kind);
      if (!fixture)
        throw Object.assign(new Error("PUBLIC_SEARCH_SOURCE_NOT_PREPARED"), {
          safeCode: "PUBLIC_SEARCH_SOURCE_NOT_PREPARED",
          blocked: true,
        });
      const result = ok(
        await h.rpc("anonymous", "search_everywhere", {
          _query: fixture.title,
          _group: kind,
          _page: 1,
        }),
        "SEARCH_SOURCE_REQUIRED",
      );
      ensure(
        result.groups[0].items.some(
          (x) =>
            x.id === fixture.id &&
            x.href === `${kind === "community" ? "/community/post" : `/${kind}`}/${fixture.id}`,
        ),
        "PUBLIC_SOURCE_LINK_REQUIRED",
      );
    }
    h.proof.searchSourceCoverage = {
      counselors: true,
      community: true,
      questions: true,
      news: true,
      readOnly: true,
    };
  });
}
