import { describe, expect, it, vi } from "vitest";

/**
 * 테스트 간 격리/클린업 회귀 방지 테스트.
 *
 * 아래 첫 번째 테스트가 의도적으로 localStorage / sessionStorage /
 * document.cookie / fake timers / vi.stubGlobal 을 "더럽힌 상태"로
 * 종료해도, setup.ts 의 전역 afterEach 훅과 vitest.config 의 자동
 * 옵션이 이를 원복하여 두 번째 테스트가 깨끗한 상태에서 실행되는지
 * 검증한다.
 *
 * describe 안의 테스트는 등록 순서대로 실행되므로 두 테스트가 이 파일 내
 * "이전 → 이후" 관계를 형성한다. 이 순서가 깨지면 회귀로 간주한다.
 */

describe("E2E test isolation", () => {
  it("intentionally leaves global state dirty", () => {
    window.localStorage.setItem("leak-key", "leak-value");
    window.sessionStorage.setItem("leak-key", "leak-value");
    document.cookie = "leak=1; path=/";
    vi.useFakeTimers();
    vi.stubGlobal("__leakedGlobal__", { leaked: true });
    expect(window.localStorage.getItem("leak-key")).toBe("leak-value");
    expect((globalThis as unknown as Record<string, unknown>).__leakedGlobal__).toEqual({
      leaked: true,
    });
  });

  it("sees a clean environment thanks to global afterEach cleanup", async () => {
    expect(window.localStorage.getItem("leak-key")).toBeNull();
    expect(window.sessionStorage.getItem("leak-key")).toBeNull();
    expect(document.cookie).not.toContain("leak=1");
    expect((globalThis as unknown as Record<string, unknown>).__leakedGlobal__).toBeUndefined();

    // fake timers 가 원복되어 실제 시간이 흐른다.
    const before = Date.now();
    await new Promise((r) => setTimeout(r, 5));
    expect(Date.now()).toBeGreaterThanOrEqual(before);
  });

  it("beforeEach 훅이 매 테스트 시작 시 스토리지/쿠키를 비운다", () => {
    // 위 훅은 이 테스트가 시작되기 직전에 실행되므로, 여기서는 이미
    // 깨끗한 상태여야 한다. 수동으로 어떤 값도 세팅하지 않는다.
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
    const cookies = document.cookie
      .split(";")
      .map((c) => c.trim())
      .filter((c) => c.length > 0);
    expect(cookies).toEqual([]);
  });
});

/**
 * 도메인/경로별 쿠키까지 완전히 초기화되는지 검증한다.
 *
 * setup.ts 의 clearAllCookies 는 현재 호스트의 상위 도메인과 경로
 * 조합을 순회하며 쿠키를 만료시킨다. 아래 첫 테스트에서 다양한
 * (domain, path) 조합으로 쿠키를 남긴 뒤, 두 번째 테스트가 시작될 때
 * 잔여 쿠키가 하나도 없어야 한다. afterEach 자체 검증이 실패하면
 * 첫 번째 테스트가 즉시 fail 처리되므로 회귀도 함께 방지된다.
 */
describe("도메인/경로별 쿠키 클린업", () => {
  it("다양한 경로/도메인 쿠키를 남긴 채 종료해도 afterEach 가 정리한다", () => {
    const hostname = window.location.hostname; // jsdom 기본: "localhost"
    document.cookie = "root=1; path=/";
    document.cookie = "sub=1; path=/admin";
    document.cookie = "deep=1; path=/admin/booking";
    document.cookie = `dom=1; path=/; domain=${hostname}`;
    // 하나라도 실제로 세팅됐는지 sanity check (jsdom 은 hostname 이 맞으면 도메인 쿠키를 허용).
    expect(document.cookie).toContain("root=1");
  });

  it("다음 테스트 시작 시 쿠키가 모두 비어 있다", () => {
    const remaining = document.cookie
      .split(";")
      .map((c) => c.trim())
      .filter((c) => c.length > 0);
    expect(remaining).toEqual([]);
  });

  it("종료 후 잔여 쿠키가 없는지 afterEach 검증이 통과한다", () => {
    // 이 테스트 안에서 쿠키를 남긴다. setup.ts 의 afterEach 는 정리 후
    // document.cookie 잔여를 expect 로 확인하므로, 이 훅이 통과한다는 것
    // 자체가 도메인/경로 조합 정리가 성공했음을 의미한다.
    document.cookie = "trailing=1; path=/";
    document.cookie = "trailing-deep=1; path=/foo/bar";
    expect(document.cookie).toContain("trailing=1");
  });
});
