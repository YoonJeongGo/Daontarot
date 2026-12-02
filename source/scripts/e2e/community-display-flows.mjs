import path from "node:path";
import { createHarness, digest } from "./isolated-harness.mjs";

export async function runCommunityDisplay(h) {
  const { step, ensure, expect, visit, rpc, ok } = h;
  h.proof.privateShareFixture = { created: 0, quotaChanged: false, clock: "actual database now()" };
  await step("private_share_fixture_real_UI_when_missing", "customer_a", async () => {
    const existing = await h.handle
      .sql`SELECT id FROM private.intent_posts WHERE owner_id=${h.actorId("customer_a")} AND visibility='private' AND deleted_at IS NULL LIMIT 1`;
    if (existing.length) return;
    const [quota] = await h.handle
      .sql`SELECT now() server_time,count(*)::integer used FROM private.intent_posts WHERE owner_id=${h.actorId("customer_a")} AND created_at>now()-interval '24 hours'`;
    h.proof.privateShareFixture.quota = {
      serverTime: quota.server_time,
      used: quota.used,
      planned: 1,
      limit: 10,
    };
    if (quota.used >= 10)
      throw Object.assign(new Error("PRIVATE_INTENT_DAILY_QUOTA_EXHAUSTED"), {
        safeCode: "PRIVATE_INTENT_DAILY_QUOTA_EXHAUSTED",
        blocked: true,
      });
    const page = await visit("customer_a", "/wishes");
    await page.getByRole("button", { name: "소원 쓰기", exact: true }).click();
    await page
      .getByRole("textbox", { name: "제목", exact: true })
      .fill("합성 링크 공개 범위 확인 2026-10-29");
    await page
      .getByRole("textbox", { name: "내용", exact: true })
      .fill("본인만 확인하는 합성 소원입니다.");
    await page.getByRole("combobox", { name: "주제", exact: true }).selectOption("life");
    await page.getByRole("combobox", { name: "공개 범위", exact: true }).selectOption("private");
    await page.getByRole("button", { name: "초안 저장", exact: true }).click();
    await page.waitForURL(
      (url) =>
        /^[0-9a-f-]{36}$/.test(url.searchParams.get("postId") ?? "") &&
        url.searchParams.get("write") !== "true",
    );
    const id = new URL(page.url()).searchParams.get("postId");
    await page.getByRole("button", { name: "나만 보기로 저장", exact: true }).click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "나만 보기로 저장", exact: true })
      .click();
    await expect
      .poll(
        async () =>
          !!ok(await rpc("customer_a", "intent_get", { _id: id, _page: 1 }), "PRIVATE_OWN_READ")
            .post.publishedAt,
      )
      .toBe(true);
    h.proof.privateShareFixture.created = 1;
    h.proof.privateShareFixture.id = id;
  });
  const snapshot = async () =>
    (
      await h.handle
        .sql`SELECT COALESCE(jsonb_agg(to_jsonb(p) ORDER BY id),'[]'::jsonb) data FROM private.intent_posts p`
    )[0].data;
  const before = digest(await snapshot());
  h.proof.communityDisplay = {
    newPosts: 0,
    editedPosts: 0,
    deletedPosts: 0,
    externalMessages: 0,
    copiedPublicLinks: [],
    physicalDevices: "NOT_RUN",
  };
  await step("qna_search_clear_preserves_filters_and_back_reload_input", "customer_a", async () => {
    const page = await visit(
      "customer_a",
      "/questions?query=%ED%95%A9%EC%84%B1&kind=text&access=public&sort=popular&page=1",
    );
    await expect(page.getByLabel("질문 검색")).toHaveValue("합성");
    await page.getByRole("button", { name: "지우기", exact: true }).click();
    await expect(page.getByLabel("질문 검색")).toHaveValue("");
    await expect.poll(() => new URL(page.url()).searchParams.get("query") ?? "").toBe("");
    const url = new URL(page.url());
    ensure(
      url.searchParams.get("kind") === "text" &&
        url.searchParams.get("access") === "public" &&
        url.searchParams.get("sort") === "popular",
      "FILTERS_MUST_SURVIVE_CLEAR",
    );
    await page.goBack({ waitUntil: "domcontentloaded" });
    await expect(page.getByLabel("질문 검색")).toHaveValue("합성");
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByLabel("질문 검색")).toHaveValue("합성");
    await page.setViewportSize({ width: 390, height: 844 });
    await h.screenshot("customer_a", "qna-clear-390");
  });
  for (const kind of ["wish", "prediction"]) {
    await step(`${kind}_stored_public_time_and_public_copy_revalidate`, "anonymous", async () => {
      const rows = await h.handle
        .sql`SELECT id,first_published_at,created_at,topic FROM private.intent_posts WHERE kind=${kind} AND published_at IS NOT NULL AND visibility='public' AND NOT hidden AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 1`;
      ensure(rows.length === 1, "EXISTING_PUBLIC_INTENT_REQUIRED");
      const item = rows[0],
        route = kind === "wish" ? "/wishes" : "/predictions";
      const page = await visit("anonymous", "/play");
      await page.locator(`a[href="${route}"]`).first().click();
      await page.getByRole("combobox", { name: "주제", exact: true }).selectOption(item.topic);
      const source = ok(
        await rpc("anonymous", "intent_get", { _id: item.id, _page: 1 }),
        "PUBLIC_INTENT_ACTUAL_READ",
      ).post;
      await page.getByRole("button", { name: source.title, exact: true }).click();
      const time = page.getByTestId("intent-elapsed");
      await expect(time).toHaveText(/방금|\d+(?:일|시간|분)(?: \d+시간)? 경과/);
      ensure(
        Date.parse(await time.getAttribute("datetime")) ===
          new Date(item.first_published_at ?? item.created_at).getTime(),
        "DISPLAY_MUST_USE_STORED_TIMESTAMP",
      );
      await h.sessions
        .get("anonymous")
        .context.grantPermissions(["clipboard-read", "clipboard-write"], {
          origin: h.target.appOrigin,
        });
      await page.getByRole("button", { name: "링크 복사", exact: true }).click();
      await expect(
        page.getByRole("status").filter({ hasText: "링크를 복사했어요." }),
      ).toBeVisible();
      const copied = await page.evaluate(() => navigator.clipboard.readText());
      const expected = `${h.target.appOrigin}${route}?postId=${item.id}`;
      ensure(copied === expected, "CANONICAL_PUBLIC_LINK_ONLY");
      h.proof.communityDisplay.copiedPublicLinks.push({
        kind,
        canonicalOnly: true,
        freshPublicRead: true,
      });
      await page.goto(copied, { waitUntil: "domcontentloaded" });
      await expect(page.getByRole("heading", { name: source.title, exact: true })).toBeVisible();
      await page.setViewportSize({ width: 390, height: 844 });
      await h.screenshot("anonymous", kind + "-time-share-390");
      await page.addStyleTag({ content: "html{font-size:200%!important}" });
      ensure(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        "LARGE_TEXT_HORIZONTAL_OVERFLOW",
      );
      await h.screenshot("anonymous", kind + "-time-share-font200");
    });
  }
  await step("private_intent_has_no_share_control_and_no_public_read", "customer_a", async () => {
    const rows = await h.handle
      .sql`SELECT id FROM private.intent_posts WHERE owner_id=${h.actorId("customer_a")} AND visibility='private' AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 1`;
    if (!rows.length)
      throw Object.assign(new Error("EXISTING_PRIVATE_INTENT_REQUIRED"), {
        blocked: true,
        safeCode: "EXISTING_PRIVATE_INTENT_REQUIRED",
      });
    const id = rows[0].id;
    const page = await visit("customer_a", "/wishes?postId=" + id);
    await expect(page.getByRole("button", { name: "삭제", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "링크 복사", exact: true })).toHaveCount(0);
    h.reject(
      await rpc("anonymous", "intent_get", { _id: id, _page: 1 }),
      "PRIVATE_INTENT_PUBLICLY_DENIED",
    );
    h.reject(
      await rpc("customer_b", "intent_get", { _id: id, _page: 1 }),
      "PRIVATE_INTENT_OTHER_USER_DENIED",
    );
  });
  await step("existing_intent_rows_preserved", "customer_a", async () =>
    ensure(digest(await snapshot()) === before, "EXISTING_INTENTS_CHANGED"),
  );
}

export async function main(configPath) {
  let h;
  try {
    h = await createHarness({ configPath, label: "community-display", minimumSql: 130 });
    await h.ready();
    await runCommunityDisplay(h);
  } catch (e) {
    if (h)
      await h.step("community_display_unexpected", "customer_a", async () => {
        throw e;
      });
    else {
      console.log(
        JSON.stringify({ status: "NOT_RUN", code: e.safeCode ?? e.code ?? "PREFLIGHT_FAILED" }),
      );
      process.exitCode = 1;
    }
  } finally {
    if (h) {
      const r = await h.finish();
      process.exitCode = r.status === "PASS" ? 0 : 1;
    }
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename))
  await main(process.argv[process.argv.indexOf("--config") + 1]);
