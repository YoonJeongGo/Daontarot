import { beforeEach, describe, expect, it, vi } from "vitest";

const provider = vi.hoisted(() => {
  const toast = Object.assign(vi.fn(), {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
    message: vi.fn(),
    loading: vi.fn(),
    dismiss: vi.fn(),
    promise: vi.fn(),
    custom: vi.fn(),
    getHistory: vi.fn(),
    getToasts: vi.fn(),
  });
  return { toast };
});
vi.mock("sonner", () => provider);

import { toast } from "./toast-dedupe";

describe("toast message dedupe preserves provider method contracts", () => {
  beforeEach(() => vi.clearAllMocks());
  it("gives equal messages a stable id and preserves an explicit id", () => {
    toast.success("저장 완료");
    toast.success("저장 완료");
    expect(provider.toast.success.mock.calls[0]?.[1]).toEqual({ id: "dedupe:저장 완료" });
    expect(provider.toast.success.mock.calls[1]?.[1]).toEqual({ id: "dedupe:저장 완료" });
    toast.error("오류", { id: "request-1" });
    expect(provider.toast.error).toHaveBeenCalledWith("오류", { id: "request-1" });
  });
  it("forwards dismiss and inspection calls without synthesizing a message", () => {
    toast.dismiss("progress-1");
    toast.getHistory();
    expect(provider.toast.dismiss).toHaveBeenCalledExactlyOnceWith("progress-1");
    expect(provider.toast.getHistory).toHaveBeenCalledExactlyOnceWith();
  });
  it("preserves promise options without assigning the same id to unrelated promises", () => {
    const operation = Promise.resolve("done");
    const options = { loading: "처리 중", success: "완료" };
    toast.promise(operation, options);
    expect(provider.toast.promise).toHaveBeenCalledExactlyOnceWith(operation, options);
  });
});
