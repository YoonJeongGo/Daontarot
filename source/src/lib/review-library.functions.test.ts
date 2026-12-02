import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  header: vi.fn(),
  auth: {},
  actor: "10000000-0000-4000-8000-000000000001",
}));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validate = (value: unknown): unknown => value;
    const builder = {
      middleware: (middlewares: unknown[]) => {
        expect(middlewares).toEqual([mocks.auth]);
        return builder;
      },
      inputValidator: (fn: typeof validate) => {
        validate = fn;
        return builder;
      },
      handler: (fn: (options: unknown) => unknown) => (options: { data: unknown }) =>
        fn({
          data: validate(options.data),
          context: { userId: mocks.actor, supabase: { rpc: mocks.rpc } },
        }),
    };
    return builder;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: mocks.auth }));
vi.mock("@/server/public-supabase", () => ({ publicSupabase: () => ({ rpc: mocks.rpc }) }));
vi.mock("@tanstack/react-start/server", () => ({ setResponseHeader: mocks.header }));
import {
  getCounselorReviewStylesFn,
  getMyReviewLibraryFn,
  getReviewHighlightsFn,
  getReviewLibraryFn,
} from "./review-library.functions";

beforeEach(() => {
  mocks.rpc.mockReset();
  mocks.header.mockClear();
  mocks.rpc.mockResolvedValue({ data: { items: [], total: 0, page: 1, size: 10 }, error: null });
});

