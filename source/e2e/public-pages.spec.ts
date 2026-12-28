import { expect, test } from "@playwright/test";

test.beforeEach(async ({ context, baseURL }) => {
  const local = (url: string) =>
    ["127.0.0.1", "localhost", "[::1]"].includes(new URL(url).hostname);
  if (!baseURL || !local(baseURL)) throw new Error("Public smoke tests require a local server");
  // These tests need neither external fonts nor an authenticated backend.
  await context.route("**/*", (route) =>
    local(route.request().url()) ? route.continue() : route.abort(),
  );
  await context.routeWebSocket("**/*", (socket) =>
    local(socket.url()) ? socket.connectToServer() : socket.close(),
  );
});

test("home branding is readable after compiled CSS and has no horizontal overflow", async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  const localFailures: Array<{ path: string; status?: number; failure?: string }> = [];
  page.on("response", (response) => {
    const url = new URL(response.url());
    if (url.hostname === "127.0.0.1" && response.status() >= 400)
      localFailures.push({ path: url.pathname, status: response.status() });
  });
  page.on("requestfailed", (request) => {
    const url = new URL(request.url());
    if (url.hostname === "127.0.0.1")
      localFailures.push({ path: url.pathname, failure: request.failure()?.errorText });
  });
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/", { waitUntil: "networkidle" });
  await expect(page.getByRole("heading", { level: 1 })).toContainText("다온신타로");
  await expect(page.locator("html")).toHaveAttribute("lang", "ko");
  const branding = await page.locator(".text-shimmer").evaluateAll((nodes) =>
    nodes.map((node) => {
      const css = getComputedStyle(node);
      return { clip: css.backgroundClip, color: css.color, image: css.backgroundImage };
    }),
  );
  expect(branding.length).toBeGreaterThan(0);
  for (const text of branding) {
    if (text.image !== "none") expect(text.clip).toBe("text");
    else expect(text.color).not.toBe("rgba(0, 0, 0, 0)");
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
    true,
  );
  await testInfo.attach("local-module-network", {
    body: JSON.stringify({ errors, localFailures }, null, 2),
    contentType: "application/json",
  });
  expect(errors).toEqual([]);
});

test("service guide offers actual routes and marks unlaunched subscriptions", async ({ page }) => {
  await page.goto("/pricing", { waitUntil: "networkidle" });
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("서비스 이용 안내");
  await expect(page.getByText("구독 요금제 준비 중", { exact: true })).toBeVisible();
  await expect(page.locator('a[href*="checkout"], a[href="#"]')).toHaveCount(0);
  await expect(page.getByRole("link", { name: "상담사와 예약 요금 확인" })).toHaveAttribute(
    "href",
    "/consult",
  );
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
    true,
  );
});

test("home skip link moves keyboard focus past the site navigation", async ({ page }) => {
  await page.goto("/", { waitUntil: "networkidle" });
  await page.keyboard.press("Tab");
  const skipLink = page.getByRole("link", { name: "본문 바로가기" });
  await expect(skipLink).toBeFocused();
  await expect(skipLink).toBeInViewport();

  await page.keyboard.press("Enter");
  await expect(page.getByRole("main")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("searchbox", { name: "상담사 이름·지역·고민 검색" })).toBeFocused();
});

test("a visitor can reveal today's card on the home page without logging in", async ({ page }) => {
  await page.route("**/_serverFn/**", (route) => route.abort());
  await page.goto("/", { waitUntil: "networkidle" });
  const today = page.getByRole("region", { name: "오늘의 카드 한 장" });
  await today.getByRole("button", { name: "오늘의 카드 뽑기" }).press("Enter");
  await expect(today.getByRole("status")).toContainText("한국시간 기준");
  await expect(today.getByRole("heading", { level: 3 })).toBeVisible();
  await expect(today.getByRole("link", { name: "선생님 찾기" })).toHaveAttribute(
    "href",
    "/counselors",
  );
  await today.getByRole("button", { name: "카드 메시지 닫기" }).click();
  await expect(today.getByRole("heading", { level: 3 })).toHaveCount(0);
});

test("desktop and tablet headers make customer signup and login easy to find", async ({ page }) => {
  await page.route("**/_serverFn/**", (route) => route.abort());
  await page.setViewportSize({ width: 834, height: 900 });
  await page.goto("/", { waitUntil: "networkidle" });
  const signup = page.getByRole("banner").getByRole("link", { name: "회원가입 · 로그인" });
  await expect(signup).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(signup).toBeVisible();
  await signup.click();
  await expect(page.getByRole("heading", { name: "회원가입 · 로그인", level: 1 })).toBeVisible();
  await expect(page.getByRole("button", { name: "PC에서 카카오 QR 로그인" })).toBeVisible();
});

test("unified search sends a public request from the signed-out browser", async ({ page }) => {
  await page.route("**/_serverFn/**", (route) => route.abort());
  await page.goto("/search?query=&group=all&page=1", { waitUntil: "networkidle" });
  const query = "public-search-test";
  await page.getByRole("searchbox", { name: "통합 검색어" }).fill(query);
  const [request] = await Promise.all([
    page.waitForRequest((request) => {
      const url = new URL(request.url());
      return (
        url.pathname.startsWith("/_serverFn/") && !!url.searchParams.get("payload")?.includes(query)
      );
    }),
    page.getByRole("button", { name: "검색", exact: true }).click(),
  ]);
  expect(request.method()).toBe("GET");
  expect(await request.headerValue("authorization")).toBeNull();
});

test("an anonymous visitor cannot open a consultation record", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/consultation/00000000-0000-4000-8000-000000000001", {
    waitUntil: "networkidle",
  });
  await expect(page.getByRole("heading", { name: "상담을 열 수 없어요" })).toBeVisible();
  const unavailable = page.getByRole("button", { name: "연결 다시 시도" });
  if (await unavailable.isVisible()) {
    await expect(page.getByRole("alert")).toContainText("로그인에 연결하지 못했어요");
  } else {
    await expect(page.getByText("로그인 후 상담 기록을 확인해주세요.")).toBeVisible();
    await expect(
      page.getByRole("main").getByRole("link", { name: "로그인", exact: true }),
    ).toHaveAttribute("href", /redirectTo=.*consultation/);
  }
  await expect(page.getByRole("textbox")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("legacy print markup is parsed without fetching its remote resources", async ({
  page,
  baseURL,
}) => {
  const attempted: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).hostname === "export-probe.invalid") attempted.push(request.url());
  });
  await page.goto("/", { waitUntil: "networkidle" });
  const result = await page.evaluate(async (moduleUrl) => {
    const { sanitizeExportHtml } = await import(/* @vite-ignore */ moduleUrl);
    return sanitizeExportHtml(
      '<html><head><link rel="stylesheet" href="https://export-probe.invalid/style"></head><body><img src="https://export-probe.invalid/image"><iframe src="https://export-probe.invalid/frame"></iframe><table><tr><td>보존할 기록</td></tr></table><script>window.exportProbeExecuted=true</script></body></html>',
    );
  }, new URL("/src/lib/export-safety.ts", baseURL).href);
  await page.waitForTimeout(250);
  expect(attempted).toEqual([]);
  expect(result).toContain("보존할 기록");
  expect(result).toContain("Content-Security-Policy");
  expect(result).not.toMatch(/export-probe|<script|<iframe|<img|<link/i);
});
