import { defineConfig, devices } from "@playwright/test";

/**
 * 샌드박스/셀프호스트 러너처럼 Playwright 기본 브라우저 경로가 아닌
 * 미리 설치된 브라우저를 쓰는 환경에서는
 * E2E_CHROMIUM_PATH / E2E_FIREFOX_PATH / E2E_WEBKIT_PATH 로 지정한다.
 */
function launchOptionsFor(envKey: string) {
  const path = process.env[envKey];
  return path ? { executablePath: path } : {};
}

/**
 * 시각 회귀 / 접근성 E2E 는
 *  엔진(chromium · firefox · webkit) × 뷰포트 × (일반 / 모션 감소) 조합으로 실행한다.
 * 프로젝트 이름 규칙: "{engine}-{viewport}" 또는 "{engine}-{viewport}-reduced-motion".
 */
const VIEWPORTS = [
  { name: "mobile", viewport: { width: 420, height: 900 } },
  { name: "tablet", viewport: { width: 834, height: 1100 } },
  { name: "desktop", viewport: { width: 1280, height: 900 } },
];

const ENGINES = [
  {
    name: "chromium",
    device: devices["Desktop Chrome"],
    launchOptions: launchOptionsFor("E2E_CHROMIUM_PATH"),
  },
  {
    name: "firefox",
    device: devices["Desktop Firefox"],
    launchOptions: launchOptionsFor("E2E_FIREFOX_PATH"),
  },
  {
    name: "webkit",
    device: devices["Desktop Safari"],
    launchOptions: launchOptionsFor("E2E_WEBKIT_PATH"),
  },
];

const projects = ENGINES.flatMap(({ name: engine, device, launchOptions }) =>
  VIEWPORTS.flatMap(({ name: vp, viewport }) => [
    {
      name: `${engine}-${vp}`,
      use: { ...device, viewport, launchOptions },
    },
    {
      name: `${engine}-${vp}-reduced-motion`,
      use: {
        ...device,
        viewport,
        reducedMotion: "reduce" as const,
        launchOptions,
      },
    },
  ]),
);

/**
 * period-comparison 모션 감소 E2E / 시각 회귀 설정.
 * 이미 실행 중인 dev 서버(8080)를 재사용한다.
 */
export default defineConfig({
  testDir: "./e2e",
  timeout: 60_000,
  expect: {
    // 전환 시간이 달라지면 픽셀 차이가 생길 수 있으므로
    // 애니메이션은 항상 비활성화하고 소폭 오차만 허용한다.
    toHaveScreenshot: { maxDiffPixelRatio: 0.02, animations: "disabled" },
  },
  fullyParallel: false,
  reporter: [["list"]],
  use: {
    baseURL: process.env["E2E_BASE_URL"] ?? "http://localhost:8080",
    screenshot: "only-on-failure",
  },
  projects,
  webServer:
    process.env["LOCAL_E2E_MANAGED_SERVER"] === "1"
      ? undefined
      : {
          command: "bun run dev",
          url: "http://localhost:8080",
          reuseExistingServer: true,
          timeout: 120_000,
        },
});
