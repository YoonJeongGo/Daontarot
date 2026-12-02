import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ rpc: vi.fn(), middleware: vi.fn() }));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validate: (value: unknown) => unknown = (value) => value;
    const builder = {
      middleware: mocks.middleware.mockImplementation(() => builder),
      inputValidator: (fn: typeof validate) => {
        validate = fn;
        return builder;
      },
      handler: (fn: (value: unknown) => unknown) => (options: { data: unknown }) =>
        fn({
          data: validate(options.data),
          context: { supabase: { rpc: mocks.rpc }, userId: "55555555-5555-4555-8555-555555555555" },
        }),
    };
    return builder;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({
  requireSupabaseAuth: { callerRequired: true },
}));
import { intentCommentFn, intentGetFn, intentReactFn } from "./intents.functions";
import type { IntentDetail } from "./intents";
import {
  classifyIntentCommentFailure,
  intentCommentNotices as notices,
  intentCommentRpcNotice,
  safeIntentCommentError,
} from "./intent-comment-feedback";

const postId = "11111111-1111-4111-8111-111111111111";
const commentId = "22222222-2222-4222-8222-222222222222";
const otherId = "33333333-3333-4333-8333-333333333333";
const requestId = "44444444-4444-4444-8444-444444444444";
const input = {
  postId,
  id: null,
  parentId: null,
  body: "합성 댓글",
  delete: false,
  revision: 0,
  requestId,
};
type ServerFn = (options: { data: unknown }) => Promise<unknown>;
const save = async (data: unknown = input) => (intentCommentFn as unknown as ServerFn)({ data });
const get = async (data: unknown = { id: postId, page: 1 }) =>
  (intentGetFn as unknown as ServerFn)({ data });
const detail = (): IntentDetail => ({
  post: {
    id: postId,
    kind: "wish",
    title: "합성 소원",
    body: "공개 본문",
    topic: "life",
    visibility: "public",
    targetDate: null,
    revision: 2,
    hidden: false,
    createdAt: "2026-11-03T00:00:00Z",
    publishedAt: "2026-11-03T00:00:00Z",
    firstPublishedAt: "2026-11-03T00:00:00Z",
    canEdit: true,
    contentLocked: true,
    counselorId: null,
    alias: "글쓴이",
    commentCount: 1,
    reactionCount: 0,
    liked: false,
  },
  comments: [
    {
      id: commentId,
      parentId: null,
      body: "댓글",
      revision: 1,
      createdAt: "2026-11-03T00:00:00Z",
      canEdit: true,
      alias: "글쓴이",
      reactionCount: 0,
      liked: false,
    },
  ],
  total: 1,
  page: 1,
  size: 20,
  canInteract: true,
  versions: [],
});
beforeEach(() => {
  mocks.rpc.mockReset();
});

