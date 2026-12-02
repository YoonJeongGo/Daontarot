import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import tsconfigPaths from "vite-tsconfig-paths";

export default defineConfig({
  plugins: [react(), tsconfigPaths()],
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./src/test/setup.ts"],
    include: ["src/**/*.test.{ts,tsx}"],
    // ---- 격리(Isolation) 및 클린업 설정 ----
    // 각 테스트 파일을 별도 워커에서 실행해 파일 간 모듈/전역 상태가
    // 서로 새어 들어가지 않도록 한다.
    isolate: true,
    // 파일 단위 병렬 실행이 활성화된 상태에서 첫 render 가 Vite 변환/
    // 라우터 초기화로 5s 를 넘길 수 있으므로 테스트 자체와 hook 의
    // 여유 시간을 늘려 우연한 타임아웃으로 인한 플레이키성을 없앤다.
    testTimeout: 15_000,
    hookTimeout: 15_000,
    // clearMocks: spy.mock.calls / results 만 자동 초기화 (구현은 유지).
    clearMocks: true,
    // vi.stubGlobal / vi.stubEnv 를 매 테스트 후 자동 원복.
    unstubGlobals: true,
    unstubEnvs: true,
  },
});
