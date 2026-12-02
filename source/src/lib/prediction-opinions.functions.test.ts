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
  opinionGetFn,
  opinionPublicGetFn,
  opinionSaveFn,
  opinionAdminListFn,
  opinionAuditFn,
  opinionModerateFn,
} from "./prediction-opinions.functions";
const id = "10000000-0000-4000-8000-000000000001";
const call = (fn: unknown, data: unknown) =>
  Promise.resolve().then(() => (fn as (options: unknown) => unknown)({ data }));
const input = {
  postId: id,
  choice: "matched",
  cancel: false,
  optionsVersion: "trial-20261030-v1",
  revision: 0,
  requestId: id,
};
beforeEach(() => {
  mocks.rpc.mockReset().mockResolvedValue({ data: { ok: true }, error: null });
  mocks.publicRpc.mockReset().mockResolvedValue({ data: { own: null }, error: null });
});
describe("opinion server functions keep caller authorization and minimal public reads", () => {
  it("binds signed operations to the authenticated client and public reads to the public client", async () => {
    await call(opinionSaveFn, input);
    expect(mocks.rpc).toHaveBeenCalledWith("intent_opinion_save", {
      _post_id: id,
      _choice: "matched",
      _cancel: false,
      _options_version: input.optionsVersion,
      _expected_revision: 0,
      _request_id: id,
    });
    await call(opinionGetFn, { postId: id });
    await call(opinionAdminListFn, { page: 1 });
    await call(opinionAuditFn, { id });
    await call(opinionModerateFn, {
      id,
      hidden: true,
      reason: "검토 처리 사유입니다",
      revision: 1,
      requestId: id,
    });
    expect(mocks.middleware).toHaveLength(5);
    expect(mocks.publicRpc).not.toHaveBeenCalled();
    await call(opinionPublicGetFn, { postId: id });
    expect(mocks.publicRpc).toHaveBeenCalledWith("intent_opinion_get", { _post_id: id });
  });
  it("rejects actor/identifier/version/deadline/choice spoofing before any RPC", async () => {
    for (const extra of [
      { actorId: id },
      { id },
      { optionsVersion: "unknown" },
      { closesAt: "2099-01-01" },
      { choice: "certified" },
      { cancel: true, choice: "matched" },
      { revision: -1 },
    ])
      await expect(call(opinionSaveFn, { ...input, ...extra })).rejects.toThrow();
    await expect(
      call(opinionModerateFn, {
        id,
        hidden: true,
        reason: "검토 처리 사유입니다",
        revision: 1,
        requestId: id,
        choice: "matched",
      }),
    ).rejects.toThrow();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it("supports cancellation without a substituted choice and translates conflicts/closed states safely", async () => {
    await call(opinionSaveFn, { ...input, choice: null, cancel: true, revision: 1 });
    expect(mocks.rpc.mock.calls[0][1]).toMatchObject({
      _choice: null,
      _cancel: true,
      _expected_revision: 1,
    });
    mocks.rpc.mockResolvedValue({
      data: null,
      error: { message: "OPINION_CLOSED private table detail" },
    });
    await expect(call(opinionSaveFn, input)).rejects.toThrow("의견 기간이 끝났어요.");
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "OPINION_CONFLICT" } });
    await expect(call(opinionSaveFn, input)).rejects.toThrow(
      "다른 변경이 있어요. 최신 의견을 확인해 주세요.",
    );
  });
});
