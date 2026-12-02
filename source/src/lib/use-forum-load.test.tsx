import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useForumLoad } from "./use-forum-load";
import { forumNotices } from "./forum-feedback";
import { safeStatementReadError, statementError } from "./settlement-statements";

afterEach(cleanup);
describe("protected reads retain their own safe domain notices", () => {
  it("keeps the existing forum default and never reveals raw database errors", async () => {
    const load = vi.fn().mockRejectedValue(new Error("private.table SQLSTATE credentials"));
    const { result } = renderHook(() => useForumLoad("forum", true, load, false));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.error).toBe(forumNotices.unavailable);
    expect(result.current.data).toBeNull();
  });
  it("removes prior statement data on failure and preserves only the exact authorized notice", async () => {
    const load = vi
      .fn()
      .mockResolvedValueOnce({ privateName: "synthetic report" })
      .mockRejectedValueOnce(new Error(statementError("STATEMENT_FORBIDDEN")))
      .mockRejectedValueOnce(new Error("private SQL connection"));
    const { result } = renderHook(() =>
      useForumLoad("statement", true, load, false, safeStatementReadError),
    );
    await waitFor(() => expect(result.current.data).toEqual({ privateName: "synthetic report" }));
    act(() => result.current.reload());
    await waitFor(() => expect(result.current.error).toBe("명세를 확인할 권한이 없습니다."));
    expect(result.current.data).toBeNull();
    act(() => result.current.reload());
    await waitFor(() =>
      expect(result.current.error).toBe("명세를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요."),
    );
    expect(result.current.data).toBeNull();
  });
});
