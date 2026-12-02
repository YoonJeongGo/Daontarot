import { beforeEach, describe, it, expect, vi } from "vitest";
const fx = vi.hoisted(() => ({
  actor: "10000000-0000-4000-8000-000000000001",
  from: vi.fn(),
  header: vi.fn(),
}));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validate = (v: unknown) => v;
    const chain = {
      middleware: () => chain,
      inputValidator: (fn: typeof validate) => {
        validate = fn;
        return chain;
      },
      handler: (fn: (x: unknown) => unknown) => async (arg: { data: unknown }) =>
        fn({
          context: { userId: fx.actor, supabase: { from: fx.from } },
          data: validate(arg.data),
        }),
    };
    return chain;
  },
}));
vi.mock("@tanstack/react-start/server", () => ({ setResponseHeader: fx.header }));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
import {
  getCounselorWorkspaceAccessFn,
  listCounselorBookingsFn,
} from "./counselor-bookings.functions";
const a = "20000000-0000-4000-8000-000000000001",
  b = "20000000-0000-4000-8000-000000000002";
const profile = (id: string) => ({
  id,
  name: id === a ? "첫 상담사" : "둘째 상담사",
  user_id: fx.actor,
});
const row = {
  id: "30000000-0000-4000-8000-000000000001",
  tarotists: { id: a, user_id: fx.actor },
  booking_date: "2026-11-04",
  booking_time: "14:00:00",
  duration_min: 30,
  party_size: 3,
  price: 150000,
  status: "confirmed",
  memo: "private",
};
function query(result: unknown) {
  const chain: Record<string, unknown> = {
    then: (resolve: (r: unknown) => unknown) => Promise.resolve(result).then(resolve),
  };
  for (const method of ["select", "eq", "order", "range", "limit", "maybeSingle"])
    chain[method] = vi.fn(() => chain);
  return chain;
}
const invoke = (data: unknown) =>
  (
    listCounselorBookingsFn as unknown as (a: {
      data: unknown;
    }) => Promise<{ profile: { id: string } | null; page: number; items: unknown[]; total: number }>
  )({ data });
beforeEach(() => vi.clearAllMocks());
describe("participant-scoped counselor booking reads", () => {
  const workspace = () =>
    (getCounselorWorkspaceAccessFn as unknown as (arg: { data: undefined }) => Promise<unknown>)({
      data: undefined,
    });
  it.each([false, true])(
    "discovers an owned profile for historical access when active=%s",
    async (active) => {
      const q = query({ data: { user_id: fx.actor, is_active: active }, error: null });
      fx.from.mockReturnValue(q);
      expect(await workspace()).toEqual({
        actorId: fx.actor,
        ownsProfile: true,
        hasActiveProfile: active,
      });
      expect(q.eq).toHaveBeenCalledWith("user_id", fx.actor);
      expect(q.order).toHaveBeenCalledWith("is_active", { ascending: false });
      expect(q.limit).toHaveBeenCalledWith(1);
      expect(fx.from).toHaveBeenCalledTimes(1);
    },
  );
  it("exposes no menu for non-owners and rejects a mismatched identity", async () => {
    fx.from
      .mockReturnValueOnce(query({ data: null, error: null }))
      .mockReturnValueOnce(query({ data: { user_id: b, is_active: true }, error: null }));
    expect(await workspace()).toMatchObject({ ownsProfile: false, hasActiveProfile: false });
    await expect(workspace()).rejects.toThrow("상담 프로필");
  });
  it("binds both count and rows to the authenticated owner's selected profile, applies status before count and clamps an old page", async () => {
    const profiles = query({ error: null, data: [profile(a), profile(b)] }),
      head = query({ error: null, count: 11 }),
      bookings = query({ error: null, data: [row], count: 11 });
    fx.from.mockReturnValueOnce(profiles).mockReturnValueOnce(head).mockReturnValueOnce(bookings);
    const result = await invoke({ profile: a, status: "confirmed", page: 12 });
    expect(result).toMatchObject({
      profile: { id: a },
      total: 11,
      page: 2,
      items: [{ id: row.id, price: 150000, party_size: 3, duration_min: 30 }],
    });
    expect(profiles.eq).toHaveBeenCalledWith("user_id", fx.actor);
    for (const q of [head, bookings])
      for (const [col, v] of [
        ["tarotists.user_id", fx.actor],
        ["tarotist_id", a],
        ["status", "confirmed"],
      ])
        expect(q.eq).toHaveBeenCalledWith(col, v);
    expect(bookings.order).toHaveBeenCalledWith("id");
    expect(bookings.range).toHaveBeenCalledWith(10, 19);
    expect(result.items[0]).not.toHaveProperty("memo");
    expect(result.items[0]).not.toHaveProperty("tarotists");
    expect(fx.header).toHaveBeenCalledWith("Cache-Control", "private, no-store");
  });
  it.each([{}, { profile: "invalid" }, { profile: "90000000-0000-4000-8000-000000000001" }])(
    "requires an explicit owned choice without reading bookings for %j",
    async (data) => {
      fx.from.mockReturnValue(query({ error: null, data: [profile(a), profile(b)] }));
      expect(await invoke(data)).toMatchObject({ profile: null, items: [], total: 0 });
      expect(fx.from).toHaveBeenCalledTimes(1);
    },
  );
  it("separates no owned profile from a failed lookup and rejects client-supplied actor fields", async () => {
    fx.from
      .mockReturnValueOnce(query({ error: null, data: [] }))
      .mockReturnValueOnce(query({ error: { code: "fault" }, data: null }));
    expect(await invoke({})).toMatchObject({ profile: null, items: [] });
    await expect(invoke({})).rejects.toThrow("담당 예약");
    await expect(invoke({ ownerId: b })).rejects.toThrow();
    expect(fx.from).toHaveBeenCalledTimes(2);
  });
  it("never emits unrelated records even on a mixed-owner response", async () => {
    fx.from
      .mockReturnValueOnce(query({ error: null, data: [profile(a)] }))
      .mockReturnValueOnce(query({ error: null, count: 1 }))
      .mockReturnValueOnce(
        query({ error: null, count: 1, data: [{ ...row, tarotists: { id: a, user_id: b } }] }),
      );
    await expect(invoke({})).rejects.toThrow("담당 예약");
  });
});
