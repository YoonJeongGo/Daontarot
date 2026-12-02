import { describe, it, expect } from "vitest";
import { runReportPayment, type ReportPaymentResult } from "./report-payment";

// reportPaymentFn의 핵심 로직(runReportPayment)을 직접 호출하여
// idempotency 동작과 응답 포맷({ok, bookingId, status, paidAt, depositorName, alreadyReported})을
// 보장하는 통합 테스트.
//
// Supabase 클라이언트는 in-memory fake로 대체합니다.
// - `profiles` / `bookings` 두 테이블만 다룹니다.
// - 실제 앱과 같은 guarded RPC 경로를 호출한다. 이 fake의 순차 처리 검사는 실제 DB 경쟁의 증거가 아니다.
// - 행잠금/권한/트리거는 src/test/db/booking-integrity.test.ts에서 별도 검사한다.

type BookingRow = {
  id: string;
  user_id: string;
  status: string;
  paid_at: string | null;
  depositor_name: string | null;
  memo: string | null;
};

type ProfileRow = {
  user_id: string;
  display_name: string | null;
  phone: string | null;
};

function makeFakeSupabase(state: { profiles: ProfileRow[]; bookings: BookingRow[] }) {
  type Row = Record<string, unknown>;
  interface Query {
    select(): Query;
    eq(col: string, val: unknown): Query;
    is(col: string, val: unknown): Query;
    update(vals: Row): Query;
    maybeSingle(): Promise<{ data: Row | null; error: null }>;
  }
  function from(table: "profiles" | "bookings") {
    const filters: Array<(row: Row) => boolean> = [];
    let mode: "select" | "update" = "select";
    let updateValues: Record<string, unknown> = {};

    const rows = () => (table === "profiles" ? state.profiles : state.bookings) as Row[];

    const builder: Query = {
      select: () => builder,
      eq: (col: string, val: unknown) => {
        filters.push((r) => r[col] === val);
        return builder;
      },
      is: (col: string, val: unknown) => {
        filters.push((r) => r[col] === val);
        return builder;
      },
      update: (vals: Record<string, unknown>) => {
        mode = "update";
        updateValues = vals;
        return builder;
      },
      maybeSingle: async () => {
        if (mode === "update") {
          const matching = rows().filter((r) => filters.every((f) => f(r)));
          if (matching.length === 0) {
            return { data: null, error: null };
          }
          const target = matching[0];
          Object.assign(target, updateValues);
          return { data: { ...target }, error: null };
        }
        const found = rows().find((r) => filters.every((f) => f(r)));
        return { data: found ? { ...found } : null, error: null };
      },
    };
    return builder;
  }
  return {
    from,
    rpc: async (name: string, args: Record<string, string>) => {
      expect(name).toBe("report_booking_deposit");
      const row = state.bookings.find((b) => b.id === args._booking_id)!;
      const already_reported = !!row.paid_at;
      if (!already_reported)
        Object.assign(row, {
          paid_at: new Date().toISOString(),
          depositor_name: args._depositor_name,
          status: "confirmed",
        });
      return { data: [{ ...row, payment_status: "paid", already_reported }], error: null };
    },
  };
}

const VALID_USER = "33333333-3333-3333-3333-333333333333";
const VALID_BOOKING = "22222222-2222-2222-2222-222222222222";

function baseProfile(): ProfileRow {
  return {
    user_id: VALID_USER,
    display_name: "홍길동",
    phone: "010-1234-5678",
  };
}

function baseBooking(overrides: Partial<BookingRow> = {}): BookingRow {
  return {
    id: VALID_BOOKING,
    user_id: VALID_USER,
    status: "pending_payment",
    paid_at: null,
    depositor_name: null,
    memo: null,
    ...overrides,
  };
}

const RESPONSE_KEYS = [
  "ok",
  "bookingId",
  "status",
  "paidAt",
  "depositorName",
  "alreadyReported",
] as const;

function assertResponseShape(res: ReportPaymentResult) {
  expect(Object.keys(res).sort()).toEqual([...RESPONSE_KEYS].sort());
  expect(res.ok).toBe(true);
  expect(typeof res.bookingId).toBe("string");
  expect(typeof res.status).toBe("string");
  expect(typeof res.paidAt).toBe("string");
  expect(typeof res.depositorName).toBe("string");
  expect(typeof res.alreadyReported).toBe("boolean");
}

