import path from "node:path";
import { createHarness, digest } from "./isolated-harness.mjs";

// Read-only current public question cards; never add reactions to make a card qualify.
export async function runQuestionPopular(h) {
  const { ensure, expect, ok, rpc, step, visit } = h;
  const proof = (h.proof.questionPopular = {
    originalIds: ["CM-0135-01"],
    criterion: "At least one reaction; existing public cumulative reaction order; first five",
    directDatabaseWrites: 0,
    newQuestions: 0,
    newReactions: 0,
    cases: [],
    originalRealtimePopularityFormula: "UNKNOWN_NOT_CLAIMED",
  });
  let items;
  await step("public_reacted_question_cards_current_source", "anonymous", async () => {
    const result = ok(
      await rpc("anonymous", "qna_list", {
        _query: "",
        _kind: "all",
        _access: "public",
        _scope: "all",
        _sort: "popular",
        _page: 1,
      }),
      "CURRENT_PUBLIC_QUESTIONS_REQUIRED",
    );
    items = result.items
      .filter(
        (q) =>
          q.visibility === "public" && !q.hidden && q.status !== "draft" && q.reactionCount > 0,
      )
      .slice(0, 5);
    const excluded = await h.handle.sql`
      SELECT id FROM private.qna_questions WHERE visibility='private' OR hidden OR deleted_at IS NOT NULL OR status='draft'`;
    const serialized = JSON.stringify(result);
    ensure(
      excluded.every((q) => !serialized.includes(q.id)),
      "NONPUBLIC_QUESTION_IN_PUBLIC_RESPONSE",
    );
    proof.currentPublicTotal = result.total;
    proof.qualifiedCardCount = items.length;
    proof.existingExcludedQuestionCount = excluded.length;
    proof.qualifiedIdsSha256 = digest(items.map((q) => q.id));
    proof.multiCardNavigation =
      items.length > 1 ? "AVAILABLE" : "NOT_RUN_FEWER_THAN_TWO_EXISTING_QUALIFIED_QUESTIONS";
  });
  if (!items) return proof;
  for (const role of ["anonymous", "customer_a"]) {
    await step("public_question_card_navigation_and_original_filters", role, async () => {
      const page = await visit(role, "/questions?kind=text&access=public&sort=popular");
      const region = page.getByRole("region", { name: "공감받은 질문", exact: true });
      await expect(region).toBeVisible();
      if (!items.length) {
        await expect(
          region.getByText("아직 공감을 받은 공개 질문이 없어요.", { exact: true }),
        ).toBeVisible();
        await expect(region.getByTestId("popular-question-card")).toHaveCount(0);
        proof.cases.push({ role, status: "ACTUAL_EMPTY_STATE", nonemptyNavigation: "NOT_RUN" });
        return;
      }
      const previous = region.getByRole("button", { name: "이전 질문", exact: true });
      const next = region.getByRole("button", { name: "다음 질문", exact: true });
      await expect(previous).toBeDisabled();
      for (let index = 0; index < items.length; index++) {
        const card = region.getByTestId("popular-question-card");
        await expect(
          card.getByRole("link", { name: items[index].title, exact: true }),
        ).toHaveAttribute("href", "/questions/" + items[index].id);
        await expect(
          card.getByText(
            `공감 ${items[index].reactionCount} · 상담사 답변 ${items[index].answerCount}`,
            { exact: true },
          ),
        ).toBeVisible();
        if (index < items.length - 1) {
          await next.focus();
          await expect(next).toBeFocused();
          await next.press("Enter");
        }
      }
      await expect(next).toBeDisabled();
      for (let index = items.length - 1; index > 0; index--) await previous.click();
      const first = region
        .getByTestId("popular-question-card")
        .getByRole("link", { name: items[0].title, exact: true });
      await expect(first).toBeVisible();
      const originalUrl = page.url();
      await first.click();
      await page.waitForURL((u) => u.pathname === "/questions/" + items[0].id);
      await expect(page.getByTestId("qna-question-body")).toHaveText(items[0].body);
      await page.goBack({ waitUntil: "domcontentloaded" });
      await expect(region).toBeVisible();
      ensure(page.url() === originalUrl, "POPULAR_QUESTION_BACK_LOST_ORIGINAL_FILTERS");
      for (const width of [390, 1365]) {
        await page.setViewportSize({ width, height: 900 });
        await region.scrollIntoViewIfNeeded();
        ensure(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
          "QUESTION_POPULAR_HORIZONTAL_OVERFLOW",
        );
        await h.screenshot(role, "popular-" + role + "-" + width);
      }
      proof.cases.push({
        role,
        status: "CURRENT_PUBLIC_CARDS_AND_DETAIL",
        cards: items.length,
        keyboard: true,
        originalFiltersRestored: true,
      });
    });
  }
  return proof;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  let h;
  try {
    const i = process.argv.indexOf("--config");
    h = await createHarness({
      configPath: i >= 0 ? process.argv[i + 1] : process.argv[2],
      label: "question-popular",
      minimumSql: 148,
    });
    await h.ready();
    await runQuestionPopular(h);
  } catch (error) {
    if (h)
      await h.step("question_popular_unexpected", "customer_a", async () => {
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