describe("comment request and authenticated detail boundary", () => {
  it("rejects another account's reaction before the RPC and accepts the matching caller", async () => {
    const react = async (expectedActorId: string) =>
      (intentReactFn as unknown as ServerFn)({
        data: {
          postId,
          targetId: postId,
          targetKind: "post",
          liked: true,
          requestId,
          expectedActorId,
        },
      });
    await expect(react(otherId)).rejects.toThrow("계정이 변경");
    expect(mocks.rpc).not.toHaveBeenCalled();
    mocks.rpc.mockResolvedValue({ data: { liked: true }, error: null });
    await expect(react("55555555-5555-4555-8555-555555555555")).resolves.toEqual({ liked: true });
    expect(mocks.rpc).toHaveBeenCalledWith("intent_react", {
      _post_id: postId,
      _target_kind: "post",
      _target_id: postId,
      _liked: true,
      _request_id: requestId,
    });
  });
  it("sends one caller-scoped normalized request without inventing retry or actor arguments", async () => {
    mocks.rpc.mockResolvedValue({ data: { id: commentId, revision: 1 }, error: null });
    expect(await save({ ...input, body: "  합성 댓글  " })).toEqual({ id: commentId, revision: 1 });
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("intent_comment", {
      _post_id: postId,
      _id: null,
      _parent_id: null,
      _body: "합성 댓글",
      _delete: false,
      _expected_revision: 0,
      _request_id: requestId,
    });
  });
  it("accepts identical create/update/delete receipts for an explicit unchanged replay", async () => {
    for (const value of [
      input,
      { ...input, id: commentId, revision: 3 },
      { ...input, id: commentId, revision: 4, body: "", delete: true },
    ]) {
      const result = { id: commentId, revision: value.revision + 1 };
      mocks.rpc.mockResolvedValue({ data: result, error: null });
      expect(await save(value)).toEqual(result);
      expect(await save(value)).toEqual(result);
      expect(mocks.rpc.mock.calls.at(-1)).toEqual(mocks.rpc.mock.calls.at(-2));
    }
    expect(mocks.rpc).toHaveBeenCalledTimes(6);
  });
  it.each([
    ["INTENT_INVALID", "invalid"],
    ["SUPPORT_INVALID", "invalid"],
    ["SUPPORT_AUTH_REQUIRED", "authentication"],
    ["INTENT_FORBIDDEN", "forbidden"],
    ["INTENT_NOT_FOUND", "unavailable"],
    ["INTENT_CONFLICT", "conflict"],
    ["SUPPORT_REQUEST_CONFLICT", "request-conflict"],
    ["INTENT_RATE_LIMIT", "rate-limit"],
  ] as const)("maps exactly confirmed %s without copying diagnostics", async (message, kind) => {
    mocks.rpc.mockResolvedValue({
      data: null,
      error: { code: "P0001", message, details: "private details" },
    });
    await expect(save()).rejects.toThrow(notices[kind]);
    expect(classifyIntentCommentFailure(new Error(notices[kind]))).toBe(kind);
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });
  it.each([
    { code: "42501", message: "INTENT_FORBIDDEN" },
    { code: "P0001", message: "prefix INTENT_CONFLICT private" },
    { code: "P0001", message: "INTENT_UNRECOGNIZED" },
    { message: "INTENT_NOT_FOUND" },
  ])("keeps unsupported diagnostics unresolved", async (error) => {
    mocks.rpc.mockResolvedValue({ data: null, error });
    await expect(save()).rejects.toThrow(notices.unknown);
    expect(intentCommentRpcNotice(error)).toBe(notices.unknown);
  });
  it("keeps a rejected transport unresolved even if its text resembles a fixed refusal", async () => {
    mocks.rpc.mockRejectedValue(new Error(notices.forbidden));
    await expect(save()).rejects.toThrow(notices.unknown);
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    expect(safeIntentCommentError(new Error("secret raw message"))).toBe(notices.unknown);
  });
  it.each([
    null,
    undefined,
    {},
    { id: "wrong", revision: 1 },
    { id: commentId, revision: "1" },
    { id: commentId, revision: 0 },
    { id: commentId, revision: 2 },
  ])("does not treat malformed or unexpected create receipt as known failure", async (data) => {
    mocks.rpc.mockResolvedValue({ data, error: null });
    await expect(save()).rejects.toThrow(notices.unknown);
  });
  it.each([
    { id: otherId, revision: 4 },
    { id: commentId, revision: 3 },
    { id: commentId, revision: 5 },
  ])("rejects wrong target or revision after update", async (data) => {
    mocks.rpc.mockResolvedValue({ data, error: null });
    await expect(save({ ...input, id: commentId, revision: 3 })).rejects.toThrow(notices.unknown);
  });
  it.each([
    { ...input, body: " " },
    { ...input, delete: true },
    { ...input, revision: 1 },
    { ...input, id: commentId, revision: 0 },
    { ...input, requestId: "invalid" },
  ])("rejects invalid input before an RPC", async (data) => {
    await expect(save(data)).rejects.toThrow(notices.invalid);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it("returns validated current detail without requesting another page or mutation", async () => {
    mocks.rpc.mockResolvedValue({ data: detail(), error: null });
    expect(await get()).toEqual(detail());
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("intent_get", { _id: postId, _page: 1 });
  });
  it("does not reject an existing PostgreSQL-valid Unicode body by UTF-16 length", async () => {
    const value = detail();
    value.comments[0].body = "🌟".repeat(2000);
    mocks.rpc.mockResolvedValue({ data: value, error: null });
    expect(await get()).toEqual(value);
  });
  it("recognizes an actual unauthorized Response without reading its body", () => {
    const response = new Response("private diagnostics", { status: 401 });
    expect(classifyIntentCommentFailure(response)).toBe("authentication");
    expect(safeIntentCommentError(response)).toBe(notices.authentication);
    expect(response.bodyUsed).toBe(false);
    const serverFailure = new Response("private diagnostics", { status: 500 });
    expect(classifyIntentCommentFailure(serverFailure)).toBe("unknown");
    expect(serverFailure.bodyUsed).toBe(false);
    expect(classifyIntentCommentFailure({ status: 401 })).toBe("unknown");
  });
  it("preserves private owner read without interpreting no interaction as a permission error", async () => {
    const value = detail();
    value.post.visibility = "private";
    value.post.publishedAt = null;
    value.post.commentCount = 0;
    value.comments = [];
    value.total = 0;
    value.canInteract = false;
    mocks.rpc.mockResolvedValue({ data: value, error: null });
    expect(await get()).toEqual(value);
  });
  it.each([
    () => ({ ...detail(), post: { ...detail().post, id: otherId } }),
    () => ({ ...detail(), page: 2 }),
    () => ({ ...detail(), canInteract: "true" }),
    () => ({ ...detail(), comments: [{ ...detail().comments[0], canEdit: "true" }] }),
    () => ({ ...detail(), comments: [{ ...detail().comments[0], parentId: "wrong" }] }),
    () => ({ ...detail(), comments: [{ ...detail().comments[0], revision: 0 }] }),
    () => ({
      ...detail(),
      post: { ...detail().post, commentCount: 2 },
      total: 2,
      comments: [detail().comments[0], detail().comments[0]],
    }),
    () => ({ ...detail(), total: 0 }),
  ])(
    "keeps stale identity or malformed read unresolved instead of purging as denial",
    async (reply) => {
      mocks.rpc.mockResolvedValue({ data: reply(), error: null });
      await expect(get()).rejects.toThrow(notices.unknown);
    },
  );
  it("distinguishes confirmed detail denial from an interrupted read", async () => {
    mocks.rpc.mockResolvedValueOnce({
      data: null,
      error: { code: "P0001", message: "INTENT_NOT_FOUND" },
    });
    await expect(get()).rejects.toThrow(notices.unavailable);
    mocks.rpc.mockRejectedValueOnce(new Error("network"));
    await expect(get()).rejects.toThrow(notices.unknown);
  });
});
