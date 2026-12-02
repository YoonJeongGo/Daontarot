import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SearchResult } from "./unified-search";
const mocks = vi.hoisted(() => ({
  publicRpc: vi.fn(),
  callerRpc: vi.fn(),
  header: vi.fn(),
  middleware: [] as unknown[],
  actorId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
}));
vi.mock("@tanstack/react-start/server", () => ({ setResponseHeader: mocks.header }));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validate: (raw: unknown) => unknown = (raw) => raw;
    const builder = {
      middleware: (items: unknown[]) => {
        mocks.middleware.push(...items);
        return builder;
      },
      inputValidator: (fn: (raw: unknown) => unknown) => {
        validate = fn;
        return builder;
      },
      handler: (fn: (options: unknown) => unknown) => (options: { data: unknown }) =>
        fn({
          data: validate(options.data),
          context: { supabase: { rpc: mocks.callerRpc }, userId: mocks.actorId },
        }),
    };
    return builder;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({
  requireSupabaseAuth: { authenticated: true },
}));
vi.mock("@/server/public-supabase", () => ({ publicSupabase: () => ({ rpc: mocks.publicRpc }) }));
import { searchPublicFn, searchSignedFn } from "./unified-search.functions";
const call = (fn: unknown, data: unknown): Promise<SearchResult> =>
  Promise.resolve().then(() => (fn as (options: unknown) => SearchResult)({ data }));
