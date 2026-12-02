import { beforeEach, describe, expect, it, vi } from "vitest";
import { choiceContent, choiceResult } from "./play-content";
import { VIDEO_DURATION_MS, VIDEO_MEDIA_PATH } from "./videos";
const mocks = vi.hoisted(() => ({ rpc: vi.fn(), publicRpc: vi.fn(), middleware: [] as unknown[] }));
const owner = "12345678-1234-4000-8000-123456789abc",
  videoId = "22345678-1234-4000-8000-123456789abc",
  executionId = "32345678-1234-4000-8000-123456789abc";
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validator: ((x: unknown) => unknown) | undefined;
    const builder = {
      middleware: (value: unknown[]) => {
        mocks.middleware.push(...value);
        return builder;
      },
      inputValidator: (fn: (x: unknown) => unknown) => {
        validator = fn;
        return builder;
      },
      handler:
        (fn: (arg: unknown) => unknown) =>
        (arg: { data?: unknown } = {}) =>
          fn({
            data: validator ? validator(arg.data) : arg.data,
            context: { supabase: { rpc: mocks.rpc }, userId: owner },
          }),
    };
    return builder;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({
  requireSupabaseAuth: { caller: true },
}));
vi.mock("@/server/public-supabase", () => ({ publicSupabase: () => ({ rpc: mocks.publicRpc }) }));
import * as videos from "./videos.functions";
import * as play from "./play.functions";
const invoke = (fn: unknown, data?: unknown) =>
  Promise.resolve().then(() => (fn as (arg: unknown) => unknown)({ data }));
