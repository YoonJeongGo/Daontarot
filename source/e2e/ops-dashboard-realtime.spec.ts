import { test, expect, type Page } from "@playwright/test";

/**
 * 관리자 화면에서 알림을 생성·역전환·삭제했을 때
 * 운영 대시보드(/ops/dashboard)가 즉시 갱신되는지 확인하는 회귀 테스트.
 *
 * 관리자 세션이 필요하므로 아래 중 하나가 있어야 실행된다.
 *  - E2E_ADMIN_STORAGE_STATE : 관리자 로그인 상태가 저장된 storageState JSON 경로
 *  - E2E_ADMIN_SESSION_JSON + E2E_ADMIN_STORAGE_KEY : Supabase 세션 주입값
 * 값이 없으면 테스트를 건너뛴다(로컬/미인증 CI 보호).
 */
const STORAGE_STATE = process.env["E2E_ADMIN_STORAGE_STATE"];
const SESSION_JSON = process.env["E2E_ADMIN_SESSION_JSON"];
const STORAGE_KEY = process.env["E2E_ADMIN_STORAGE_KEY"];
const HAS_ADMIN = !!STORAGE_STATE || !!(SESSION_JSON && STORAGE_KEY);

test.describe("관리자 알림 변경 → 운영 대시보드 즉시 갱신", () => {
  test.skip(!HAS_ADMIN, "관리자 세션 환경변수가 없어 건너뜁니다");
  // 두 탭 사이 실시간 반영을 보는 테스트라 브라우저 하나에서만 실행한다.
  test.skip(({ browserName }) => browserName !== "chromium", "chromium 에서만 실행");

  async function restoreSession(page: Page) {
    if (STORAGE_STATE || !SESSION_JSON || !STORAGE_KEY) return;
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await page.evaluate(
      ([key, value]) => window.localStorage.setItem(key as string, value as string),
      [STORAGE_KEY, SESSION_JSON],
    );
  }

  async function openOps(page: Page) {
    await restoreSession(page);
    await page.goto("/ops/dashboard", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("ops-dashboard")).toBeVisible({ timeout: 30_000 });
  }

  async function openAdmin(page: Page) {
    await restoreSession(page);
    await page.goto("/admin/config-fallback-alerts", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("admin-config-fallback-page")).toBeVisible({
      timeout: 30_000,
    });
  }

  /** 대시보드의 누적 이벤트 수가 증가할 때까지 기다린다. */
  async function expectEventBump(ops: Page, before: number) {
    await expect
      .poll(
        async () =>
          Number((await ops.getByTestId("ops-dashboard").getAttribute("data-event-count")) ?? "0"),
        { timeout: 15_000, message: "운영 대시보드 이벤트 수가 증가하지 않았습니다" },
      )
      .toBeGreaterThan(before);
  }

  test("알림 생성·역전환·삭제가 대시보드에 즉시 반영된다", async ({ browser }) => {
    const context = await browser.newContext(STORAGE_STATE ? { storageState: STORAGE_STATE } : {});
    const ops = await context.newPage();
    const admin = await context.newPage();

    try {
      await openOps(ops);
      await openAdmin(admin);

      const dashboard = ops.getByTestId("ops-dashboard");
      const alertsBefore = Number((await dashboard.getAttribute("data-row-count")) ?? "0");

      // 1) 알림 생성
      let count = Number((await dashboard.getAttribute("data-event-count")) ?? "0");
      await admin.getByTestId("admin-create-alert").click();
      await expectEventBump(ops, count);
      await expect
        .poll(async () => Number((await dashboard.getAttribute("data-row-count")) ?? "0"), {
          timeout: 15_000,
        })
        .toBeGreaterThan(alertsBefore);

      // 2) 상태 변경 후 역전환(미처리로 되돌리기)
      count = Number((await dashboard.getAttribute("data-event-count")) ?? "0");
      await admin.getByRole("button", { name: "처리 중으로" }).first().click();
      await expectEventBump(ops, count);

      count = Number((await dashboard.getAttribute("data-event-count")) ?? "0");
      await admin.getByRole("button", { name: "미처리로 되돌리기" }).first().click();
      await expectEventBump(ops, count);
      await expect(ops.getByTestId("ops-timeline-list")).toBeVisible();

      // 3) 삭제 (확인창 자동 수락)
      admin.once("dialog", (d) => void d.accept());
      count = Number((await dashboard.getAttribute("data-event-count")) ?? "0");
      await admin.locator('[data-testid^="admin-delete-alert-"]').first().click();
      await expectEventBump(ops, count);
      await expect
        .poll(async () => Number((await dashboard.getAttribute("data-row-count")) ?? "0"), {
          timeout: 15_000,
        })
        .toBe(alertsBefore);
    } finally {
      await context.close();
    }
  });
});
