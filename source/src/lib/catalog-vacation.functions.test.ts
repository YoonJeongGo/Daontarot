import { beforeEach, describe, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({
  publicRpc: vi.fn(),
  callerRpc: vi.fn(),
  header: vi.fn(),
  actor: "10000000-0000-4000-8000-000000000001",
}));
vi.mock("@tanstack/react-start/server", () => ({ setResponseHeader: m.header }));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validate: (value: unknown) => unknown = (value) => value;
    const builder = {
      middleware: () => builder,
      inputValidator: (fn: typeof validate) => {
        validate = fn;
        return builder;
      },
      handler: (fn: (value: unknown) => unknown) => (input?: { data?: unknown }) =>
        fn({
          data: validate(input?.data),
          context: { userId: m.actor, supabase: { rpc: m.callerRpc } },
        }),
    };
    return builder;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/server/public-supabase", () => ({ publicSupabase: () => ({ rpc: m.publicRpc }) }));
import {
  listCounselorsFn,
  getCounselorProfileFn,
  getMyCounselorLibraryFn,
} from "./catalog.functions";
import { listCatalogDiscoveryFn } from "./catalog-discovery.functions";
import { getTarotistDiscoveryFn } from "./community.functions";
const id = "20000000-0000-4000-8000-000000000001";
const vacation = {
  state: "active",
  startsAt: "2026-11-06T00:00:00Z",
  endsAt: "2026-11-06T01:00:00Z",
  asOf: "2026-11-06T00:30:00Z",
  nextBoundary: "2026-11-06T01:00:00Z",
};
const card = () => ({
  id,
  name: "공개 상담사",
  price30min: 30000,
  coupon: null,
  trialFlash: null,
  vacation: { ...vacation, privateReason: "not public", subscriberIds: ["private"] },
  blogLinks: [],
});
const page = () => ({ items: [card()], total: 1, page: 1, size: 12, regions: [], concerns: [] });
const invoke = (fn: unknown, data?: unknown) =>
  Promise.resolve().then(() => (fn as (input: { data?: unknown }) => unknown)({ data }));
beforeEach(() => {
  vi.resetAllMocks();
  m.publicRpc.mockResolvedValue({ data: page(), error: null });
});
describe("public vacation projection at application boundaries", () => {
  it("keeps the existing public card in one RPC and strips private vacation fields", async () => {
    const result = (await invoke(listCounselorsFn, {})) as ReturnType<typeof page>;
    expect(result.items[0]).toEqual({ ...card(), vacation });
    expect(m.publicRpc).toHaveBeenCalledTimes(1);
    expect(m.callerRpc).not.toHaveBeenCalled();
    expect(m.header).toHaveBeenCalledWith("Cache-Control", "no-store");
  });
  it.each([
    undefined,
    null,
    { ...vacation, state: "none" },
    { ...vacation, nextBoundary: "2026-11-06T00:00:00Z" },
  ])("does not replace a missing or contradictory vacation with absence: %j", async (value) => {
    m.publicRpc.mockResolvedValue({
      data: { ...page(), items: [{ ...card(), vacation: value }] },
      error: null,
    });
    await expect(invoke(listCounselorsFn, {})).rejects.toThrow("휴가 정보를 확인하지 못했어요");
  });
  it("validates the same public projection on detail without a subscription call", async () => {
    m.publicRpc.mockResolvedValue({ data: card(), error: null });
    expect(await invoke(getCounselorProfileFn, { counselorId: id })).toEqual({
      ...card(),
      vacation,
    });
    expect(m.publicRpc).toHaveBeenCalledExactlyOnceWith("get_catalog_counselor", {
      _counselor_id: id,
    });
  });
  it("keeps discovery metadata and does not issue a per-card status call", async () => {
    const item = {
      ...card(),
      distanceKm: 2.1,
      matchedConcerns: ["진로"],
      area: null,
      regularRatio: null,
    };
    m.publicRpc.mockResolvedValue({
      data: { ...page(), items: [item], mode: "nearby" },
      error: null,
    });
    const result = (await invoke(listCatalogDiscoveryFn, {
      mode: "nearby",
      concerns: [],
      origin: { latitude: 37.6, longitude: 127 },
      page: 1,
    })) as { items: unknown[] };
    expect(result.items).toEqual([{ ...item, vacation }]);
    expect(m.publicRpc).toHaveBeenCalledTimes(1);
  });
  it("validates private favorites and views with the caller identity and private cache", async () => {
    m.callerRpc.mockResolvedValue({
      data: {
        actorId: m.actor,
        favorites: [card()],
        recentViews: [{ counselor: card(), viewedAt: "2026-11-06T00:00:00Z" }],
        recentSearches: [],
      },
      error: null,
    });
    const result = (await invoke(getMyCounselorLibraryFn)) as {
      favorites: unknown[];
      recentViews: { counselor: unknown }[];
    };
    expect(result.favorites).toEqual([{ ...card(), vacation }]);
    expect(result.recentViews[0].counselor).toEqual({ ...card(), vacation });
    expect(m.publicRpc).not.toHaveBeenCalled();
    expect(m.header).toHaveBeenCalledWith("Cache-Control", "private, no-store");
    expect(m.header).toHaveBeenCalledWith("Vary", "Authorization");
  });
  it("rejects another account library before displaying private cards", async () => {
    m.callerRpc.mockResolvedValue({
      data: { actorId: id, favorites: [], recentViews: [], recentSearches: [] },
      error: null,
    });
    await expect(invoke(getMyCounselorLibraryFn)).rejects.toThrow("내 선생님 목록");
  });
  it("validates live home vacation fields while preserving ranking snapshot metadata", async () => {
    const c = {
      tarotistId: id,
      name: "공개 상담사",
      rank: 2,
      presence: "offline",
      vacation: { ...vacation, adminMemo: "private" },
    };
    const snapshot = {
      items: [c],
      generatedAt: "2026-11-05T00:00:00Z",
      stale: true,
      error: "ranking_refresh_failed",
    };
    m.publicRpc.mockResolvedValue({
      data: { presence: [c], hot: snapshot, top: snapshot, policy: { version: "unchanged" } },
      error: null,
    });
    const result = (await invoke(getTarotistDiscoveryFn)) as {
      presence: unknown[];
      hot: typeof snapshot;
      top: typeof snapshot;
      policy: unknown;
    };
    const expected = { ...c, vacation };
    expect(result.presence).toEqual([expected]);
    expect(result.hot).toEqual({ ...snapshot, items: [expected] });
    expect(result.top).toEqual({ ...snapshot, items: [expected] });
    expect(result.policy).toEqual({ version: "unchanged" });
    expect(m.publicRpc).toHaveBeenCalledExactlyOnceWith("get_tarotist_discovery", {});
  });
});
