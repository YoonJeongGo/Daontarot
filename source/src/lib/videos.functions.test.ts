import { beforeEach, describe, expect, it, vi } from "vitest";
import { safeVideoPath, VIDEO_ASSET_KEY, VIDEO_MEDIA_PATH, videoProgressSchema } from "./videos";
const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  publicRpc: vi.fn(),
  middlewares: [] as unknown[],
}));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validate: ((x: unknown) => unknown) | undefined;
    const builder = {
      middleware: (x: unknown[]) => {
        mocks.middlewares.push(...x);
        return builder;
      },
      inputValidator: (fn: (x: unknown) => unknown) => {
        validate = fn;
        return builder;
      },
      handler:
        (fn: (x: unknown) => unknown) =>
        (o: { data?: unknown } = {}) =>
          fn({
            data: validate ? validate(o.data) : o.data,
            context: {
              supabase: { rpc: mocks.rpc },
              userId: "12345678-1234-4000-8000-123456789abc",
            },
          }),
    };
    return builder;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({
  requireSupabaseAuth: { authenticated: true },
}));
vi.mock("@/server/public-supabase", () => ({ publicSupabase: () => ({ rpc: mocks.publicRpc }) }));
import * as api from "./videos.functions";
const id = "12345678-1234-4000-8000-123456789abc",
  call = (fn: unknown, data?: unknown) =>
    Promise.resolve().then(() => (fn as (x: unknown) => unknown)({ data }));
beforeEach(() => {
  mocks.rpc.mockReset().mockResolvedValue({ data: { ok: true }, error: null });
  mocks.publicRpc.mockReset().mockResolvedValue({ data: { items: [] }, error: null });
});
describe("video server caller boundary", () => {
  it("uses the public client only for published catalog/detail and caller auth for private APIs", async () => {
    await call(api.videoListFn);
    await call(api.videoGetFn, { id });
    expect(mocks.publicRpc).toHaveBeenCalledTimes(2);
    await call(api.videoAdminListFn);
    await call(api.videoHistoryFn);
    await call(api.videoProgressGetFn, { id });
    expect(mocks.rpc).toHaveBeenCalledTimes(3);
    expect(mocks.middlewares.length).toBe(11);
  });
  it("refuses caller identity, media path, duration and role spoofing before RPC", async () => {
    const draft = {
      id: null,
      title: "영상",
      introduction: "소개",
      assetKey: VIDEO_ASSET_KEY,
      rightsConfirmed: true,
      revision: 0,
      reason: "시험 등록 사유",
      requestId: id,
    };
    await call(api.videoSaveFn, draft);
    expect(mocks.rpc).toHaveBeenCalledWith(
      "video_save",
      expect.objectContaining({ _asset_key: VIDEO_ASSET_KEY }),
    );
    for (const extra of [
      { ownerId: id },
      { isAdmin: true },
      { mediaPath: "https://evil.invalid/a" },
      { durationMs: 999 },
      { assetKey: "other" },
    ])
      await expect(call(api.videoSaveFn, { ...draft, ...extra })).rejects.toThrow();
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });
  it("bounds integer positions and optimistic revisions and forwards explicit publication intent", async () => {
    const data = { videoId: id, positionMs: 1000, contentRevision: 1, revision: 0, requestId: id };
    for (const n of [-1, 1.2, NaN, Infinity, 999999])
      expect(videoProgressSchema.safeParse({ ...data, positionMs: n }).success).toBe(false);
    await call(api.videoProgressSaveFn, data);
    expect(mocks.rpc).toHaveBeenCalledWith(
      "video_progress_save",
      expect.objectContaining({ _position_ms: 1000, _expected_revision: 0 }),
    );
    await call(api.videoPublishFn, {
      id,
      publish: false,
      revision: 1,
      publicationRevision: 2,
      reason: "시험 게시 중단",
      requestId: id,
    });
    expect(mocks.rpc).toHaveBeenCalledWith(
      "video_publish",
      expect.objectContaining({ _publish: false, _expected_publication_revision: 2 }),
    );
  });
  it("accepts only the server-owned same-origin media path and returns safe localized errors", async () => {
    expect(safeVideoPath(VIDEO_MEDIA_PATH)).toBe(VIDEO_MEDIA_PATH);
    for (const value of [
      "//evil.invalid/a",
      "javascript:alert(1)",
      "/test-media/../x",
      `${VIDEO_MEDIA_PATH}?token=secret`,
      null,
    ])
      expect(safeVideoPath(value)).toBe(null);
    mocks.rpc.mockResolvedValue({
      data: null,
      error: { message: "VIDEO_CONFLICT private details" },
    });
    await expect(call(api.videoProgressGetFn, { id })).rejects.toThrow("기록이 변경됐어요");
  });
});
