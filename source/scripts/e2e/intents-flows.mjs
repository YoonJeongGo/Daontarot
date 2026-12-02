import { randomUUID } from "node:crypto";
import { digest, readPrivateJson } from "./isolated-harness.mjs";

// Run only inside an already verified isolated harness. Auth lifecycle belongs to
// the orchestrating process; no new environment, hidden seed or direct DB write.
export async function runIntents(h) {
  const { ensure, expect, ok, reject, rpc, visit } = h;
  const customer = "customer_a",
    counselor = "assigned_counselor";
  let resume = null;
  if (h.config.intentResumeReceiptFile) {
    resume = readPrivateJson(h.config.intentResumeReceiptFile);
    ensure(
      resume.projectId === h.target.projectId &&
        resume.syntheticOnly &&
        resume.newPostsAllowed === 0 &&
        /^합성 전망 소원 /.test(resume.marker),
      "INTENT_RESUME_TARGET_MISMATCH",
    );
    for (const key of ["prediction", "public", "private"])
      ensure(/^[0-9a-f-]{36}$/.test(resume.posts[key]), "INTENT_RESUME_IDS_REQUIRED");
    const rows = await h.handle
      .sql`SELECT id,kind,owner_id,title FROM private.intent_posts WHERE id IN (${resume.posts.prediction},${resume.posts.public},${resume.posts.private})`;
    ensure(
      rows.length === 3 &&
        rows.every(
          (r) =>
            r.title.startsWith(resume.marker) &&
            r.owner_id === h.actorId(r.kind === "prediction" ? counselor : customer),
        ),
      "INTENT_RESUME_SYNTHETIC_OWNERSHIP_REQUIRED",
    );
    h.proof.intentResume = {
      priorRunId: resume.priorRunId,
      newPosts: 0,
      priorPrivateDeleted: !!resume.privateAlreadyDeleted,
      priorPassingScenariosNotRerun: [],
    };
  }
  const marker = resume?.marker ?? "합성 전망 소원 " + h.runId;
  const posts = { ...(resume?.posts ?? {}) };
  const rerun = new Set([
    "intents_quota_and_active_counselor_preconditions",
    "prediction_real_application_draft_edit_publish_immutable_history",
    "prediction_real_application_comment_reply_reactions",
    "prediction_and_wish_actual_reports_admin_hide_restore",
    "intents_four_widths_keyboard_large_font_capture",
  ]);
  const step = async (name, role, fn) => {
    if (
      resume &&
      (!rerun.has(name) ||
        (h.config.intentRecoveryPhase === "comments" &&
          name !== "prediction_real_application_comment_reply_reactions"))
    ) {
      h.proof.intentResume.priorPassingScenariosNotRerun.push({
        name,
        status: "NOT_RUN_THIS_RECOVERY",
      });
      return;
    }
    return h.step(name, role, fn);
  };
  const original = {};
  const tables = [
    "intent_posts",
    "intent_versions",
    "intent_comments",
    "intent_reactions",
    "intent_reports",
    "intent_audit",
  ];
  for (const table of tables)
    original[table] = (
      await h.handle.sql.unsafe(
        `SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY to_jsonb(x)::text),'[]'::jsonb) data FROM private.${table} x`,
      )
    )[0].data;
  h.proof.intentWritePlan = {
    predictionPosts: resume ? 0 : 1,
    publicWishes: resume ? 0 : 1,
    privateWishes: resume ? 0 : 1,
    comments: h.config.intentRecoveryPhase === "comments" ? 0 : 1,
    replies: h.config.intentRecoveryPhase === "comments" ? 0 : 1,
    reports: h.config.intentRecoveryPhase === "comments" ? 0 : 2,
    oldRowsChanged: false,
  };
  const detail = async (role, id) =>
    ok(await rpc(role, "intent_get", { _id: id, _page: 1 }), "INTENT_DETAIL_REQUIRED");
  const list = async (role, kind, scope = "all", query = marker) =>
    ok(
      await rpc(role, "intent_list", {
        _kind: kind,
        _scope: scope,
        _topic: "all",
        _period: "all",
        _query: query,
        _page: 1,
        _sort: "latest",
      }),
      "INTENT_LIST_REQUIRED",
    );
  const route = (kind, id) => `/${kind === "prediction" ? "predictions" : "wishes"}?postId=${id}`;
  async function createInUI(role, kind, visibility, suffix) {
    const page = await visit(role, `/${kind === "prediction" ? "predictions" : "wishes"}`);
    await page
      .getByRole("button", { name: kind === "prediction" ? "전망 쓰기" : "소원 쓰기", exact: true })
      .click();
    await page.getByRole("textbox", { name: "제목", exact: true }).fill(marker + " " + suffix);
    await page
      .getByRole("textbox", { name: "내용", exact: true })
      .fill(marker + " " + suffix + " 내용");
    await page.getByRole("combobox", { name: "주제", exact: true }).selectOption("life");
    if (kind === "prediction")
      await page.getByLabel("대상 날짜", { exact: true }).fill("2099-01-01");
    else
      await page.getByRole("combobox", { name: "공개 범위", exact: true }).selectOption(visibility);
    await page.getByRole("button", { name: "초안 저장", exact: true }).click();
    await page.waitForURL(
      (url) =>
        /^[0-9a-f-]{36}$/.test(url.searchParams.get("postId") ?? "") &&
        url.searchParams.get("write") !== "true",
    );
    const id = new URL(page.url()).searchParams.get("postId");
    ensure(id, "SAVED_INTENT_ID_REQUIRED");
    await expect(
      page.getByRole("heading", { name: marker + " " + suffix, exact: true }),
    ).toBeVisible();
    return id;
  }
  async function publishInUI(role, kind, id, visibility) {
    const page = await visit(role, route(kind, id));
    const name = visibility === "private" ? "나만 보기로 저장" : "공개하기";
    await page.getByRole("button", { name, exact: true }).click();
    await page.getByRole("alertdialog").getByRole("button", { name, exact: true }).click();
    await expect.poll(async () => !!(await detail(role, id)).post.publishedAt).toBe(true);
    await expect(page.getByText(/최초 게시/)).toBeVisible();
  }
  async function reportInUI(role, kind, id, suffix) {
    const page = await visit(role, route(kind, id));
    await page.getByRole("button", { name: "글 신고", exact: true }).click();
    await page
      .getByRole("textbox", { name: "신고 내용", exact: true })
      .fill(marker + " " + suffix + " 신고검사");
    await page.getByRole("button", { name: "신고 접수", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "신고 내용", exact: true })).toHaveCount(0);
  }
  await step("intents_quota_and_active_counselor_preconditions", counselor, async () => {
    for (const [role, planned] of [
      [customer, 2],
      [counselor, 1],
    ]) {
      const [quota] = await h.handle
        .sql`SELECT count(*)::integer count FROM private.intent_posts WHERE owner_id=${h.actorId(role)} AND created_at>now()-interval '24 hours'`;
      ensure(quota.count + (resume ? 0 : planned) <= 10, "INTENT_WRITE_QUOTA_INSUFFICIENT");
    }
    ensure(
      ok(await rpc(counselor, "intent_context", { _kind: "prediction" }), "COUNSELOR_CONTEXT")
        .canWrite,
      "ACTIVE_COUNSELOR_REQUIRED",
    );
    ensure(
      !ok(await rpc(customer, "intent_context", { _kind: "prediction" }), "CUSTOMER_CONTEXT")
        .canWrite,
      "CUSTOMER_CANNOT_AUTHOR_PREDICTIONS",
    );
  });
  await step(
    "prediction_real_application_draft_edit_publish_immutable_history",
    counselor,
    async () => {
      if (!resume) posts.prediction = await createInUI(counselor, "prediction", "public", "전망");
      else await visit(counselor, route("prediction", posts.prediction));
      const page = h.sessions.get(counselor).page;
      if (!(await detail(counselor, posts.prediction)).post.contentLocked) {
        await page.getByRole("button", { name: "초안 수정", exact: true }).click();
        await page
          .getByRole("textbox", { name: "내용", exact: true })
          .fill(marker + " 전망 게시 전 수정");
        await page.getByRole("button", { name: "초안 저장", exact: true }).click();
        await expect(page.getByText(marker + " 전망 게시 전 수정", { exact: true })).toBeVisible();
        await publishInUI(counselor, "prediction", posts.prediction, "public");
      }
      const state = await detail(counselor, posts.prediction);
      ensure(
        state.versions.length === 1 && state.versions[0].body === marker + " 전망 게시 전 수정",
        "FIRST_PUBLISHED_VERSION_REQUIRED",
      );
      reject(
        await rpc(counselor, "intent_save", {
          _id: posts.prediction,
          _kind: "prediction",
          _title: marker + " 결과를 본 수정",
          _body: "과거 게시본을 바꿀 수 없어야 해요",
          _topic: "life",
          _visibility: "public",
          _target_date: "2099-01-02",
          _expected_revision: state.post.revision,
          _request_id: randomUUID(),
        }),
        "PUBLISHED_FORECAST_REWRITE_DENIED",
      );
      ensure(
        (await detail(counselor, posts.prediction)).post.targetDate === "2099-01-01",
        "PUBLISHED_DATE_PRESERVED",
      );
      await expect(page.getByRole("button", { name: "초안 수정", exact: true })).toHaveCount(0);
    },
  );
  await step("wish_real_application_private_public_visibility", customer, async () => {
    posts.private = await createInUI(customer, "wish", "private", "비공개 소원");
    await publishInUI(customer, "wish", posts.private, "private");
    reject(
      await rpc(customer, "intent_report", {
        _post_id: posts.private,
        _target_kind: "post",
        _target_id: posts.private,
        _reason: "privacy",
        _detail: marker + " 비공개는 관리자 신고함에도 보내지 않음",
        _request_id: randomUUID(),
      }),
      "PRIVATE_SELF_REPORT_CANNOT_EXPOSE_BODY",
    );
    for (const role of ["anonymous", "customer_b", counselor, "admin", "ops_viewer"]) {
      reject(
        await rpc(role, "intent_get", { _id: posts.private, _page: 1 }),
        "PRIVATE_WISH_OTHER_ROLE_DENIED",
      );
      ensure(
        !(await list(role, "wish")).items.some((p) => p.id === posts.private),
        "PRIVATE_WISH_OMITTED_FROM_PUBLIC_LIST",
      );
    }
    ensure(
      (await list(customer, "wish", "mine")).items.some((p) => p.id === posts.private),
      "PRIVATE_WISH_OWNER_LIST",
    );
    posts.public = await createInUI(customer, "wish", "public", "공개 소원");
    await publishInUI(customer, "wish", posts.public, "public");
    ensure(
      (await detail("anonymous", posts.public)).post.title === marker + " 공개 소원",
      "PUBLIC_WISH_ANON_READ",
    );
  });
  await step("prediction_real_application_comment_reply_reactions", customer, async () => {
    ensure(posts.prediction, "PREDICTION_REQUIRED");
    const before = await detail(customer, posts.prediction);
    const existingComment = before.comments.find((c) => c.body === marker + " 전망 댓글");
    const existingReply = before.comments.find((c) => c.body === marker + " 전망 답글");
    if (h.config.intentRecoveryPhase === "comments")
      ensure(existingComment && existingReply, "EXISTING_COMMENT_AND_REPLY_REQUIRED_NO_NEW_WRITES");
    let page = await visit(customer, route("prediction", posts.prediction));
    if (!existingComment) {
      await page.getByRole("textbox", { name: "댓글", exact: true }).fill(marker + " 전망 댓글");
      await page.getByRole("button", { name: "댓글 저장", exact: true }).click();
      await expect(page.getByText(marker + " 전망 댓글", { exact: true })).toBeVisible();
    }
    page = await visit(counselor, route("prediction", posts.prediction));
    if (!existingReply) {
      await page
        .locator("article")
        .filter({ has: page.getByText(marker + " 전망 댓글", { exact: true }) })
        .getByRole("button", { name: "답글", exact: true })
        .click();
      await page.getByRole("textbox", { name: "답글", exact: true }).fill(marker + " 전망 답글");
      await page.getByRole("button", { name: "답글 저장", exact: true }).click();
      await expect(page.getByText(marker + " 전망 답글", { exact: true })).toBeVisible();
    }
    await expect
      .poll(async () => {
        const latest = await detail(customer, posts.prediction);
        const parent = latest.comments.find((c) => c.body === marker + " 전망 댓글");
        const reply = latest.comments.find((c) => c.body === marker + " 전망 답글");
        return !!parent && reply?.parentId === parent.id && latest.total === 2;
      })
      .toBe(true);
    const state = await detail(customer, posts.prediction);
    const comment = state.comments.find((c) => c.body === marker + " 전망 댓글");
    const reply = state.comments.find((c) => c.body === marker + " 전망 답글");
    ensure(
      comment && reply?.parentId === comment.id && state.total === 2,
      "COMMENT_REPLY_COUNT_AGREEMENT",
    );
    const request = {
      _post_id: posts.prediction,
      _target_kind: "comment",
      _target_id: comment.id,
      _liked: true,
      _request_id: randomUUID(),
    };
    ok(await rpc(customer, "intent_react", request), "COMMENT_REACTION");
    ok(await rpc(customer, "intent_react", request), "COMMENT_REACTION_RETRY");
    ensure(
      (await detail(customer, posts.prediction)).comments.find((c) => c.id === comment.id)
        .reactionCount === 1,
      "NO_DUPLICATE_REACTION",
    );
  });
  await step("wish_real_application_support_participation_and_unlike", "customer_b", async () => {
    ensure(posts.public, "PUBLIC_WISH_REQUIRED");
    const page = await visit("customer_b", route("wish", posts.public));
    await page.getByRole("button", { name: "응원 0", exact: true }).click();
    await expect(page.getByRole("button", { name: "응원 1 취소", exact: true })).toBeVisible();
    await visit("customer_b", "/wishes?scope=participated");
    await expect(
      page.getByRole("button", { name: marker + " 공개 소원", exact: true }),
    ).toBeVisible();
    ensure(
      (await list("customer_b", "wish", "participated")).items.some((p) => p.id === posts.public),
      "PARTICIPATED_LIST_MATCHES",
    );
    await visit("customer_b", route("wish", posts.public));
    await page.getByRole("button", { name: "응원 1 취소", exact: true }).click();
    await expect(page.getByRole("button", { name: "응원 0", exact: true })).toBeVisible();
    ensure(
      !(await list("customer_b", "wish", "participated")).items.some((p) => p.id === posts.public),
      "UNLIKE_REMOVES_PARTICIPATION",
    );
  });
  await step("prediction_and_wish_actual_reports_admin_hide_restore", "admin", async () => {
    ensure(posts.prediction && posts.public, "PUBLIC_POSTS_REQUIRED");
    await reportInUI(customer, "prediction", posts.prediction, "전망");
    await reportInUI("customer_b", "wish", posts.public, "소원");
    reject(await rpc(customer, "intent_reports", { _page: 1 }), "NONADMIN_REPORTS_DENIED");
    for (const [kind, id, title] of [
      ["prediction", posts.prediction, marker + " 전망"],
      ["wish", posts.public, marker + " 공개 소원"],
    ]) {
      const page = await visit("admin", "/admin/intent-moderation");
      const row = page
        .locator("form")
        .filter({ has: page.locator("blockquote").filter({ hasText: title }) });
      await row
        .getByRole("textbox", { name: "처리 사유", exact: true })
        .fill(marker + " 검토 후 숨김");
      await row.getByRole("button", { name: "숨기기", exact: true }).click();
      await page
        .getByRole("alertdialog")
        .getByRole("button", { name: "숨기기", exact: true })
        .click();
      await expect(row.getByRole("button", { name: "숨김 해제", exact: true })).toBeVisible();
      reject(
        await rpc("anonymous", "intent_get", { _id: id, _page: 1 }),
        "HIDDEN_POST_PUBLIC_DENIED",
      );
      await row
        .getByRole("textbox", { name: "처리 사유", exact: true })
        .fill(marker + " 검토 후 복원");
      await row.getByRole("button", { name: "숨김 해제", exact: true }).click();
      await page
        .getByRole("alertdialog")
        .getByRole("button", { name: "숨김 해제", exact: true })
        .click();
      await expect(row.getByRole("button", { name: "숨기기", exact: true })).toBeVisible();
      ensure((await detail("anonymous", id)).post.kind === kind, "RESTORED_POST_PUBLIC_READ");
    }
  });
  await step("intents_reload_and_fresh_real_auth_relogin_keep_state", customer, async () => {
    ensure(posts.private, "PRIVATE_WISH_REQUIRED");
    const page = await visit(customer, route("wish", posts.private));
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(
      page.getByRole("heading", { name: marker + " 비공개 소원", exact: true }),
    ).toBeVisible();
    await page.context().clearCookies();
    await page.evaluate(() => {
      localStorage.clear();
      sessionStorage.clear();
    });
    await h.login(customer, h.sessions.get(customer));
    await visit(customer, route("wish", posts.private));
    await expect(
      page.getByRole("heading", { name: marker + " 비공개 소원", exact: true }),
    ).toBeVisible();
    ensure(
      (await detail(customer, posts.private)).post.visibility === "private",
      "RELOGIN_PRIVATE_STATE_PRESERVED",
    );
  });
  await step("intents_four_widths_keyboard_large_font_capture", customer, async () => {
    ensure(posts.public && posts.prediction, "POSTS_REQUIRED");
    const page = h.sessions.get(customer).page;
    for (const width of [360, 390, 768, 1365]) {
      await page.setViewportSize({ width, height: 900 });
      for (const [kind, id] of [
        ["wish", posts.public],
        ["prediction", posts.prediction],
      ]) {
        await visit(customer, route(kind, id));
        await expect(page.getByRole("heading", { level: 2 }).first()).toBeVisible();
        ensure(
          await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
          "INTENT_HORIZONTAL_OVERFLOW",
        );
        await page.getByRole("textbox", { name: "댓글", exact: true }).focus();
        await expect(page.getByRole("textbox", { name: "댓글", exact: true })).toBeFocused();
        await h.screenshot(customer, `${kind}-detail-${width}`);
      }
    }
    await page.setViewportSize({ width: 390, height: 900 });
    await page.addStyleTag({ content: "html{font-size:32px!important}" });
    ensure(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
      "INTENT_LARGE_FONT_OVERFLOW",
    );
    await h.screenshot(customer, "prediction-large-font-390");
    h.proof.intentVisualScope = {
      widths: [360, 390, 768, 1365],
      largeFontPx: 32,
      largeFontPercent: 200,
      physicalDevice: "NOT_RUN",
      automaticScreenshots: true,
      visualReview: "NOT_RUN",
    };
  });
  await step("wish_owner_delete_and_old_data_preservation", customer, async () => {
    ensure(posts.private, "PRIVATE_WISH_REQUIRED");
    const page = await visit(customer, route("wish", posts.private));
    await page.getByRole("button", { name: "삭제", exact: true }).click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "글 삭제", exact: true })
      .click();
    await page.waitForURL((url) => url.pathname === "/wishes" && !url.searchParams.has("postId"));
    reject(
      await rpc(customer, "intent_get", { _id: posts.private, _page: 1 }),
      "OWNER_DELETED_WISH_UNAVAILABLE",
    );
    ensure(
      !(await list(customer, "wish", "mine")).items.some((p) => p.id === posts.private),
      "DELETED_WISH_OMITTED",
    );
    for (const table of tables) {
      const now = (
        await h.handle.sql.unsafe(
          `SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY to_jsonb(x)::text),'[]'::jsonb) data FROM private.${table} x`,
        )
      )[0].data;
      const hashes = new Set(now.map(digest));
      ensure(
        original[table].every((row) => hashes.has(digest(row))),
        "EXISTING_INTENT_ROW_CHANGED",
      );
    }
    h.proof.intentSyntheticRecords = {
      prediction: !!posts.prediction,
      publicWish: !!posts.public,
      privateWishDeleted: true,
      originalRowsPreserved: true,
      posthocOutcomeAssessment: "NOT_IMPLEMENTED",
    };
  });
}
