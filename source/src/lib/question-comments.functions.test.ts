import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ rpc: vi.fn(), publicRpc: vi.fn(), middleware: [] as unknown[] }));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validate: (value: unknown) => unknown;
    const builder = {
      middleware: (items: unknown[]) => {
        mocks.middleware.push(...items);
        return builder;
      },
      inputValidator: (fn: typeof validate) => {
        validate = fn;
        return builder;
      },
      handler: (fn: (options: unknown) => unknown) => (options: { data: unknown }) =>
        fn({ data: validate(options.data), context: { supabase: { rpc: mocks.rpc } } }),
    };
    return builder;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({
  requireSupabaseAuth: { caller: true },
}));
vi.mock("@/server/public-supabase", () => ({ publicSupabase: () => ({ rpc: mocks.publicRpc }) }));
import {
  getQuestionCommentsFn,
  getSignedQuestionCommentsFn,
  saveQuestionCommentFn,
  reactQuestionCommentFn,
} from "./question-comments.functions";
const id = "12345678-1234-4000-8000-123456789abc";
const call = (fn: unknown, data: unknown) =>
  Promise.resolve().then(() => (fn as (options: unknown) => unknown)({ data }));
beforeEach(() => {
  mocks.rpc.mockReset().mockResolvedValue({ data: { ok: true }, error: null });
  mocks.publicRpc.mockReset().mockResolvedValue({ data: { items: [] }, error: null });
});
describe("question discussion server boundary", () => {
  it("uses caller context for signed reads/writes and rejects actor spoofing", async () => {
    const data = {
      questionId: id,
      commentId: null,
      parentId: null,
      body: "일반 댓글",
      revision: 0,
      delete: false,
      requestId: id,
    };
    await call(saveQuestionCommentFn, data);
    expect(mocks.rpc).toHaveBeenCalledWith("qna_save_comment", {
      _question_id: id,
      _comment_id: null,
      _parent_id: null,
      _body: "일반 댓글",
      _revision: 0,
      _delete: false,
      _request_id: id,
    });
    expect(mocks.middleware).toHaveLength(3);
    mocks.rpc.mockClear();
    await expect(call(saveQuestionCommentFn, { ...data, authorId: id })).rejects.toThrow();
    await expect(
      call(saveQuestionCommentFn, { ...data, body: "x".repeat(2001) }),
    ).rejects.toThrow();
    expect(mocks.rpc).not.toHaveBeenCalled();
    await call(getSignedQuestionCommentsFn, { questionId: id, page: 2 });
    expect(mocks.rpc).toHaveBeenCalledWith("qna_comments", { _question_id: id, _page: 2 });
    expect(mocks.publicRpc).not.toHaveBeenCalled();
  });
  it("binds reactions to the caller and validates desired state and request identity", async () => {
    await call(reactQuestionCommentFn, {
      questionId: id,
      commentId: id,
      liked: true,
      requestId: id,
    });
    expect(mocks.rpc).toHaveBeenCalledWith("qna_react_comment", {
      _question_id: id,
      _comment_id: id,
      _liked: true,
      _request_id: id,
    });
    mocks.rpc.mockClear();
    await expect(
      call(reactQuestionCommentFn, {
        questionId: id,
        commentId: id,
        liked: true,
        requestId: id,
        actorId: id,
      }),
    ).rejects.toThrow();
    await expect(
      call(reactQuestionCommentFn, { questionId: id, commentId: id, liked: "yes", requestId: id }),
    ).rejects.toThrow();
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.publicRpc).not.toHaveBeenCalled();
  });
  it("retains public reads but exposes a safe denied-parent error", async () => {
    await call(getQuestionCommentsFn, { questionId: id, page: 1 });
    expect(mocks.publicRpc).toHaveBeenCalledWith("qna_comments", { _question_id: id, _page: 1 });
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "QNA_NOT_FOUND" } });
    await expect(call(getSignedQuestionCommentsFn, { questionId: id, page: 1 })).rejects.toThrow(
      "질문이 없거나 열람 권한이 없습니다.",
    );
  });
});
