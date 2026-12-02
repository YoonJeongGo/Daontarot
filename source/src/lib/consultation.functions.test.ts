import { describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validate = (value: unknown) => value;
    const builder = {
      middleware: () => builder,
      inputValidator: (fn: typeof validate) => {
        validate = fn;
        return builder;
      },
      handler: (fn: (input: unknown) => unknown) => (input: { data: unknown; context: unknown }) =>
        fn({ ...input, data: validate(input.data) }),
    };
    return builder;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
const privilegedWrite = vi.hoisted(() => vi.fn(async () => ({ error: null })));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { from: () => ({ insert: privilegedWrite }) },
}));
import { loadConsultationFn, saveConsultationNoteFn } from "./consultation.functions";

const bookingId = "11111111-1111-4111-8111-111111111111";
function fixture(status = "confirmed", userId = "customer-a") {
  const booking = {
    id: bookingId,
    user_id: "customer-a",
    status,
    booking_date: "2026-11-01",
    booking_time: "10:00:00",
    duration_min: 30,
    depositor_name: "합성 고객",
    tarotists: {
      id: "tarotist",
      user_id: "assigned-tarotist",
      name: "합성 상담사",
      title: "상담사",
    },
  };
  let notes: Record<string, unknown>[] = [
    {
      id: "note",
      booking_id: bookingId,
      author_role: "customer",
      question: "합성 질문",
      cards: [],
      result_summary: "합성 기록",
      updated_at: "2026-10-25T12:00:00Z",
    },
  ];
  const upsert = vi.fn((data: Record<string, unknown>) => {
    notes = [{ ...notes[0], ...data }];
    return query;
  });
  const query = {
    select: () => query,
    eq: () => query,
    upsert,
    single: async () => ({ data: notes[0], error: null }),
    then: (resolve: (value: unknown) => unknown) => resolve({ data: notes, error: null }),
  };
  const supabase = {
    from: vi.fn((table: string) =>
      table === "bookings"
        ? {
            select: () => ({
              eq: () => ({ maybeSingle: async () => ({ data: booking, error: null }) }),
            }),
          }
        : query,
    ),
  };
  return { context: { supabase, userId }, upsert, supabase };
}
const load = (f: ReturnType<typeof fixture>) =>
  loadConsultationFn({ data: { bookingId }, context: f.context } as never);
const save = (f: ReturnType<typeof fixture>, authorRole = "customer") =>
  saveConsultationNoteFn({
    data: { bookingId, authorRole, question: "새 합성 질문", cards: [], resultSummary: "새 기록" },
    context: f.context,
  } as never);

describe("consultation caller permissions and lifecycle (mock DB)", () => {
  it("saves and reloads the caller's confirmed note", async () => {
    const f = fixture();
    expect((await load(f)).canEdit).toBe(true);
    await save(f);
    expect((await load(f)).customerNote?.resultSummary).toBe("새 기록");
    expect(f.upsert).toHaveBeenCalledOnce();
  });
  it.each(["customer-a", "assigned-tarotist"])(
    "completed notes are readable but not editable for %s",
    async (userId) => {
      const result = await load(fixture("completed", userId));
      expect(result.canEdit).toBe(false);
      expect(result.customerNote?.question).toBe("합성 질문");
    },
  );
  it.each(["customer-b", "unrelated-tarotist", "admin", "ops-viewer"])(
    "refuses unrelated caller %s before loading notes",
    async (userId) => {
      const f = fixture("confirmed", userId);
      await expect(load(f)).rejects.toThrow("권한");
      expect(f.supabase.from).not.toHaveBeenCalledWith("consultation_notes");
    },
  );
  it.each(["completed", "cancelled", "pending_payment"])(
    "cannot write a %s booking",
    async (status) => {
      const f = fixture(status);
      await expect(save(f)).rejects.toThrow("결제 확정");
      expect(f.upsert).not.toHaveBeenCalled();
    },
  );
  it("cannot impersonate the other participant's author role", async () => {
    const f = fixture();
    await expect(save(f, "tarotist")).rejects.toThrow("담당 상담사");
    expect(f.upsert).not.toHaveBeenCalled();
  });
  it("does not send private note text through a privileged notification client", async () => {
    await save(fixture());
    expect(privilegedWrite).not.toHaveBeenCalled();
  });
});
