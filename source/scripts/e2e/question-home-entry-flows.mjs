import path from "node:path";
import { createHarness, digest } from "./isolated-harness.mjs";
import { localLoginAtReturn, localLogoutPage } from "./local-login-return.mjs";

// Existing public list and authenticated composer only. No submission or new fixture.
// Existing question reads can run the normal deadline refresh; record that separately.
export async function runQuestionHomeEntry(h) {
  const { expect, ensure, step } = h;
  const page = h.sessions.get("anonymous").page;
  const proof = (h.proof.questionHomeEntry = {
    requirementId: "CM-0013-10",
    scope: "HOME_SHORTCUT_PUBLIC_LIST_EXISTING_DETAIL_ACTUAL_AUTH_COMPOSER_RETURN",
    newQuestions: 0,
    newTickets: 0,
    submittedQuestions: 0,
    directDatabaseWrites: 0,
    operatingPolicy: "UNCHANGED_LOCAL_TRIAL_TICKETS_ONLY",
    externalCalls: 0,
    realPayments: 0,
    firstPublication: "NOT_RUN",
    ownerPolicyRemaining: ["운영 가격", "운영 기한", "실제 결제 연결"],
  });
  const snapshot = async () => {
    const rows = await h.handle
      .sql`SELECT id,to_jsonb(q) data FROM private.question_workflows q ORDER BY id`;
    const tickets = await h.handle
      .sql`SELECT id,to_jsonb(t) data FROM private.question_workflow_tickets t ORDER BY id`;
    return {
      rows: new Map(rows.map((r) => [r.id, digest(r.data)])),
      tickets: new Map(tickets.map((r) => [r.id, digest(r.data)])),
    };
  };
  const before = await snapshot();
  let returnTo;
  await step(
    "home_question_shortcut_public_list_existing_detail_and_back",
    "anonymous",
    async () => {
      await page.goto(h.target.appOrigin + "/");
      const shortcut = page
        .getByRole("region", { name: "상담사 검색과 바로가기" })
        .getByRole("link", { name: "질문 의뢰", exact: true });
      await expect(shortcut).toHaveAttribute("href", "/question-requests");
      await shortcut.click();
      await page.waitForURL((u) => u.pathname === "/question-requests");
      await expect(page.getByRole("heading", { name: "질문 의뢰", exact: true })).toBeVisible();
      await expect(page.getByRole("status").filter({ hasText: /^\d+개 의뢰$/ })).toBeVisible();
      const cards = page.locator('[data-testid^="recruitment-card-"]');
      if (!(await cards.count()))
        throw Object.assign(new Error("EXISTING_PUBLIC_QUESTION_REQUIRED"), {
          safeCode: "EXISTING_PUBLIC_QUESTION_REQUIRED",
          blocked: true,
        });
      const card = cards.first(),
        title = await card.getByRole("heading").innerText();
      await card.getByRole("link", { name: title, exact: true }).click();
      await page.waitForURL(
        (u) => u.pathname === "/question-requests" && !!u.searchParams.get("id"),
      );
      await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
      await page.getByRole("button", { name: "목록으로", exact: true }).click();
      await page.waitForURL(
        (u) => u.pathname === "/question-requests" && !u.searchParams.get("id"),
      );
      await expect(page.getByRole("status").filter({ hasText: /^\d+개 의뢰$/ })).toBeVisible();
      proof.existingPublicDetailRead = true;
    },
  );
  await step("home_question_write_real_auth_return_without_submission", "anonymous", async () => {
    await page.goto(h.target.appOrigin + "/question-requests");
    await page.getByRole("button", { name: "질문하기", exact: true }).click();
    const login = page.getByRole("link", { name: "로그인 후 이용", exact: true });
    await expect(login).toBeVisible();
    await expect(page.getByTestId("recruitment-create")).toHaveCount(0);
    returnTo = new URL(await login.getAttribute("href"), h.target.appOrigin).searchParams.get(
      "redirectTo",
    );
    const parsed = new URL(returnTo, h.target.appOrigin);
    ensure(
      parsed.origin === h.target.appOrigin &&
        parsed.pathname === "/question-requests" &&
        parsed.searchParams.get("write") === "true",
      "QUESTION_HOME_SAFE_RETURN_REQUIRED",
    );
    await login.click();
    await page.waitForURL(
      (u) => u.pathname === "/login" && u.searchParams.get("redirectTo") === returnTo,
    );
    await localLoginAtReturn(h, page, "customer_a");
    await page.waitForURL(
      (u) => u.pathname === "/question-requests" && u.searchParams.get("write") === "true",
    );
    await expect(page.getByTestId("recruitment-create")).toBeVisible();
    await expect(page.getByRole("heading", { name: "새 의뢰", exact: true })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "제목", exact: true })).toHaveValue("");
    await page.reload();
    await expect(page.getByTestId("recruitment-create")).toBeVisible();
    proof.actualAuthComposerReturn = true;
  });
  await step(
    "home_question_logout_masks_private_composer_and_returns_home",
    "anonymous",
    async () => {
      await localLogoutPage(h, page);
      await expect(page.getByRole("link", { name: "로그인 후 이용", exact: true })).toBeVisible();
      await expect(page.getByTestId("recruitment-create")).toHaveCount(0);
      await page.goBack();
      await page.goto(h.target.appOrigin + "/");
      await expect(
        page
          .getByRole("region", { name: "상담사 검색과 바로가기" })
          .getByRole("link", { name: "질문 의뢰", exact: true }),
      ).toBeVisible();
    },
  );
  await step("home_question_entry_no_new_requests_or_tickets", "admin", async () => {
    const after = await snapshot();
    ensure(
      JSON.stringify([...before.rows.keys()]) === JSON.stringify([...after.rows.keys()]) &&
        JSON.stringify([...before.tickets.keys()]) === JSON.stringify([...after.tickets.keys()]),
      "QUESTION_HOME_CREATED_OR_REMOVED_RECORDS",
    );
    proof.existingQuestionReadRefreshChanges = [...before.rows].filter(
      ([id, value]) => after.rows.get(id) !== value,
    ).length;
    proof.existingTicketReadRefreshChanges = [...before.tickets].filter(
      ([id, value]) => after.tickets.get(id) !== value,
    ).length;
    proof.driverApplicationMutations = 0;
    proof.existingRecordSetPreserved = true;
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  let h;
  try {
    const flag = process.argv.indexOf("--config");
    h = await createHarness({
      configPath: flag >= 0 ? process.argv[flag + 1] : process.argv[2],
      label: "question-home-entry",
      minimumSql: 151,
    });
    await h.ready();
    await runQuestionHomeEntry(h);
  } catch (error) {
    if (h)
      await h.step("question_home_entry_unexpected", "anonymous", async () => {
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