describe("runReportPayment — response format + idempotency", () => {
  it("최초 보고: alreadyReported=false 와 정규화된 응답 포맷을 반환한다", async () => {
    const state = { profiles: [baseProfile()], bookings: [baseBooking()] };
    const supabase = makeFakeSupabase(state);

    const res = await runReportPayment(
      { supabase, userId: VALID_USER },
      { bookingId: VALID_BOOKING, depositorName: "홍길동", memo: null },
    );

    assertResponseShape(res);
    expect(res.alreadyReported).toBe(false);
    expect(res.bookingId).toBe(VALID_BOOKING);
    expect(res.depositorName).toBe("홍길동");
    expect(res.status).toBe("confirmed");
    expect(res.paidAt).toBeTruthy();

    // DB에 paid_at이 실제로 기록되어야 한다.
    expect(state.bookings[0].paid_at).toBe(res.paidAt);
    expect(state.bookings[0].depositor_name).toBe("홍길동");
    expect(state.bookings[0].status).toBe("confirmed");
  });

  it("이미 보고된 예약: 재호출 시 alreadyReported=true, 기존 paidAt/status를 그대로 반환한다", async () => {
    const existingPaidAt = "2026-01-01T00:00:00.000Z";
    const state = {
      profiles: [baseProfile()],
      bookings: [
        baseBooking({
          status: "confirmed",
          paid_at: existingPaidAt,
          depositor_name: "기존입금자",
        }),
      ],
    };
    const supabase = makeFakeSupabase(state);

    const res = await runReportPayment(
      { supabase, userId: VALID_USER },
      { bookingId: VALID_BOOKING, depositorName: "다른이름", memo: null },
    );

    assertResponseShape(res);
    expect(res.alreadyReported).toBe(true);
    expect(res.paidAt).toBe(existingPaidAt);
    expect(res.status).toBe("confirmed");
    expect(res.depositorName).toBe("기존입금자");

    // 입력으로 들어온 새 depositorName이 DB의 기존 값을 덮어쓰지 않아야 한다.
    expect(state.bookings[0].depositor_name).toBe("기존입금자");
    expect(state.bookings[0].paid_at).toBe(existingPaidAt);
  });

  it("동시 호출(idempotency): 두 번째 호출도 동일한 paidAt과 alreadyReported=true를 받는다", async () => {
    const state = { profiles: [baseProfile()], bookings: [baseBooking()] };
    const supabase = makeFakeSupabase(state);

    // 두 요청을 거의 동시에 보냄 — fake supabase는 순차 처리되지만
    // 두 번째 호출은 첫 번째가 paid_at을 채운 상태에서 들어옵니다.
    const [first, second] = await Promise.all([
      runReportPayment(
        { supabase, userId: VALID_USER },
        { bookingId: VALID_BOOKING, depositorName: "홍길동", memo: null },
      ),
      runReportPayment(
        { supabase, userId: VALID_USER },
        { bookingId: VALID_BOOKING, depositorName: "홍길동", memo: null },
      ),
    ]);

    assertResponseShape(first);
    assertResponseShape(second);

    // 두 결과의 paidAt이 동일해야 한다(중복 갱신 없음).
    expect(first.paidAt).toBe(second.paidAt);
    // 둘 중 하나는 신규(false), 다른 하나는 이미보고(true).
    expect([first.alreadyReported, second.alreadyReported].sort()).toEqual([false, true]);
    // DB에는 paid_at이 한 번만 기록되어 있어야 한다.
    expect(state.bookings[0].paid_at).toBe(first.paidAt);
  });

  it("취소된 예약: 입금 보고를 거부한다", async () => {
    const state = {
      profiles: [baseProfile()],
      bookings: [baseBooking({ status: "cancelled" })],
    };
    const supabase = makeFakeSupabase(state);

    await expect(
      runReportPayment(
        { supabase, userId: VALID_USER },
        { bookingId: VALID_BOOKING, depositorName: "홍길동", memo: null },
      ),
    ).rejects.toThrow(/취소된 예약/);
  });

  it("타인의 예약: 본인 예약이 아니면 거부한다", async () => {
    const state = {
      profiles: [baseProfile()],
      bookings: [baseBooking({ user_id: "44444444-4444-4444-4444-444444444444" })],
    };
    const supabase = makeFakeSupabase(state);

    await expect(
      runReportPayment(
        { supabase, userId: VALID_USER },
        { bookingId: VALID_BOOKING, depositorName: "홍길동", memo: null },
      ),
    ).rejects.toThrow(/본인 예약/);
  });

  it("프로필 미입력: 이름/연락처가 비었으면 거부한다", async () => {
    const state = {
      profiles: [{ user_id: VALID_USER, display_name: null, phone: null }],
      bookings: [baseBooking()],
    };
    const supabase = makeFakeSupabase(state);

    await expect(
      runReportPayment(
        { supabase, userId: VALID_USER },
        { bookingId: VALID_BOOKING, depositorName: "홍길동", memo: null },
      ),
    ).rejects.toThrow();

    // 검증 실패 시 bookings는 그대로여야 한다.
    expect(state.bookings[0].paid_at).toBeNull();
  });
});
