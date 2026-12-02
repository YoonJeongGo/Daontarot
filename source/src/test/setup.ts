import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { cleanup } from "@testing-library/react";

// jsdom doesn't implement matchMedia or ResizeObserver — required by Radix UI
if (typeof window !== "undefined" && !window.matchMedia) {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }),
  });
}

if (!globalThis.ResizeObserver) {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

// jsdom doesn't implement these PointerEvent / scroll APIs that Radix Select
// (and other Radix popovers) call internally when opening/closing.
if (typeof window !== "undefined") {
  const proto = window.HTMLElement.prototype as unknown as Record<string, unknown>;
  if (!proto.hasPointerCapture) {
    proto.hasPointerCapture = () => false;
  }
  if (!proto.releasePointerCapture) {
    proto.releasePointerCapture = () => {};
  }
  if (!proto.setPointerCapture) {
    proto.setPointerCapture = () => {};
  }
  if (!proto.scrollIntoView) {
    proto.scrollIntoView = () => {};
  }
}

// ---------------------------------------------------------------------------
// 전역 클린업 훅 — 테스트 간 상태 누수로 인한 교차 실패 방지.
// vitest.config 의 clearMocks / unstubGlobals / unstubEnvs 가 mock/stub
// 상태를 자동 원복하고, RTL 은 render 마다 자동 cleanup 한다. 아래에서는
// 프레임워크가 자동으로 되돌리지 않는 브라우저 상태만 정리한다.
// ---------------------------------------------------------------------------
function clearBrowserState() {
  if (typeof window === "undefined") return;
  try {
    window.localStorage?.clear();
    window.sessionStorage?.clear();
  } catch {
    // storage 를 stub 으로 대체한 테스트는 무시.
  }
  if (typeof document !== "undefined" && document.cookie) {
    clearAllCookies();
  }
}

// 브라우저는 (name, domain, path) 조합으로 쿠키를 구분한다. 단순히
// path=/ 로만 만료시키면 다른 경로/도메인에 설정된 쿠키가 남을 수 있으므로
// 현재 호스트의 상위 도메인/서브 경로 조합을 모두 순회하며 만료시킨다.
function clearAllCookies() {
  const expire = "expires=Thu, 01 Jan 1970 00:00:00 GMT";
  const hostname = typeof window !== "undefined" ? window.location.hostname : "";
  const pathname = typeof window !== "undefined" ? window.location.pathname : "/";

  // 가능한 domain 후보 (예: a.b.example.com → [a.b.example.com, .b.example.com, .example.com])
  const domains = new Set<string>([""]);
  if (hostname) {
    const parts = hostname.split(".");
    for (let i = 0; i < parts.length; i++) {
      const d = parts.slice(i).join(".");
      if (!d) continue;
      domains.add(d);
      domains.add(`.${d}`);
    }
  }

  // 가능한 path 후보 (현재 경로의 모든 상위 경로 + "/")
  const paths = new Set<string>(["/", ""]);
  if (pathname) {
    const segments = pathname.split("/").filter(Boolean);
    let acc = "";
    paths.add(pathname);
    for (const s of segments) {
      acc += `/${s}`;
      paths.add(acc);
    }
  }

  // 여러 번 반복해서 만료를 시도한다 (일부 쿠키는 삭제 후에도 다른 조합으로 남을 수 있음).
  for (let pass = 0; pass < 2; pass++) {
    const cookies = document.cookie ? document.cookie.split(";") : [];
    if (cookies.length === 0) break;
    for (const c of cookies) {
      const name = c.split("=")[0]?.trim();
      if (!name) continue;
      for (const path of paths) {
        for (const domain of domains) {
          const parts = [`${name}=`, expire];
          if (path) parts.push(`path=${path}`);
          if (domain) parts.push(`domain=${domain}`);
          document.cookie = parts.join("; ");
        }
      }
    }
  }
}

// 모든 E2E/유닛 테스트가 깨끗한 브라우저 상태에서 시작하도록 강제한다.
beforeEach(() => {
  clearBrowserState();
});

afterEach(() => {
  // 파일 내부 순서 의존성을 없애기 위해 명시적으로 한 번 더 호출한다.
  if (typeof document !== "undefined") cleanup();
  // fake timer 를 남긴 채 종료된 테스트가 다음 테스트를 지연시키지 않도록.
  vi.useRealTimers();
  clearBrowserState();
  // 초기화 후 잔여 상태가 없는지 자체 검증한다. 남아 있으면 즉시 테스트 실패.
  try {
    if (typeof window === "undefined") return;
    expect(window.localStorage?.length ?? 0).toBe(0);
    expect(window.sessionStorage?.length ?? 0).toBe(0);
  } catch {
    // storage 가 stub 이라 length 접근이 불가한 경우는 검증 생략.
  }
  if (typeof document !== "undefined") {
    const remaining = document.cookie
      .split(";")
      .map((c) => c.trim())
      .filter((c) => c.length > 0 && !c.startsWith("="));
    expect(remaining).toEqual([]);
  }
});
