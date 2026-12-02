import path from "node:path";
import { createHarness, digest } from "./isolated-harness.mjs";

// Existing local records only. The UI may record the signed-in user's ordinary
// search/view history; no profile, booking, schedule, publication or tag writes.
export async function runSearchConcern(h) {
  const { ensure, expect, ok, rpc, step, visit } = h;
  const proof = (h.proof.searchConcern = {
    originalIds: ["CM-0040-03", "CM-0041-03"],
    scope: "Actual unified-search stored-tag links and counselor list/detail return",
    directDatabaseWrites: 0,
    newFixtures: 0,
    tagAliases: 0,
    normalHistoryWritesPermitted: true,
    cases: [],
  });
  const blocked = (code) => Object.assign(new Error(code), { safeCode: code, blocked: true });
  const snapshot = async () => {
    const counselors = await h.handle
      .sql`SELECT to_jsonb(t) AS row FROM public.tarotists t ORDER BY id`;
    const profiles = await h.handle
      .sql`SELECT to_jsonb(p) AS row FROM private.catalog_profiles p ORDER BY counselor_id`;
    const bookings = await h.handle
      .sql`SELECT to_jsonb(b) AS row FROM public.bookings b ORDER BY id`;
    return {
      counselors: digest(counselors),
      profiles: digest(profiles),
      bookings: digest(bookings),
      bookingCount: bookings.length,
    };
  };
  const list = async (role, query = {}) =>
    ok(await rpc(role, "list_catalog_counselors", { _query: query }), "CATALOG_RPC_REQUIRED");
  let before, rows, selected, concern, regions, actualTags;
  let ready = false;
  await step("search_concern_existing_exact_tag_preflight", "anonymous", async () => {
    before = await snapshot();
    rows = await h.handle
      .sql`SELECT t.id,t.name,t.is_active,COALESCE(p.region,'') AS region,COALESCE(p.concern_tags,'{}'::text[]) AS tags FROM public.tarotists t LEFT JOIN private.catalog_profiles p ON p.counselor_id=t.id ORDER BY t.id`;
    selected = rows.find((row) => row.is_active && row.tags.length > 0 && row.name.length <= 80);
    if (!selected) throw blocked("SEARCH_EXISTING_PUBLIC_STORED_TAG_REQUIRED");
    concern = selected.tags[0];
    const result = await list("anonymous", { size: 1 });
    actualTags = [...new Set(rows.filter((r) => r.is_active).flatMap((r) => r.tags))].sort();
    regions = [...new Set(rows.filter((r) => r.is_active && r.region).map((r) => r.region))].sort();
    ensure(
      JSON.stringify([...result.concerns].sort()) === JSON.stringify(actualTags),
      "PUBLIC_TAG_FACETS_MISMATCH",
    );
    ensure(
      JSON.stringify([...result.regions].sort()) === JSON.stringify(regions),
      "PUBLIC_REGION_FACETS_MISMATCH",
    );
    proof.existingRecords = before;
    proof.selectedCounselorHash = digest(selected.id);
    proof.exactStoredTagHash = digest(concern);
    proof.publicTagCount = actualTags.length;
    ready = true;
  });
  if (!ready) return proof;

  for (const role of ["anonymous", "customer_a"]) {
    await step("search_concern_exact_tag_count_and_private_exclusion", role, async () => {
      const expectedIds = rows
        .filter((r) => r.is_active && r.tags.includes(concern))
        .map((r) => r.id)
        .sort();
      const result = await list(role, { concern, size: 24 });
      ensure(result.total === expectedIds.length, "EXACT_CONCERN_COUNT_MISMATCH");
      const ids = [];
      for (let page = 1; page <= Math.ceil(result.total / 24); page++) {
        const current = page === 1 ? result : await list(role, { concern, size: 24, page });
        ensure(
          current.items.every((item) => item.concernTags.includes(concern)),
          "TAG_ALIAS_OR_PARTIAL_MATCH",
        );
        ids.push(...current.items.map((item) => item.id));
      }
      ensure(
        JSON.stringify(ids.sort()) === JSON.stringify(expectedIds),
        "PUBLIC_CONCERN_IDS_MISMATCH",
      );
      proof.cases.push({ role, exactTagCount: result.total, idSetHash: digest(ids) });
    });

    await step("search_concern_chip_query_filters_detail_back_reload", role, async () => {
      const query = {
        query: selected.name,
        group: "all",
        concern: "",
        region: selected.region,
        sort: "price_asc",
        field: "tarot",
        method: "booking",
        page: "1",
      };
      const page = await visit(role, "/search?" + new URLSearchParams(query));
      const section = page.getByRole("region", { name: "고민으로 선생님 찾기" });
      const chip = section.getByRole("link", { name: concern, exact: true });
      await expect(chip).toBeVisible();
      const labels = await section.getByRole("link").allTextContents();
      ensure(
        JSON.stringify(labels.map((v) => v.trim()).sort()) === JSON.stringify(actualTags),
        "UI_TAG_FACETS_MISMATCH",
      );
      const href = new URL(await chip.getAttribute("href"), h.target.appOrigin);
      ensure(
        href.pathname === "/counselors" &&
          href.searchParams.get("concern") === concern &&
          href.searchParams.get("query") === selected.name &&
          href.searchParams.get("region") === selected.region &&
          href.searchParams.get("sort") === "price_asc" &&
          Number(href.searchParams.get("page")) === 1 &&
          !href.searchParams.has("group"),
        "CONCERN_DESTINATION_FILTER_LOSS",
      );
      await chip.click();
      await page.waitForURL((url) => url.pathname === "/counselors");
      const checkList = async () => {
        await expect(page.getByRole("combobox", { name: "고민 주제", exact: true })).toHaveValue(
          concern,
        );
        await expect(page.getByLabel("상담사·지역·고민 검색")).toHaveValue(selected.name);
        await expect(page.getByRole("combobox", { name: "활동 지역", exact: true })).toHaveValue(
          selected.region,
        );
        await expect(page.getByRole("combobox", { name: "정렬", exact: true })).toHaveValue(
          "price_asc",
        );
        await expect(page.locator(`#counselor-${selected.id}`)).toBeVisible();
      };
      await checkList();
      const matched = await list(role, {
        query: selected.name,
        concern,
        region: selected.region,
        sort: "price_asc",
      });
      await expect(page.getByRole("region", { name: "상담사 검색 결과" })).toContainText(
        `선생님 ${matched.total}명`,
      );
      const detail = () =>
        page
          .locator(`#counselor-${selected.id}`)
          .getByRole("link", { name: "상세 보기", exact: true });
      await detail().click();
      await page.waitForURL((url) => url.pathname === `/counselors/${selected.id}`);
      await expect(page.getByRole("link", { name: "선생님 목록", exact: true })).toBeVisible();
      await page.goBack({ waitUntil: "domcontentloaded" });
      await checkList();
      await page.reload({ waitUntil: "domcontentloaded" });
      await checkList();
      await detail().click();
      await page.waitForURL((url) => url.pathname === `/counselors/${selected.id}`);
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.getByRole("link", { name: "선생님 목록", exact: true }).click();
      await checkList();
      ensure(
        new URL(page.url()).hash === `#counselor-${selected.id}`,
        "RETURN_CARD_ANCHOR_MISSING",
      );
      proof.cases.push({
        role,
        queryAndExactConcern: true,
        regionAndSort: true,
        browserBack: true,
        listReload: true,
        detailReloadAndExplicitReturn: true,
        cardAnchor: true,
      });
    });

    await step("search_concern_empty_and_nonexistent_tag_no_alias", role, async () => {
      let nonexistent = "등록되지 않은 고민";
      while (actualTags.includes(nonexistent)) nonexistent += "x";
      ensure(nonexistent.length <= 30, "NO_UNUSED_VALID_TAG");
      for (const filters of [
        { concern: nonexistent },
        { concern, query: "없는검색" + digest(selected.id).slice(0, 16) },
      ]) {
        const data = await list(role, filters);
        ensure(data.total === 0 && data.items.length === 0, "EMPTY_RESULT_EXPECTED");
        const page = await visit(role, "/counselors?" + new URLSearchParams(filters));
        await expect(
          page.getByText("조건에 맞는 선생님이 없습니다.", { exact: true }),
        ).toBeVisible();
        await expect(
          page.getByRole("region", { name: "상담사 검색 결과" }).locator("article"),
        ).toHaveCount(0);
        await expect(page.getByRole("combobox", { name: "고민 주제", exact: true })).toHaveValue(
          filters.concern,
        );
      }
    });

    await step("search_concern_real_application_rejects_malformed_tags", role, async () => {
      const page = await visit(role, "/search");
      const result = await page.evaluate(async () => {
        const { listCounselorsFn } = await import("/src/lib/catalog.functions.ts");
        const valid = await listCounselorsFn({ data: { size: 1 } });
        if (!Array.isArray(valid?.items)) throw new Error("APPLICATION_CATALOG_UNAVAILABLE");
        const outcomes = [];
        for (const concern of ["가".repeat(31), ["연애"], { tag: "연애" }]) {
          try {
            await listCounselorsFn({ data: { concern } });
            outcomes.push(false);
          } catch (error) {
            // A network outage or authentication error is not input-rejection evidence.
            outcomes.push(
              typeof error?.message === "string" &&
                error.message.includes("concern") &&
                /too_big|invalid_type/.test(error.message),
            );
          }
        }
        return outcomes;
      });
      ensure(result.length === 3 && result.every(Boolean), "MALFORMED_TAG_ACCEPTED");
    });
  }

  await step(
    "search_concern_private_only_records_absent_counts_previews_facets",
    "anonymous",
    async () => {
      const hidden = rows.filter((r) => !r.is_active);
      if (!hidden.length) throw blocked("SEARCH_EXISTING_PRIVATE_COUNSELOR_REQUIRED");
      for (const row of hidden) {
        const search = ok(
          await rpc("anonymous", "search_everywhere", {
            _query: row.name,
            _group: "counselors",
            _page: 1,
          }),
          "PUBLIC_SEARCH_REQUIRED",
        );
        ensure(
          !search.groups.some((g) => g.items.some((item) => item.id === row.id)),
          "PRIVATE_SEARCH_PREVIEW_LEAK",
        );
        const catalog = await list("anonymous", { query: row.name });
        ensure(!catalog.items.some((item) => item.id === row.id), "PRIVATE_CATALOG_PREVIEW_LEAK");
        ensure(
          search.groups[0]?.total === catalog.total,
          "SEARCH_COUNT_DIFFERS_FROM_PUBLIC_CATALOG",
        );
      }
      proof.privateCounselorsChecked = hidden.length;
    },
  );

  await step(
    "search_concern_filters_page_retained_and_responsive_layout",
    "customer_a",
    async () => {
      const filters = {
        query: selected.name,
        concern,
        region: selected.region,
        sort: "rating",
        page: "2",
      };
      const page = await visit("customer_a", "/counselors?" + new URLSearchParams(filters));
      await expect(page.getByRole("region", { name: "상담사 검색 결과" })).toBeVisible();
      await page.reload({ waitUntil: "domcontentloaded" });
      await expect(page.getByRole("button", { name: "이전 페이지", exact: true })).toBeEnabled();
      ensure(Number(new URL(page.url()).searchParams.get("page")) === 2, "RELOADED_PAGE_LOST");
      await page.getByRole("button", { name: "이전 페이지", exact: true }).click();
      await expect(page.locator(`#counselor-${selected.id}`)).toBeVisible();
      for (const width of [360, 390, 768, 1365]) {
        await page.setViewportSize({ width, height: 900 });
        ensure(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
          "CATALOG_HORIZONTAL_OVERFLOW",
        );
      }
      await page.setViewportSize({ width: 390, height: 900 });
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "200%";
      });
      ensure(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        "CATALOG_LARGE_TEXT_OVERFLOW",
      );
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "";
      });
      await visit("customer_a", "/search");
      const chip = page
        .getByRole("region", { name: "고민으로 선생님 찾기" })
        .getByRole("link", { name: concern, exact: true });
      await chip.focus();
      await page.keyboard.press("Enter");
      await expect(page.getByRole("combobox", { name: "고민 주제", exact: true })).toHaveValue(
        concern,
      );
      proof.viewportWidths = [360, 390, 768, 1365];
      proof.largeTextPercent = 200;
      proof.keyboardConcernSelection = true;
    },
  );
  await step("search_concern_original_profiles_tags_bookings_preserved", "database", async () => {
    const after = await snapshot();
    ensure(JSON.stringify(after) === JSON.stringify(before), "ORIGINAL_RECORDS_CHANGED");
    proof.finalRecords = after;
  });
  await step("search_concern_anonymous_normal_screens_for_visual_review", "anonymous", async () => {
    for (const width of [390, 1365]) {
      const page = h.sessions.get("anonymous").page;
      await page.setViewportSize({ width, height: 900 });
      await visit("anonymous", "/search?" + new URLSearchParams({ query: selected.name }));
      await expect(
        page
          .getByRole("region", { name: "고민으로 선생님 찾기" })
          .getByRole("link", { name: concern, exact: true }),
      ).toBeVisible();
      await h.screenshot("anonymous", `stored-concern-search-${width}`);
      await visit(
        "anonymous",
        "/counselors?" +
          new URLSearchParams({
            query: selected.name,
            concern,
            region: selected.region,
            sort: "price_asc",
          }),
      );
      await expect(page.locator(`#counselor-${selected.id}`)).toBeVisible();
      await h.screenshot("anonymous", `stored-concern-results-${width}`);
    }
    proof.visualReview = {
      capturedWidths: [390, 1365],
      publicAnonymousOnly: true,
      actualContentReady: true,
      visuallyReviewed: false,
    };
  });
  return proof;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  const h = await createHarness({
    configPath: process.argv[2],
    label: "search-concern",
    minimumSql: 151,
  });
  try {
    await h.ready();
    await runSearchConcern(h);
  } finally {
    process.exitCode = (await h.finish()).status === "PASS" ? 0 : 1;
  }
}
