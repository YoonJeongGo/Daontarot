import { beforeEach, describe, it, expect, vi } from "vitest";
const fx = vi.hoisted(() => ({
  actor: "10000000-0000-4000-8000-000000000001",
  rpc: vi.fn(),
  from: vi.fn(),
}));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validate = (value: unknown) => value;
    const chain = {
      middleware: () => chain,
      inputValidator: (check: typeof validate) => {
        validate = check;
        return chain;
      },
      handler:
        (fn: (input: unknown) => unknown) =>
        async ({ data }: { data?: unknown } = {}) =>
          fn({
            context: { userId: fx.actor, supabase: { rpc: fx.rpc, from: fx.from } },
            data: validate(data),
          }),
    };
    return chain;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
import {
  teacherOpenBookingInquiryFn,
  teacherInboxFn,
  teacherDayFn,
  teacherProfilesFn,
} from "./teacher-inbox.functions";

const profile = "20000000-0000-4000-8000-000000000001";
const other = "20000000-0000-4000-8000-000000000002";
const bookingId = "30000000-0000-4000-8000-000000000001";
const roomId = "40000000-0000-4000-8000-000000000001";
const scope = { actorId: fx.actor, counselorId: profile };
const date = "2026-12-24";
const inbox = () => teacherInboxFn({ data: { ...scope, bookingIds: [bookingId] } });
const overview = {
  ...scope,
  startable: [],
  unread: 3,
  recent: [{ roomId, unread: 3, name: "고객", updatedAt: "2026-12-24T11:00:00+09:00" }],
  linked: [{ bookingId, roomId }],
};
const day = () => teacherDayFn({ data: { ...scope, date } });
const row = {
  id: bookingId,
  is_instant: true,
  booking_date: date,
  booking_time: "13:00:00",
  status: "confirmed",
  party_size: 1,
  duration_min: 30,
  price: 50000,
  tarotists: { id: profile, user_id: fx.actor, is_active: true },
  memo: "hidden",
};
function query(data: unknown[], count = data.length) {
  const q = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(),
    then: (resolve: (value: unknown) => void) => resolve({ data, count, error: null }),
  };
  fx.from.mockReturnValue(q);
  return q;
}
beforeEach(() => vi.clearAllMocks());
describe("teacher workspace checks", () => {
  it("hides inactive profiles while preserving access to their histories", async () => {
    const q = query([{ id: profile, user_id: fx.actor, is_active: false, name: "이전 프로필" }]);
    expect(await teacherProfilesFn()).toEqual({
      actorId: fx.actor,
      profiles: [],
      hasHistoryAccess: true,
    });
    expect(q.eq).toHaveBeenCalledWith("user_id", fx.actor);
    query([{ id: profile, user_id: other, is_active: true, name: "다른 프로필" }]);
    await expect(teacherProfilesFn()).rejects.toThrow("상담 프로필");
  });
  it("restricts schedule and projects only public appointment metadata", async () => {
    const q = query([row]);
    const rows = await day();
    expect(rows[0].is_instant).toBe(true);
    expect(rows[0]).not.toHaveProperty("memo");
    expect(rows[0]).not.toHaveProperty("tarotists");
    expect(q.eq).toHaveBeenCalledWith("tarotist_id", profile);
    expect(q.eq).toHaveBeenCalledWith("tarotists.user_id", fx.actor);
    expect(q.eq).toHaveBeenCalledWith("tarotists.is_active", true);
    expect(q.eq).toHaveBeenCalledWith("booking_date", date);
  });
  it("rejects mismatched, truncated, and invalid dates", async () => {
    query([{ ...row, booking_date: "2026-12-25" }]);
    await expect(day()).rejects.toThrow("상담");
    query([{ ...row, tarotists: { ...row.tarotists, user_id: other } }]);
    await expect(day()).rejects.toThrow("상담");
    query([row], 2);
    await expect(day()).rejects.toThrow("상담");
    await expect(teacherDayFn({ data: { ...scope, date: "2026-02-31" } })).rejects.toThrow();
  });
  it("checks the actor on both sides of the inquiry lookup", async () => {
    await expect(
      teacherInboxFn({ data: { ...scope, actorId: other, bookingIds: [] } }),
    ).rejects.toThrow("계정");
    expect(fx.rpc).not.toHaveBeenCalled();
    fx.rpc.mockResolvedValue({ data: overview, error: null });
    expect(await inbox()).toEqual(overview);
    expect(fx.rpc).toHaveBeenCalledWith("teacher_inbox_overview", {
      _booking_ids: [bookingId],
      _counselor_id: profile,
    });
    for (const override of [
      { actorId: other },
      { counselorId: other },
      { linked: [{ bookingId: other, roomId }] },
    ]) {
      fx.rpc.mockResolvedValue({ data: { ...overview, ...override }, error: null });
      await expect(inbox()).rejects.toThrow("고객 문의");
    }
  });

  it("pins opening an inquiry to the selected booking and verified teacher", async () => {
    const data = { actorId: fx.actor, bookingId };
    await expect(
      teacherOpenBookingInquiryFn({ data: { ...data, actorId: other } }),
    ).rejects.toThrow("계정");
    expect(fx.rpc).not.toHaveBeenCalled();
    fx.rpc.mockResolvedValueOnce({ data: { ...data, roomId }, error: null });
    expect(await teacherOpenBookingInquiryFn({ data })).toEqual({ ...data, roomId });
    expect(fx.rpc).toHaveBeenCalledWith("teacher_open_booking_inquiry", {
      _actor: fx.actor,
      _booking_id: bookingId,
    });
    fx.rpc.mockResolvedValueOnce({ data: { ...data, bookingId: other, roomId }, error: null });
    await expect(teacherOpenBookingInquiryFn({ data })).rejects.toThrow("문의방");
  });
});
