import { beforeEach, describe, expect, it, vi } from "vitest";
import { questionPercent, questionSaveSchema } from "./questions";
const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  publicRpc: vi.fn(),
  middlewares: [] as unknown[],
}));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validate: ((x: unknown) => unknown) | undefined;
    const builder = {
      middleware: (items: unknown[]) => {
        mocks.middlewares.push(...items);
        return builder;
      },
      inputValidator: (fn: (x: unknown) => unknown) => {
        validate = fn;
        return builder;
      },
      handler:
        (handler: (x: unknown) => unknown) =>
        (options: { data?: unknown } = {}) =>
          handler({
            data: validate ? validate(options.data) : options.data,
            context: { supabase: { rpc: mocks.rpc }, userId: "from-claims" },
          }),
    };
    return builder;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({
  requireSupabaseAuth: { authenticated: true },
}));
vi.mock("@/server/public-supabase", () => ({ publicSupabase: () => ({ rpc: mocks.publicRpc }) }));
import {
  saveQuestionFn,
  answerQuestionFn,
  listQuestionsFn,
  listSignedQuestionsFn,
  inspectQuestionFn,
} from "./questions.functions";
const id = "12345678-1234-4000-8000-123456789abc";
const call = (fn: unknown, data: unknown) =>
  Promise.resolve().then(() => (fn as (x: unknown) => unknown)({ data }));
const draft = {
  questionId: null,
  title: "질문",
  body: "내용",
  kind: "text",
  options: [],
  visibility: "public",
  recipientId: null,
  anonymous: true,
  publish: true,
  revision: 0,
  requestId: id,
};
beforeEach(() => {
  mocks.rpc.mockReset().mockResolvedValue({ data: { ok: true }, error: null });
  mocks.publicRpc.mockReset().mockResolvedValue({ data: { items: [] }, error: null });
});
describe("questions server boundary", () => {
  it("uses caller JWT and refuses identity/price spoofing before RPC", async () => {
    expect(mocks.middlewares.length).toBeGreaterThanOrEqual(10);
    await call(saveQuestionFn, draft);
    expect(mocks.rpc).toHaveBeenCalledWith(
      "qna_save",
      expect.objectContaining({ _title: "질문", _publish: true }),
    );
    expect(mocks.publicRpc).not.toHaveBeenCalled();
    for (const extra of [{ actorId: id }, { counselorId: id }, { price: 500 }, { isAdmin: true }])
      await expect(call(saveQuestionFn, { ...draft, ...extra })).rejects.toThrow();
    expect(mocks.rpc).toHaveBeenCalledOnce();
  });
  it("separates anonymous/public reads from authenticated private list reads", async () => {
    await call(listQuestionsFn, {});
    expect(mocks.publicRpc).toHaveBeenCalledWith(
      "qna_list",
      expect.objectContaining({ _scope: "all" }),
    );
    await call(listSignedQuestionsFn, { scope: "mine" });
    expect(mocks.rpc).toHaveBeenCalledWith("qna_list", expect.objectContaining({ _scope: "mine" }));
  });
  it("validates recipient, choices, lengths and text answers", async () => {
    for (const patch of [
      { visibility: "private" },
      { title: " " },
      { body: "x".repeat(5001) },
      { kind: "choice", options: ["a", " A "] },
      { kind: "text", options: ["a"] },
    ])
      expect(questionSaveSchema.safeParse({ ...draft, ...patch }).success).toBe(false);
    await expect(
      call(answerQuestionFn, { questionId: id, choice: null, body: " ", requestId: id }),
    ).rejects.toThrow();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it("requires administrator inspection reason and maps raw SQL errors without disclosure", async () => {
    await expect(call(inspectQuestionFn, { questionId: id, reason: "짧음" })).rejects.toThrow();
    mocks.rpc.mockResolvedValue({
      data: null,
      error: { message: "QNA_CONFLICT private-table owner secret raw" },
    });
    await expect(
      call(answerQuestionFn, { questionId: id, choice: 0, body: "", requestId: id }),
    ).rejects.toThrow("질문이 변경됐어요");
  });
  it("defines zero-participant aggregation without NaN or fabricated counts", () => {
    expect(questionPercent(0, 0)).toBe(0);
    expect(questionPercent(1, 3)).toBe(33);
    expect(questionPercent(2, 2)).toBe(100);
  });
});
