import { beforeEach, describe, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({
  rpc: vi.fn(),
  header: vi.fn(),
  publicClient: vi.fn(),
  actor: "10000000-0000-4000-8000-000000000001",
  middleware: [] as unknown[],
  methods: [] as string[],
}));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: ({ method }: { method: string }) => {
    m.methods.push(method);
    let validate: (input: unknown) => unknown = (input) => input;
    const builder = {
      middleware: (items: unknown[]) => {
        m.middleware.push(...items);
        return builder;
      },
      inputValidator: (fn: typeof validate) => {
        validate = fn;
        return builder;
      },
      handler: (fn: (input: unknown) => unknown) => (options: { data: unknown }) =>
        fn({
          data: validate(options.data),
          context: { userId: m.actor, supabase: { rpc: m.rpc } },
        }),
    };
    return builder;
  },
}));
vi.mock("@tanstack/react-start/server", () => ({ setResponseHeader: m.header }));
vi.mock("@/integrations/supabase/auth-middleware", () => ({
  requireSupabaseAuth: { authenticatedCaller: true },
}));
vi.mock("@/server/public-supabase", () => ({ publicSupabase: m.publicClient }));
import { listConsultedCounselorsFn } from "./catalog-consulted.functions";
import { catalogQuerySchema, catalogRpcQuery } from "./catalog-input";
import { consultedCatalogReadError } from "./catalog-consulted";
import { AUTHENTICATION_REQUIRED_MESSAGE } from "./request-feedback";
const card = {
  id: "20000000-0000-4000-8000-000000000001",
  name: "상담했던 선생님",
  title: "타로",
  specialty: "진로",
  photoUrl: null,
  price30min: 30000,
  region: "서울",
  fields: ["tarot"],
  methods: ["booking"],
  concernTags: ["진로"],
  styleTags: ["차분함"],
  presence: "offline",
  todayAvailable: false,
  reviewCount: 0,
  averageRating: null,
  createdAt: "2026-10-01T00:00:00Z",
  vacation: {
    state: "none",
    startsAt: null,
    endsAt: null,
    asOf: "2026-11-06T00:00:00Z",
    nextBoundary: null,
  },
};
const result = () => ({
  actorId: m.actor,
  items: [card],
  total: 1,
  page: 1,
  size: 12,
  regions: ["서울"],
  concerns: ["진로"],
});
const call = async (data: unknown = {}) =>
  (listConsultedCounselorsFn as unknown as (input: { data: unknown }) => Promise<unknown>)({
    data,
  });
beforeEach(() => {
  m.rpc.mockReset();
  m.rpc.mockResolvedValue({ data: result(), error: null });
});
describe("caller-only consulted counselor catalog", () => {
  it("uses the authenticated GET and caller RPC without public or privileged clients", async () => {
    expect(m.methods).toEqual(["GET"]);
    expect(m.middleware).toEqual([{ authenticatedCaller: true }]);
    expect(await call()).toEqual(result());
    expect(m.rpc).toHaveBeenCalledExactlyOnceWith("list_my_catalog_counselors", {
      _query: catalogRpcQuery(catalogQuerySchema.parse({})),
    });
    expect(m.publicClient).not.toHaveBeenCalled();
    expect(m.header).toHaveBeenCalledWith("Cache-Control", "private, no-store");
    expect(m.header).toHaveBeenCalledWith("Vary", "Authorization");
  });
  it("preserves supported filters and requested page without inventing a personal id input", async () => {
    const input = {
      query: "진로",
      region: "서울",
      concern: "진로",
      field: "tarot",
      method: "booking",
      coupons: true,
      online: true,
      today: true,
      sort: "price_asc",
      page: 2,
      size: 12,
    };
    m.rpc.mockResolvedValue({ data: { ...result(), page: 2, total: 13 }, error: null });
    await call(input);
    expect(m.rpc).toHaveBeenCalledWith("list_my_catalog_counselors", { _query: input });
  });
  it.each([
    { userId: m.actor },
    { actorId: m.actor },
    { consulted: true },
    { page: 0 },
    { coupons: "true" },
  ])("rejects unsupported input before any RPC %s", async (data) => {
    await expect(call(data)).rejects.toThrow("검색 조건을 확인해 주세요.");
    expect(m.rpc).not.toHaveBeenCalled();
  });
  it.each([
    () => ({ ...result(), actorId: "10000000-0000-4000-8000-000000000002" }),
    () => ({ ...result(), page: 2 }),
    () => ({ ...result(), size: 24 }),
    () => ({ ...result(), items: [card, card], total: 2 }),
    () => ({ ...result(), items: [{ ...card, price30min: "30000" }] }),
    () => ({ ...result(), userBookings: ["private"] }),
  ])("rejects malformed or another caller's response", async (reply) => {
    m.rpc.mockResolvedValue({ data: reply(), error: null });
    await expect(call()).rejects.toThrow(consultedCatalogReadError);
  });
  it("projects only public card fields and accepts a real empty personal result", async () => {
    m.rpc.mockResolvedValue({
      data: { ...result(), items: [{ ...card, userId: m.actor, bookingIds: ["private"] }] },
      error: null,
    });
    expect(await call()).toEqual(result());
    const empty = { ...result(), items: [], total: 0, regions: [], concerns: [] };
    m.rpc.mockResolvedValue({ data: empty, error: null });
    expect(await call()).toEqual(empty);
  });
  it("distinguishes an exact auth refusal and never exposes database diagnostics", async () => {
    m.rpc.mockResolvedValue({
      data: null,
      error: { code: "P0001", message: "CATALOG_AUTH_REQUIRED", details: "private" },
    });
    await expect(call()).rejects.toThrow(AUTHENTICATION_REQUIRED_MESSAGE);
    m.rpc.mockResolvedValue({
      data: null,
      error: { code: "P0001", message: "not the known error", details: "private" },
    });
    await expect(call()).rejects.toThrow(consultedCatalogReadError);
    m.rpc.mockRejectedValue(Error("transport private diagnostics"));
    await expect(call()).rejects.toThrow(consultedCatalogReadError);
    expect(m.rpc).toHaveBeenCalledTimes(3);
  });
});