const saved = () => ({
  id: owner,
  contentKey: "forest-story",
  state: { answers: [0, 1, 2] },
  revision: 1,
  createdAt: "2026-11-02T00:00:00Z",
  updatedAt: "2026-11-02T00:00:00Z",
  choice: {
    key: "forest-story",
    version: 1,
    content: choiceContent["forest-story"],
    completed: true,
    result: choiceResult("forest-story", [0, 1, 2]),
  },
  videoOrigin: {
    videoId,
    publicationRevision: 3,
    executionId,
    contentVersion: 1,
    available: true,
    title: "숲 영상",
  },
});
const context = () => ({
  actorId: owner,
  video: {
    id: videoId,
    title: "숲 영상",
    introduction: "영상 소개",
    mediaPath: VIDEO_MEDIA_PATH,
    durationMs: VIDEO_DURATION_MS,
    isTest: true,
    publishedRevision: 5,
    publicationRevision: 3,
    choiceContentKey: "forest-story",
    choiceContentVersion: 1,
    choiceAvailable: true,
  },
  item: {
    key: "forest-story",
    title: "숲 이야기",
    introduction: "소개",
    category: "선택",
    engine: "choice",
    sortOrder: 1,
  },
  content: choiceContent["forest-story"],
  contentVersion: 1,
  available: true,
  unavailableReason: null,
  latestRecord: null as ReturnType<typeof saved> | null,
});
const payload = {
  id: null,
  key: "forest-story",
  state: { answers: [0, 1, 2] },
  revision: 0,
  requestId: owner,
  videoId,
  videoPublicationRevision: 3,
  contentVersion: 1,
  executionId,
};
beforeEach(() => {
  mocks.rpc.mockReset();
  mocks.publicRpc.mockReset();
});
describe("linked video caller API", () => {
  it("loads executable options with caller auth and saves draft association separately from publication", async () => {
    const option = {
      key: "forest-story",
      title: "숲 이야기",
      introduction: "소개",
      contentVersion: 1,
      content: choiceContent["forest-story"],
    };
    mocks.rpc.mockResolvedValue({ data: { items: [option] }, error: null });
    expect(await invoke(videos.videoChoiceOptionsFn)).toEqual({ items: [option] });
    expect(mocks.rpc).toHaveBeenCalledWith("video_choice_options", {});
    mocks.rpc.mockResolvedValue({ data: { revision: 4, published: true }, error: null });
    await invoke(videos.videoChoiceLinkSaveFn, {
      videoId,
      choiceContentKey: null,
      revision: 3,
      reason: "연결 해제 초안",
      requestId: owner,
    });
    expect(mocks.rpc).toHaveBeenLastCalledWith("video_choice_link_save", {
      _video_id: videoId,
      _choice_key: null,
      _expected_revision: 3,
      _reason: "연결 해제 초안",
      _request_id: owner,
    });
    expect(mocks.publicRpc).not.toHaveBeenCalled();
    expect(mocks.rpc.mock.calls.some(([name]) => name === "video_publish")).toBe(false);
  });
  it("gets current published context, defaults to no record, and rejects cross-actor or wrong-key responses", async () => {
    mocks.rpc.mockResolvedValue({ data: context(), error: null });
    expect(await invoke(videos.videoChoiceContextFn, { videoId, key: "forest-story" })).toEqual(
      context(),
    );
    expect(mocks.rpc).toHaveBeenLastCalledWith("video_choice_context", {
      _video_id: videoId,
      _key: "forest-story",
      _record_id: null,
    });
    mocks.rpc.mockResolvedValue({ data: { ...context(), actorId: videoId }, error: null });
    await expect(
      invoke(videos.videoChoiceContextFn, { videoId, key: "forest-story" }),
    ).rejects.toThrow("연결 정보");
    mocks.rpc.mockResolvedValue({ data: context(), error: null });
    await expect(
      invoke(videos.videoChoiceContextFn, { videoId, key: "night-story" }),
    ).rejects.toThrow("연결 정보");
  });
  it("keeps an owned frozen unavailable record readable without enabling another video", async () => {
    const record = {
      ...saved(),
      videoOrigin: { ...saved().videoOrigin, available: false, title: null },
    };
    const unavailable = {
      ...context(),
      video: null,
      item: null,
      available: false,
      unavailableReason: "VIDEO_UNAVAILABLE",
      latestRecord: record,
    };
    mocks.rpc.mockResolvedValue({ data: unavailable, error: null });
    expect(
      await invoke(videos.videoChoiceContextFn, { videoId, key: "forest-story", recordId: owner }),
    ).toEqual(unavailable);
    await expect(
      invoke(videos.videoChoiceContextFn, { videoId, key: "forest-story", recordId: executionId }),
    ).rejects.toThrow("연결 정보");
  });
  it("sends answers, execution/publication/CAS and retry IDs without any client result", async () => {
    mocks.rpc.mockResolvedValue({ data: saved(), error: null });
    expect(await invoke(play.videoChoiceSaveFn, payload)).toEqual(saved());
    expect(mocks.rpc).toHaveBeenCalledWith("video_choice_save_session", {
      _id: null,
      _video_id: videoId,
      _video_publication_revision: 3,
      _key: "forest-story",
      _content_version: 1,
      _execution_id: executionId,
      _state: { answers: [0, 1, 2] },
      _expected_revision: 0,
      _request_id: owner,
    });
    await invoke(play.videoChoiceSaveFn, payload);
    expect(mocks.rpc.mock.calls[0]).toEqual(mocks.rpc.mock.calls[1]);
    await expect(
      invoke(play.videoChoiceSaveFn, { ...payload, result: ["임의 결과"] }),
    ).rejects.toThrow();
    await expect(invoke(play.videoChoiceSaveFn, { ...payload, ownerId: owner })).rejects.toThrow();
    expect(mocks.rpc).toHaveBeenCalledTimes(2);
  });
  it("rejects mismatched result/origin and localizes server conflicts without private details", async () => {
    mocks.rpc.mockResolvedValue({
      data: { ...saved(), choice: { ...saved().choice, result: ["변조"] } },
      error: null,
    });
    await expect(invoke(play.videoChoiceSaveFn, payload)).rejects.toThrow("선택 기록");
    mocks.rpc.mockResolvedValue({
      data: { ...saved(), videoOrigin: { ...saved().videoOrigin, executionId: owner } },
      error: null,
    });
    await expect(invoke(play.videoChoiceSaveFn, payload)).rejects.toThrow("선택 기록");
    mocks.rpc.mockResolvedValue({
      data: null,
      error: { message: "PLAY_CONFLICT private table detail" },
    });
    await expect(invoke(play.videoChoiceSaveFn, payload)).rejects.toThrow(
      "다른 곳에서 기록이 바뀌었습니다",
    );
  });
  it("keeps existing owned get/list/delete APIs and never invokes service-role or a linked save implicitly", async () => {
    mocks.rpc.mockResolvedValue({ data: saved(), error: null });
    expect(await invoke(play.playGetSessionFn, { id: owner })).toEqual(saved());
    mocks.rpc.mockResolvedValue({ data: { items: [saved()] }, error: null });
    expect(await invoke(play.playMySessionsFn)).toEqual({ items: [saved()] });
    mocks.rpc.mockResolvedValue({ data: { deleted: true }, error: null });
    await invoke(play.playDeleteSessionFn, { id: owner, revision: 1, requestId: executionId });
    expect(mocks.rpc).toHaveBeenLastCalledWith("play_delete_session", {
      _id: owner,
      _expected_revision: 1,
      _request_id: executionId,
    });
    expect(mocks.publicRpc).not.toHaveBeenCalled();
    expect(mocks.rpc.mock.calls.some(([name]) => name === "video_choice_save_session")).toBe(false);
  });
  it("binds direct play operations to the rendered account before touching its records", async () => {
    const direct = {
      id: null,
      key: "forest-story",
      state: payload.state,
      revision: 0,
      requestId: executionId,
    };
    for (const [fn, data] of [
      [play.playMySessionsFn, {}],
      [play.playGetSessionFn, { id: owner }],
      [play.playSaveFn, direct],
      [play.playDeleteSessionFn, { id: owner, revision: 1, requestId: executionId }],
    ] as const) {
      await expect(invoke(fn, { ...data, expectedActorId: videoId })).rejects.toThrow(
        "계정이 바뀌었습니다",
      );
    }
    expect(mocks.rpc).not.toHaveBeenCalled();
    const snapshot = { ...saved(), videoOrigin: null };
    mocks.rpc.mockResolvedValue({ data: snapshot, error: null });
    expect(await invoke(play.playSaveFn, { ...direct, expectedActorId: owner })).toEqual(snapshot);
    expect(mocks.rpc).toHaveBeenCalledWith("play_save_session", {
      _id: null,
      _key: direct.key,
      _state: direct.state,
      _expected_revision: 0,
      _request_id: executionId,
    });
    mocks.rpc.mockResolvedValue({ data: { ...snapshot, revision: 2 }, error: null });
    await expect(invoke(play.playSaveFn, direct)).rejects.toThrow("저장 결과");
  });
});