const cards = Array.from({ length: 12 }, (_, index) => ({
  id: `12345678-1234-4000-8000-${String(index + 1).padStart(12, "0")}`,
  name: `공개 상담사 ${index + 1}`,
  title: "연애 상담",
  specialty: "타로",
  region: "서울",
  vacation: {
    state: "none",
    startsAt: null,
    endsAt: null,
    asOf: "2026-11-06T00:00:00Z",
    nextBoundary: null,
  },
}));
const catalog = {
  items: cards,
  total: 28,
  page: 2,
  size: 12,
  regions: ["서울"],
  concerns: ["연애"],
};
const other = {
  kind: "questions",
  items: [
    { id: "q", title: "권한 있는 질문", summary: "요약", href: "/questions/q", private: true },
  ],
  total: 7,
  size: 10,
  page: 1,
};
const base = {
  query: "상담",
  group: "all",
  groups: [
    { kind: "counselors", items: [{ title: "교체 전 다른 조건" }], total: 100, page: 1, size: 10 },
    other,
  ],
};
beforeEach(() => {
  mocks.publicRpc.mockReset().mockImplementation(async (name) => ({
    data: name === "list_catalog_counselors" ? catalog : base,
    error: null,
  }));
  mocks.callerRpc.mockReset().mockImplementation(mocks.publicRpc.getMockImplementation()!);
  mocks.header.mockClear();
});
describe("unified search catalog connection", () => {
  const ownPage = (actorId = mocks.actorId) => ({
    ...catalog,
    actorId,
    items: cards.map((card) => ({
      ...card,
      photoUrl: null,
      price30min: 30000,
      fields: ["tarot"],
      methods: ["booking"],
      concernTags: ["연애"],
      styleTags: [],
      presence: "offline",
      todayAvailable: false,
      reviewCount: 0,
      averageRating: null,
      createdAt: "2026-11-01T00:00:00Z",
    })),
  });
  it("uses only the caller's existing consulted RPC and validates its owner without changing other groups", async () => {
    mocks.callerRpc.mockImplementation(async (name) => ({
      data: name === "list_my_catalog_counselors" ? { ...ownPage(), page: 1 } : base,
      error: null,
    }));
    const result = await call(searchSignedFn, {
      query: "상담",
      consulted: true,
      region: "서울",
      noteSupport: true,
      sort: "reviews",
    });
    expect(result.actorId).toBe(mocks.actorId);
    expect(result.groups[0]).toMatchObject({ total: 28, page: 1, size: 12 });
    expect(result.groups[0].items).toHaveLength(3);
    expect(result.groups[1]).toBe(other);
    expect(mocks.callerRpc).toHaveBeenCalledWith("list_my_catalog_counselors", {
      _query: expect.objectContaining({
        query: "상담",
        region: "서울",
        noteSupport: true,
        sort: "reviews",
        page: 1,
      }),
    });
    const input = mocks.callerRpc.mock.calls.find(
      ([name]) => name === "list_my_catalog_counselors",
    )![1]._query;
    expect(input).not.toHaveProperty("consulted");
    expect(input).not.toHaveProperty("actorId");
    expect(mocks.callerRpc.mock.calls.some(([name]) => name === "list_catalog_counselors")).toBe(
      false,
    );
    expect(mocks.publicRpc).not.toHaveBeenCalled();
  });
  it.each(["all", "counselors", "community"])(
    "rejects anonymous personal selection for %s before any RPC",
    async (group) => {
      await expect(
        call(searchPublicFn, { query: "상담", group, consulted: true }),
      ).rejects.toThrow();
      expect(mocks.publicRpc).not.toHaveBeenCalled();
      expect(mocks.callerRpc).not.toHaveBeenCalled();
    },
  );
  it.each(["wrong-owner", "wrong-page", "failed"])(
    "does not replace a %s personal response with public results",
    async (failure) => {
      mocks.callerRpc.mockResolvedValue({
        data:
          failure === "failed"
            ? null
            : {
                ...ownPage(
                  failure === "wrong-owner"
                    ? "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
                    : mocks.actorId,
                ),
                page: failure === "wrong-page" ? 3 : 2,
              },
        error: failure === "failed" ? { message: "unavailable" } : null,
      });
      await expect(
        call(searchSignedFn, { query: "상담", group: "counselors", page: 2, consulted: true }),
      ).rejects.toThrow();
      expect(mocks.callerRpc).toHaveBeenCalledTimes(1);
      expect(mocks.callerRpc.mock.calls[0][0]).toBe("list_my_catalog_counselors");
      expect(mocks.publicRpc).not.toHaveBeenCalled();
    },
  );
  it("retains a personal condition across other groups without reading personal counselors", async () => {
    const result = await call(searchSignedFn, {
      query: "상담",
      group: "questions",
      page: 4,
      consulted: true,
    });
    expect(result).toEqual({ ...base, actorId: mocks.actorId });
    expect(mocks.callerRpc).toHaveBeenCalledExactlyOnceWith("search_everywhere", {
      _query: "상담",
      _group: "questions",
      _page: 4,
    });
  });
  it.each([searchPublicFn, searchSignedFn])(
    "uses existing server catalog conditions and actual totals, size and order",
    async (fn) => {
      const result = await call(fn, {
        query: " 상담 ",
        group: "counselors",
        page: 2,
        region: "서울",
        concern: "연애",
        field: "tarot",
        method: "booking",
        online: true,
        today: true,
        noteSupport: true,
        coupons: true,
        sort: "rating",
      });
      const rpc = fn === searchPublicFn ? mocks.publicRpc : mocks.callerRpc;
      const unused = fn === searchPublicFn ? mocks.callerRpc : mocks.publicRpc;
      expect(rpc).toHaveBeenCalledExactlyOnceWith("list_catalog_counselors", {
        _query: {
          query: "상담",
          region: "서울",
          concern: "연애",
          field: "tarot",
          method: "booking",
          online: true,
          today: true,
          noteSupport: true,
          coupons: true,
          sort: "rating",
          page: 2,
          size: 12,
        },
      });
      expect(unused).not.toHaveBeenCalled();
      expect(result.groups[0]).toMatchObject({ kind: "counselors", total: 28, size: 12, page: 2 });
      expect(result.groups[0].items.map((item) => item.id)).toEqual(cards.map((item) => item.id));
      expect(result.groups[0].items[0]).toMatchObject({
        title: "공개 상담사 1",
        summary: "연애 상담 · 타로 · 서울",
        private: false,
      });
      expect(mocks.header).toHaveBeenCalledWith("Cache-Control", "private, no-store");
      expect(mocks.middleware).toEqual([{ authenticated: true }]);
    },
  );
  it("previews exactly the existing three counselor rows without replacing total or other groups", async () => {
    const result = await call(searchSignedFn, { query: "상담", region: "서울", sort: "reviews" });
    expect(mocks.callerRpc).toHaveBeenCalledWith("search_everywhere", {
      _query: "상담",
      _group: "all",
      _page: 1,
    });
    expect(mocks.callerRpc).toHaveBeenCalledWith("list_catalog_counselors", {
      _query: expect.objectContaining({ region: "서울", sort: "reviews", page: 1, size: 12 }),
    });
    expect(result.groups[0].items).toHaveLength(3);
    expect(result.groups[0].total).toBe(28);
    expect(result.groups[1]).toBe(other);
    expect(JSON.stringify(result)).not.toContain("교체 전 다른 조건");
  });
  it.each(["questions", "community", "news"])(
    "keeps %s filtering independent of counselor-only conditions",
    async (group) => {
      const result = await call(searchSignedFn, {
        query: "고민",
        group,
        page: 4,
        region: "서울",
        concern: "없는 태그",
        online: true,
        sort: "rating",
      });
      expect(mocks.callerRpc).toHaveBeenCalledExactlyOnceWith("search_everywhere", {
        _query: "고민",
        _group: group,
        _page: 4,
      });
      expect(result).toBe(base);
    },
  );
  it("keeps blank unified search empty rather than browsing all counselors", async () => {
    expect(
      await call(searchPublicFn, { query: "  ", group: "counselors", region: "서울" }),
    ).toEqual({ query: "", group: "counselors", groups: [] });
    expect(mocks.publicRpc).not.toHaveBeenCalled();
  });
  it("passes an unknown bounded tag unchanged so the existing server produces its true empty result", async () => {
    mocks.publicRpc.mockResolvedValue({
      data: { ...catalog, items: [], total: 0, page: 1 },
      error: null,
    });
    const result = await call(searchPublicFn, {
      query: "상담",
      group: "counselors",
      concern: "등록되지 않은 고민",
    });
    expect(mocks.publicRpc).toHaveBeenCalledWith("list_catalog_counselors", {
      _query: expect.objectContaining({ concern: "등록되지 않은 고민" }),
    });
    expect(mocks.publicRpc.mock.calls[0][1]._query).not.toHaveProperty("coupons");
    expect(result.groups[0]).toMatchObject({ items: [], total: 0 });
  });
  it("never falls back to the unfiltered catalog when the filtered read fails", async () => {
    mocks.publicRpc.mockImplementation(async (name) =>
      name === "list_catalog_counselors"
        ? { data: null, error: { message: "unavailable" } }
        : { data: base, error: null },
    );
    await expect(call(searchPublicFn, { query: "상담", coupons: true })).rejects.toThrow(
      "검색 결과를 불러오지 못했어요.",
    );
  });
  it.each([
    { page: 0 },
    { page: 1001 },
    { concern: "가".repeat(31) },
    { concern: ["연애"] },
    { field: "unknown" },
    { online: "true" },
    { size: 1 },
    { actorId: "spoof" },
    { consulted: "true" },
    { consulted: false },
  ])("rejects unsupported or malformed API input before a read: %j", async (patch) => {
    await expect(
      call(searchSignedFn, { query: "상담", group: "counselors", ...patch }),
    ).rejects.toThrow();
    expect(mocks.callerRpc).not.toHaveBeenCalled();
  });
});
