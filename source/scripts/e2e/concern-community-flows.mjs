import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createHarness, digest, readPrivateJson } from "./isolated-harness.mjs";

// Topic selection never writes preferences. With explicit local configuration,
// one owned synthetic post may be saved/published through the existing UI when
// the actual '연애' query has no results. Preserve its state/requests on reruns.
export async function runConcernCommunity(h) {
  const { ensure, expect, ok, rpc, step, visit } = h;
  const topics = ["연애", "관계", "진로", "가족", "금전", "마음"];
  const proof = (h.proof.concernCommunity = {
    originalIds: ["CM-0009-03"],
    relatedUnclosedIds: ["CM-0010-01", "CM-0040-03", "CM-0041-03"],
    scope: "Selected concern links to public community text-search results and post detail",
    newPosts: 0,
    maximumNewOwnedPosts: 1,
    publishedPosts: 0,
    existingOwnedPostRechecks: 0,
    preferenceWrites: 0,
    directDatabaseWrites: 0,
    cases: [],
    nonemptyCases: 0,
    emptyCases: 0,
    broaderRecommendationAcceptance: "NOT_CLAIMED",
  });
  const blocked = (code) => Object.assign(new Error(code), { safeCode: code, blocked: true });
  const list = (role, topic) =>
    rpc(role, "forum_list_posts", {
      _board: "all",
      _topic: "all",
      _specialty: "all",
      _sort: "latest",
      _query: topic,
      _page: 1,
      _scope: "all",
    }).then((r) => ok(r, "CONCERN_COMMUNITY_CURRENT_RESULTS_REQUIRED"));
  const before = ok(await rpc("customer_a", "get_my_catalog_preferences"), "PREFERENCES_REQUIRED");
  await step("concern_nonempty_existing_result_or_one_owned_ui_post", "customer_a", async () => {
    const existing = await list("anonymous", "연애");
    if (existing.total > 0) {
      proof.postPreparation = "EXISTING_PUBLIC_RESULTS_READ_ONLY";
      return;
    }
    if (h.config.concernCommunity?.allowOwnedSyntheticPost !== true)
      throw blocked("OWNED_SYNTHETIC_POST_UI_CREATION_NOT_ENABLED");
    const owner = h.actorId("customer_a");
    const sql = h.handle.sql;
    const [identity] = await sql`SELECT email FROM auth.users WHERE id=${owner}`;
    ensure(identity?.email?.endsWith(".invalid"), "SYNTHETIC_POST_OWNER_REQUIRED");
    const file = path.join(h.config.outputDirectory, "concern-community-owned.local-secret.json");
    const marker = randomUUID();
    const state = fs.existsSync(file)
      ? readPrivateJson(file)
      : {
          schemaVersion: 1,
          projectId: h.target.projectId,
          syntheticOnly: true,
          owner,
          marker,
          title: `연애 이야기 · 합성 글 ${marker}`,
          body: `연애를 주제로 서로의 경험을 나누는 합성 예시입니다. 실제 상담이나 이용 후기가 아닙니다. ${marker}`,
          postId: null,
          saveAttempted: false,
          requests: [],
        };
    ensure(
      state.schemaVersion === 1 &&
        state.projectId === h.target.projectId &&
        state.syntheticOnly === true &&
        state.owner === owner &&
        /^[0-9a-f-]{36}$/i.test(state.marker ?? "") &&
        state.title === `연애 이야기 · 합성 글 ${state.marker}` &&
        state.body ===
          `연애를 주제로 서로의 경험을 나누는 합성 예시입니다. 실제 상담이나 이용 후기가 아닙니다. ${state.marker}` &&
        Array.isArray(state.requests),
      "OWNED_CONCERN_POST_STATE_MISMATCH",
    );
    const save = () =>
      fs.writeFileSync(file, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
    const readOwned = async () => {
      const matches = await sql`
        SELECT id,author_id,board,topic,specialty,title,body,published_title,published_body,
          published_at,hidden,deleted_at,revision,created_at
        FROM private.forum_posts WHERE author_id=${owner} AND title=${state.title}`;
      ensure(matches.length <= 1, "OWNED_CONCERN_POST_BUDGET_EXCEEDED");
      const row = matches[0];
      if (row) {
        ensure(
          (!state.postId || state.postId === row.id) &&
            row.author_id === owner &&
            row.body === state.body &&
            row.board === "general" &&
            row.topic === "love" &&
            row.specialty === "all",
          "OWNED_CONCERN_POST_CHANGED",
        );
        if (row.hidden || row.deleted_at) throw blocked("OWNED_CONCERN_POST_NO_LONGER_PUBLICABLE");
        state.postId = row.id;
        save();
      }
      return row;
    };
    // Keep exact application request bodies privately; no Auth headers or tokens.
    const submit = async (page, operation, matches, click) => {
      const pending = page.waitForRequest(
        (request) =>
          request.method() === "POST" &&
          new URL(request.url()).origin === h.target.appOrigin &&
          new URL(request.url()).pathname.startsWith("/_server") &&
          matches(request.postData() ?? ""),
      );
      const [request] = await Promise.all([pending, click()]);
      const record = {
        operation,
        runId: h.runId,
        sourceFingerprint: h.proof.sourceFingerprint,
        requestBody: request.postData(),
        requestSha256: digest(request.postData()),
      };
      state.requests.push(record);
      save();
      const response = await request.response();
      ensure(response, "CONCERN_APPLICATION_RESPONSE_REQUIRED");
      await response.finished();
      record.httpStatus = response.status();
      record.responseBody = await response.text();
      save();
      if (/FORUM_RATE_LIMIT|요청이 많습니다/.test(record.responseBody))
        throw blocked("OWNED_CONCERN_POST_NORMAL_CREATION_LIMIT");
      ensure(response.ok(), "CONCERN_APPLICATION_RESPONSE_FAILED");
      proof.applicationMutations ??= [];
      proof.applicationMutations.push({
        operation,
        requestSha256: record.requestSha256,
        httpStatus: record.httpStatus,
      });
    };
    let row = await readOwned();
    if (!row) {
      // A prior uncertain request never authorizes another new post.
      if (state.saveAttempted || state.postId)
        throw blocked("PRIOR_CONCERN_POST_SAVE_REQUIRES_RECONCILIATION");
      const page = await visit("customer_a", "/community/write");
      await page.getByRole("combobox", { name: "게시판", exact: true }).selectOption("general");
      await page.getByRole("combobox", { name: "주제", exact: true }).selectOption("love");
      await page.getByRole("textbox", { name: "제목", exact: true }).fill(state.title);
      await page.getByRole("textbox", { name: "내용", exact: true }).fill(state.body);
      state.saveAttempted = true;
      save();
      await submit(
        page,
        "draft_save",
        (body) => body.includes(state.marker),
        () => page.getByRole("button", { name: "임시저장", exact: true }).click(),
      );
      row = await readOwned();
      ensure(row, "CONCERN_POST_UI_SAVE_DID_NOT_PERSIST");
      proof.newPosts++;
    } else proof.existingOwnedPostRechecks++;
    if (!row.published_at) {
      const page = await visit("customer_a", "/community/write?postId=" + row.id);
      await expect(page.getByRole("textbox", { name: "제목", exact: true })).toHaveValue(
        state.title,
      );
      await expect(page.getByRole("textbox", { name: "내용", exact: true })).toHaveValue(
        state.body,
      );
      page.once("dialog", async (dialog) => {
        if (dialog.message() === "이 글을 공개할까요?") await dialog.accept();
        else await dialog.dismiss();
      });
      await submit(
        page,
        "publish",
        (body) => body.includes(row.id) && body.includes("publish"),
        () => page.getByRole("button", { name: "게시", exact: true }).click(),
      );
      row = await readOwned();
      ensure(row?.published_at, "CONCERN_POST_UI_PUBLICATION_DID_NOT_PERSIST");
      proof.publishedPosts++;
    }
    ensure(
      row.published_title === state.title && row.published_body === state.body,
      "OWNED_CONCERN_PUBLICATION_CHANGED",
    );
    const publicResult = await list("anonymous", "연애");
    ensure(
      publicResult.items.some((post) => post.id === row.id),
      "OWNED_CONCERN_POST_NOT_SEARCHABLE",
    );
    await h.login("customer_a", h.sessions.get("customer_a"));
    const own = ok(
      await rpc("customer_a", "forum_get_post", { _post_id: row.id, _page: 1, _manage: true }),
      "OWNED_CONCERN_REQUERY_REQUIRED",
    );
    ensure(own.post.canEdit && own.post.body === state.body, "OWNED_CONCERN_POST_OWNER_MISMATCH");
    state.publishedAt = row.published_at;
    state.verifiedRunId = h.runId;
    save();
    proof.ownedPostIdSha256 = digest(row.id);
    proof.ownedPostReloginPersistence = true;
    proof.postPreparation = proof.newPosts ? "NEW_OWNED_SYNTHETIC_UI_POST" : "OWNED_POST_RECOVERED";
  });
  for (const role of ["anonymous", "customer_a"]) {
    for (const topic of topics) {
      await step(
        "selected_concern_to_existing_public_community_results_" + topic,
        role,
        async () => {
          const current = await list(role, topic);
          const page = await visit(role, "/counselors#discovery");
          const discovery = page.locator("#discovery");
          const input = discovery.getByRole("checkbox", { name: topic, exact: true });
          await input.check();
          const link = discovery.getByRole("link", { name: topic + " 글", exact: true });
          const expected = "/community?" + new URLSearchParams({ query: topic });
          await expect(link).toHaveAttribute("href", expected);
          await link.focus();
          await expect(link).toBeFocused();
          await link.press("Enter");
          await page.waitForURL(
            (u) => u.pathname === "/community" && u.searchParams.get("query") === topic,
          );
          await expect(page.getByRole("heading", { name: "커뮤니티", exact: true })).toBeVisible();
          await expect(
            page.getByRole("textbox", { name: "커뮤니티 검색", exact: true }),
          ).toHaveValue(topic);
          await expect(page.getByText(`${current.total}개의 글`, { exact: true })).toBeVisible();
          await expect(page.getByTestId("forum-list-row")).toHaveCount(current.items.length);
          for (const item of current.items)
            await expect(
              page
                .getByTestId("forum-list-row")
                .getByRole("link", { name: item.title, exact: true }),
            ).toBeVisible();
          if (current.total === 0) {
            await expect(page.getByText("검색 결과가 없습니다.", { exact: true })).toBeVisible();
            proof.emptyCases++;
          } else {
            proof.nonemptyCases++;
            const post = current.items[0];
            const detail = ok(
              await rpc(role, "forum_get_post", { _post_id: post.id, _page: 1 }),
              "CONCERN_PUBLIC_DETAIL_REQUIRED",
            );
            await page
              .getByTestId("forum-list-row")
              .getByRole("link", { name: post.title, exact: true })
              .click();
            await page.waitForURL((u) => u.pathname === "/community/post/" + post.id);
            await expect(page.getByTestId("forum-post-body")).toHaveText(detail.post.body);
            await expect(
              page.getByRole("heading", { name: post.title, exact: true }),
            ).toBeVisible();
            const back = page.getByRole("link", { name: "목록으로", exact: true });
            const backUrl = new URL(await back.getAttribute("href"), h.target.appOrigin);
            ensure(backUrl.searchParams.get("query") === topic, "DETAIL_RETURN_LOST_CONCERN_QUERY");
            await page.goBack({ waitUntil: "domcontentloaded" });
            await expect(
              page.getByRole("textbox", { name: "커뮤니티 검색", exact: true }),
            ).toHaveValue(topic);
            await expect(page.getByText(`${current.total}개의 글`, { exact: true })).toBeVisible();
          }
          await page.reload({ waitUntil: "domcontentloaded" });
          await expect(
            page.getByRole("textbox", { name: "커뮤니티 검색", exact: true }),
          ).toHaveValue(topic);
          await expect(page.getByText(`${current.total}개의 글`, { exact: true })).toBeVisible();
          await page.goBack({ waitUntil: "domcontentloaded" });
          await expect(page.locator("#discovery")).toBeVisible();
          ensure(
            new URL(page.url()).pathname === "/counselors",
            "CONCERN_BACK_DESTINATION_MISMATCH",
          );
          proof.cases.push({
            role,
            topic,
            total: current.total,
            currentResultIdsSha256: digest(current.items.map((x) => x.id)),
            reloadMatched: true,
            browserBackToDiscovery: true,
            postDetailAndBack: current.total > 0 ? "PASS" : "NOT_RUN_EMPTY_QUERY",
          });
        },
      );
    }
  }
  await step("concern_community_navigation_does_not_save_preferences", "customer_a", async () => {
    const after = ok(await rpc("customer_a", "get_my_catalog_preferences"), "PREFERENCES_REQUIRED");
    ensure(digest(before) === digest(after), "CONCERN_LINK_CHANGED_SAVED_PREFERENCES");
    proof.savedPreferencesUnchanged = true;
  });
  proof.nonemptyVerification = proof.nonemptyCases
    ? "ACTUAL_CURRENT_RESULTS"
    : "NOT_RUN_NO_EXISTING_MATCHING_PUBLIC_POST";
  return proof;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  let h;
  try {
    const i = process.argv.indexOf("--config");
    h = await createHarness({
      configPath: i >= 0 ? process.argv[i + 1] : process.argv[2],
      label: "concern-community",
      minimumSql: 148,
    });
    await h.ready();
    await runConcernCommunity(h);
  } catch (error) {
    if (h)
      await h.step("concern_community_unexpected", "customer_a", async () => {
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