describe("private review library server boundary", () => {
  it.each([{}, { expectedActorId: mocks.actor }])(
    "uses the authenticated caller for current and prior clients",
    async (ownerCheck) => {
      const data = { items: [], total: 1, page: 2, size: 10 };
      mocks.rpc.mockResolvedValue({ data, error: null });
      expect(
        await getMyReviewLibraryFn({ data: { filter: "hidden", page: 2, ...ownerCheck } }),
      ).toEqual({ ...data, actorId: mocks.actor });
      expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("list_my_consultation_reviews", {
        _filter: "hidden",
        _page: 2,
        _size: 10,
      });
      expect(mocks.header).toHaveBeenCalledWith("Cache-Control", "private, no-store");
      expect(mocks.header).toHaveBeenCalledWith("Vary", "Authorization");
    },
  );
  it.each([
    { expectedActorId: "20000000-0000-4000-8000-000000000002" },
    { expectedActorId: "bad" },
    { userId: mocks.actor },
    { ownerId: mocks.actor },
    { page: "2" },
    { page: [2] },
    { page: 10001 },
    { filter: ["hidden"] },
    { redirectTo: "/my-reviews" },
  ])("rejects mismatched accounts and malformed direct inputs before SQL", async (data) => {
    await expect(
      Promise.resolve().then(() => getMyReviewLibraryFn({ data: data as never })),
    ).rejects.toThrow();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it("does not render another page or malformed counts as an empty success", async () => {
    for (const invalid of [{ page: 2 }, { total: -1 }, { size: 0 }, { items: {} }]) {
      mocks.rpc.mockResolvedValue({
        data: { page: 1, total: 0, size: 10, items: [], ...invalid },
        error: null,
      });
      await expect(getMyReviewLibraryFn({ data: { page: 1 } })).rejects.toThrow(
        "후기를 불러오지 못했어요",
      );
    }
  });
});

describe("public review library server boundary with a mocked public RPC client", () => {
  const counselorId = "11111111-1111-4111-8111-111111111111";
  const styles = { 차분한: 12, 직설적인: 0, 공감하는: 12, 구체적인: 1 };
  it("projects only full-counselor counts using the existing v2 RPC with one row", async () => {
    const counts = { all: 19, styles };
    mocks.rpc.mockResolvedValue({
      data: { items: [{ body: "one review" }], total: 19, styleCounts: counts },
      error: null,
    });
    expect(await getCounselorReviewStylesFn({ data: { counselorId } })).toEqual(counts);
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("list_review_library_v2", {
      _tarotist_id: counselorId,
      _mode: "all",
      _concern: "",
      _style: "",
      _page: 1,
      _size: 1,
    });
  });
  it("only reports an empty aggregate after confirming the profile is still public", async () => {
    const counts = { all: 0, styles: { 차분한: 0, 직설적인: 0, 공감하는: 0, 구체적인: 0 } };
    const empty = { data: { total: 0, items: [], styleCounts: counts }, error: null };
    mocks.rpc
      .mockResolvedValueOnce(empty)
      .mockResolvedValueOnce({ data: { id: counselorId }, error: null });
    expect(await getCounselorReviewStylesFn({ data: { counselorId } })).toEqual(counts);
    expect(mocks.rpc).toHaveBeenLastCalledWith("get_catalog_counselor", {
      _counselor_id: counselorId,
    });
    mocks.rpc
      .mockResolvedValueOnce(empty)
      .mockResolvedValueOnce({ data: null, error: { message: "withdrawn" } });
    await expect(getCounselorReviewStylesFn({ data: { counselorId } })).rejects.toThrow();
  });
  it.each([null, { all: 1, styles: {} }, { all: 1, styles }])(
    "rejects missing or inconsistent counts",
    async (styleCounts) => {
      mocks.rpc.mockResolvedValue({ data: { total: 1, items: [], styleCounts }, error: null });
      await expect(getCounselorReviewStylesFn({ data: { counselorId } })).rejects.toThrow();
    },
  );
  it("rejects caller-selected modes, filters or return addresses for the detail aggregate", async () => {
    for (const extra of [
      { mode: "helpful" },
      { style: "차분한" },
      { profileReturn: "/mypage" },
      { page: 2 },
    ]) {
      await expect(
        Promise.resolve().then(() =>
          getCounselorReviewStylesFn({ data: { counselorId, ...extra } as never }),
        ),
      ).rejects.toThrow();
    }
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it("passes all filters to the unambiguous new RPC and preserves the result", async () => {
    const result = {
      items: [{ id: "synthetic-public-review" }],
      total: 21,
      page: 2,
      size: 10,
      styleCounts: { all: 25, styles: { 차분한: 21, 직설적인: 4, 공감하는: 5, 구체적인: 0 } },
    };
    mocks.rpc.mockResolvedValue({ data: result, error: null });
    const tarotistId = "11111111-1111-4111-8111-111111111111";
    expect(
      await getReviewLibraryFn({
        data: { tarotistId, mode: "followup", concern: "연애", style: "차분한", page: 2 },
      }),
    ).toBe(result);
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("list_review_library_v2", {
      _tarotist_id: tarotistId,
      _mode: "followup",
      _concern: "연애",
      _style: "차분한",
      _page: 2,
      _size: 10,
    });
  });
  it("defaults a legacy caller to all styles", async () => {
    await getReviewLibraryFn({ data: { mode: "helpful", page: 3 } });
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("list_review_library_v2", {
      _tarotist_id: null,
      _mode: "helpful",
      _concern: "",
      _style: "",
      _page: 3,
      _size: 10,
    });
  });
  it.each([
    { style: "invented" },
    { style: ["차분한"] },
    { style: null },
    { style: 1 },
    { questionReturn: "/question-requests" },
    { userId: "someone" },
  ])("rejects a malformed or non-query payload before the RPC: %j", async (data) => {
    await expect(
      Promise.resolve().then(() => getReviewLibraryFn({ data: data as never })),
    ).rejects.toThrow();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it("keeps both preview calls on the existing five-argument RPC", async () => {
    const tarotistId = "11111111-1111-4111-8111-111111111111";
    await getReviewHighlightsFn({ data: { tarotistId, concern: "직장" } });
    expect(mocks.rpc.mock.calls).toEqual([
      [
        "list_review_library",
        { _tarotist_id: tarotistId, _mode: "helpful", _concern: "직장", _page: 1, _size: 1 },
      ],
      [
        "list_review_library",
        { _tarotist_id: tarotistId, _mode: "followup", _concern: "직장", _page: 1, _size: 3 },
      ],
    ]);
  });
  it("never converts a rejected query into an empty successful page", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "private diagnostic" } });
    await expect(getReviewLibraryFn({ data: { style: "구체적인" } })).rejects.toThrow(
      "후기를 불러오지 못했어요.",
    );
  });
});
