import { beforeEach, describe, expect, it, vi } from "vitest";
const mock = vi.hoisted(() => ({
  from: vi.fn(),
  middleware: vi.fn(),
  registeredMiddleware: [] as unknown[],
  header: vi.fn(),
  actor: "10000000-0000-4000-8000-000000000001",
  methods: [] as string[],
}));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: ({ method }: { method: string }) => {
    mock.methods.push(method);
    let validate = (input: unknown): unknown => input;
    const chain = {
      middleware: mock.middleware.mockImplementation((items: unknown[]) => {
        mock.registeredMiddleware.push(...items);
        return chain;
      }),
      inputValidator: (fn: typeof validate) => {
        validate = fn;
        return chain;
      },
      handler: (fn: (options: unknown) => unknown) => (options: { data: unknown }) =>
        fn({
          data: validate(options.data),
          context: { userId: mock.actor, supabase: { from: mock.from } },
        }),
    };
    return chain;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({
  requireSupabaseAuth: { callerOnly: true },
}));
vi.mock("@tanstack/react-start/server", () => ({ setResponseHeader: mock.header }));
import { paymentHistoryFn, paymentHistoryProjection } from "./payment-history.functions";
import {
  paymentHistoryDefaults as defaults,
  paymentHistoryReadError,
  type PaymentHistoryResult,
} from "./payment-history";
const row = (i: number, user = mock.actor) => ({
  id: `20000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
  user_id: user,
  created_at: "2026-11-02T00:00:00Z",
  booking_date: "2026-11-10",
  booking_time: "10:00:00",
  party_size: 3,
  duration_min: 30,
  status: "confirmed",
  price: 10000,
  payment_status: "paid",
  paid_at: null,
  cancelled_at: null,
  refund_amount: null,
  refunded_at: null,
  payment_environment: "live",
  confirmation_basis: "unverified_legacy",
  tarotists: { name: "기존 상담사" },
});
const invoke = (data: unknown = defaults) =>
  (paymentHistoryFn as unknown as (options: { data: unknown }) => Promise<PaymentHistoryResult>)({
    data,
  });
function query(result: unknown = { data: [row(1)], count: 1, error: null }) {
  const builder: Record<string, ReturnType<typeof vi.fn>> = {};
  for (const method of ["select", "eq", "gte", "lt", "order"])
    builder[method] = vi.fn(() => builder);
  builder.range = vi.fn().mockResolvedValue(result);
  mock.from.mockReturnValue(builder);
  return builder;
}
beforeEach(() => {
  mock.from.mockReset();
});
describe("caller-only read-only personal payment history", () => {
  it("queries only own rows even for a caller with broader RLS, and strips owner/private fields", async () => {
    const q = query();
    const result = await invoke();
    expect(mock.methods).toEqual(["GET"]);
    expect(mock.registeredMiddleware).toEqual([{ callerOnly: true }]);
    expect(mock.header.mock.calls).toEqual([
      ["Cache-Control", "private, no-store"],
      ["Vary", "Authorization"],
    ]);
    expect(mock.from).toHaveBeenCalledExactlyOnceWith("bookings");
    expect(q.select).toHaveBeenCalledWith(paymentHistoryProjection, { count: "exact" });
    expect(q.eq).toHaveBeenCalledExactlyOnceWith("user_id", mock.actor);
    expect(paymentHistoryProjection).not.toMatch(
      /payment_key|receipt|phone|depositor|memo|account/,
    );
    expect(result.actorId).toBe(mock.actor);
    expect(result.items[0]).not.toHaveProperty("user_id");
    expect(result.items[0]).not.toHaveProperty("tarotists");
    expect(result.items[0].counselorName).toBe("기존 상담사");
    expect(result.items[0]).toMatchObject({ party_size: 3, duration_min: 30, price: 10000 });
    expect(paymentHistoryProjection.split(",")).toEqual(
      expect.arrayContaining(["party_size", "duration_min", "price"]),
    );
  });
  it("orders tied dates by id and obtains the second fixed ten-row page", async () => {
    const q = query({ data: [row(2)], count: 11, error: null });
    await invoke({ ...defaults, page: 2 });
    expect(q.order.mock.calls).toEqual([
      ["created_at", { ascending: false }],
      ["id", { ascending: false }],
    ]);
    expect(q.range).toHaveBeenCalledExactlyOnceWith(10, 19);
  });
  it("combines dates, payment status and environment without an OR or arbitrary query", async () => {
    const q = query();
    await invoke({
      ...defaults,
      status: "paid",
      environment: "live",
      from: "2026-11-01",
      to: "2026-11-02",
    });
    expect(q.eq.mock.calls).toEqual([
      ["user_id", mock.actor],
      ["payment_status", "paid"],
      ["payment_environment", "live"],
    ]);
    expect(q.gte).toHaveBeenCalledWith("created_at", "2026-10-31T15:00:00.000Z");
    expect(q.lt).toHaveBeenCalledWith("created_at", "2026-11-02T15:00:00.000Z");
  });
  it("filters cancellations on booking status independently of payment status", async () => {
    const q = query();
    await invoke({ ...defaults, status: "cancelled" });
    expect(q.eq).toHaveBeenCalledWith("status", "cancelled");
  });
  it.each([
    { ...defaults, userId: mock.actor },
    { ...defaults, page: -1 },
    { ...defaults, status: "paid).or(user_id.eq.other" },
    { ...defaults, from: "2026-02-30" },
  ])("rejects invalid input before querying", async (input) => {
    await expect(async () => invoke(input)).rejects.toThrow();
    expect(mock.from).not.toHaveBeenCalled();
  });
  it.each([
    { data: [row(1, "10000000-0000-4000-8000-000000000002")], count: 1, error: null },
    { data: [{ ...row(1), price: -1 }], count: 1, error: null },
    { data: [{ ...row(1), party_size: undefined }], count: 1, error: null },
    { data: [{ ...row(1), duration_min: undefined }], count: 1, error: null },
    { data: [row(1)], count: null, error: null },
    { data: null, count: null, error: { message: "private payment key" } },
    { data: [row(1), row(1)], count: 2, error: null },
  ])(
    "rejects mismatched or malformed private results without leaking diagnostics",
    async (result) => {
      query(result);
      await expect(invoke()).rejects.toThrow(paymentHistoryReadError);
    },
  );
  it("returns empty/out-of-range pages without inventing a transaction or redirect", async () => {
    query({ data: [], count: 0, error: null });
    expect(await invoke({ ...defaults, page: 2 })).toEqual({
      actorId: mock.actor,
      items: [],
      total: 0,
      page: 2,
      size: 10,
    });
  });
});
