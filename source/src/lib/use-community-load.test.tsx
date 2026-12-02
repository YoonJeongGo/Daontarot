import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useCommunityLoad } from "./use-community-load";
import { safeCounselorAlertReadError } from "./counselor-subscriptions";

describe("community load error boundaries", () => {
  it.each([
    ["다시 로그인해 주세요.", "다시 로그인해 주세요."],
    ["지금 볼 수 없는 알림이에요.", "정보를 불러오지 못했습니다. 잠시 후 다시 시도해주세요."],
    ["비공개 사용자 오류 secret", "정보를 불러오지 못했습니다. 잠시 후 다시 시도해주세요."],
  ])("preserves the existing default for %s", async (message, expected) => {
    const loader = vi.fn().mockRejectedValue(new Error(message));
    const { result } = renderHook(() => useCommunityLoad("default", true, loader, false));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.error).toBe(expected);
    expect(result.current.data).toBeNull();
  });

  it("uses the explicit sanitizer and removes stale successful data after a denied refresh", async () => {
    const loader = vi.fn().mockResolvedValue({ title: "previously visible" });
    const { result } = renderHook(() =>
      useCommunityLoad("private", true, loader, false, true, safeCounselorAlertReadError),
    );
    await waitFor(() => expect(result.current.data).toEqual({ title: "previously visible" }));
    loader.mockRejectedValue(new Error("지금 볼 수 없는 알림이에요."));
    act(() => result.current.reload());
    await waitFor(() => expect(result.current.error).toBe("지금 볼 수 없는 알림이에요."));
    expect(result.current.data).toBeNull();
  });
});
