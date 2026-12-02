// @vitest-environment node
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createBookingDb, IDS, migrationSql } from "../test/db/booking-db";
import {
  createBookingAttempt,
  queryBookingAttempt,
  retryBookingAttempt,
  submitBookingAttempt,
  type BookingAttempt,
} from "./booking-create";

const input = () => ({
  actorId: IDS.customerA,
  counselorId: IDS.tarotistId,
  date: "2099-01-05",
  time: "10:00",
  partySize: 3,
  quotedPrice: 90000,
  memo: " 합성 메모 ",
  contactPhone: "010-0000-0000",
});
const row = (a: BookingAttempt, extra: Record<string, unknown> = {}) => ({
  id: a.bookingId,
  user_id: a.actorId,
  tarotist_id: a.counselorId,
  booking_date: a.date,
  booking_time: a.time + ":00",
  duration_min: a.durationMin,
  party_size: a.partySize,
  price: a.quotedPrice,
  memo: a.memo,
  contact_phone: a.contactPhone,
  status: "pending_payment",
  payment_status: "unpaid",
  payment_environment: "live",
  ...extra,
});
function clientMock() {
  const write = vi.fn(),
    read = vi.fn(),
    insert = vi.fn(),
    select = vi.fn(),
    eq = vi.fn();
  const readQuery = { eq, maybeSingle: read };
  eq.mockReturnValue(readQuery);
  insert.mockReturnValue({ select: vi.fn(() => ({ single: write })) });
  select.mockReturnValue(readQuery);
  const client = { from: vi.fn(() => ({ insert, select })) };
  return { client, write, read, insert, select, eq };
}

describe("caller booking attempt recovery (mock transport, not server idempotency)", () => {
  it("freezes one new UUID and validated normalized private input without persistence", () => {
    const a = createBookingAttempt(input()),
      b = createBookingAttempt(input());
    expect(a.bookingId).not.toBe(b.bookingId);
    expect(Object.isFrozen(a)).toBe(true);
    expect(a).toMatchObject({ memo: "합성 메모", durationMin: 30, partySize: 3 });
    for (const patch of [
      { partySize: 0 },
      { partySize: "3" },
      { durationMin: 60 },
      { quotedPrice: 0 },
      { date: "2099-02-30" },
      { time: "24:00" },
      { contactPhone: "private-invalid" },
      { memo: "x".repeat(1001) },
      { unexpected: true },
    ])
      expect(() => createBookingAttempt({ ...input(), ...patch } as never)).toThrow();
  });
  it("returns the verified stored tuple and changed final amount, never a client quote as final", async () => {
    const a = createBookingAttempt(input()),
      m = clientMock();
    m.write.mockResolvedValue({ data: row(a, { price: 120000 }), error: null });
    const result = await submitBookingAttempt(m.client, a, a.actorId);
    expect(result).toMatchObject({
      kind: "created",
      priceChanged: true,
      booking: {
        party_size: 3,
        price: 120000,
        duration_min: 30,
        status: "pending_payment",
        payment_status: "unpaid",
      },
    });
    expect(m.insert).toHaveBeenCalledWith(
      expect.objectContaining({ id: a.bookingId, user_id: a.actorId, party_size: 3, price: 90000 }),
    );
    expect(m.read).not.toHaveBeenCalled();
  });
  it("coalesces simultaneous same-attempt calls and later confirms the same row without a new insert", async () => {
    const a = createBookingAttempt(input()),
      m = clientMock();
    let finish!: (value: unknown) => void;
    m.write.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const first = submitBookingAttempt(m.client, a, a.actorId),
      second = submitBookingAttempt(m.client, a, a.actorId);
    expect(m.insert).toHaveBeenCalledTimes(1);
    finish({ data: row(a), error: null });
    expect((await first).kind).toBe("created");
    expect(await second).toEqual(await first);
    m.read.mockResolvedValue({ data: row(a), error: null });
    expect((await submitBookingAttempt(m.client, a, a.actorId)).kind).toBe("existing");
    expect(m.insert).toHaveBeenCalledTimes(1);
  });
  it("recovers a lost successful write by exact id and caller filter", async () => {
    const a = createBookingAttempt(input()),
      m = clientMock();
    m.write.mockRejectedValue(new Error("transport failed with private details"));
    m.read.mockResolvedValue({ data: row(a), error: null });
    expect((await submitBookingAttempt(m.client, a, a.actorId)).kind).toBe("existing");
    expect(m.eq.mock.calls).toEqual([
      ["id", a.bookingId],
      ["user_id", a.actorId],
    ]);
  });
  it("keeps missing result uncertain and retries only the original UUID and frozen body", async () => {
    const a = createBookingAttempt(input()),
      m = clientMock();
    m.write
      .mockResolvedValueOnce({ data: null, error: { message: "network lost" } })
      .mockResolvedValueOnce({ data: row(a), error: null });
    m.read.mockResolvedValue({ data: null, error: null });
    expect(await submitBookingAttempt(m.client, a, a.actorId)).toMatchObject({
      kind: "unknown",
      reason: "write_unconfirmed",
    });
    expect(await retryBookingAttempt(m.client, a, a.actorId)).toMatchObject({ kind: "created" });
    expect(m.insert).toHaveBeenCalledTimes(2);
    expect(m.insert.mock.calls[1][0]).toEqual(m.insert.mock.calls[0][0]);
  });
  it("does not resend when current lookup fails, or treat a later rejection as proof of no earlier commit", async () => {
    const a = createBookingAttempt(input()),
      m = clientMock();
    m.read.mockResolvedValue({ data: null, error: { message: "offline" } });
    expect(await retryBookingAttempt(m.client, a, a.actorId)).toMatchObject({
      kind: "unknown",
      reason: "read_failed",
    });
    expect(m.insert).not.toHaveBeenCalled();
    m.read.mockResolvedValue({ data: null, error: null });
    m.write.mockResolvedValue({ data: null, error: { code: "23P01", message: "conflict" } });
    expect(await retryBookingAttempt(m.client, a, a.actorId)).toMatchObject({
      kind: "unknown",
      reason: "write_unconfirmed",
    });
  });
  it.each([
    "id",
    "user_id",
    "tarotist_id",
    "booking_date",
    "booking_time",
    "party_size",
    "memo",
    "contact_phone",
  ])("refuses an owned-ID read with a different bound field %s", async (field) => {
    const a = createBookingAttempt(input()),
      m = clientMock();
    const replacements: Record<string, unknown> = {
      id: IDS.booking,
      user_id: IDS.customerB,
      tarotist_id: IDS.otherTarotistId,
      booking_date: "2099-01-06",
      booking_time: "11:00:00",
      party_size: 2,
      memo: "changed",
      contact_phone: null,
    };
    m.read.mockResolvedValue({ data: row(a, { [field]: replacements[field] }), error: null });
    expect(await queryBookingAttempt(m.client, a, a.actorId)).toMatchObject({ kind: "mismatch" });
  });
  it("does not accept malformed or protected-field responses as successful creation", async () => {
    for (const data of [{ id: IDS.booking }, new Response(null, { status: 401 }), null]) {
      const a = createBookingAttempt(input()),
        m = clientMock();
      m.write.mockResolvedValue({ data, error: null });
      m.read.mockResolvedValue({ data: null, error: null });
      expect((await submitBookingAttempt(m.client, a, a.actorId)).kind).toBe("unknown");
    }
    const a = createBookingAttempt(input()),
      m = clientMock();
    m.write.mockResolvedValue({
      data: row(a, { status: "confirmed", payment_status: "paid" }),
      error: null,
    });
    expect((await submitBookingAttempt(m.client, a, a.actorId)).kind).toBe("mismatch");
  });
  it("does not expose another account or send a copied/mutated attempt", async () => {
    const a = createBookingAttempt(input()),
      m = clientMock();
    for (const actor of [null, IDS.customerB])
      expect(await submitBookingAttempt(m.client, a, actor)).toMatchObject({
        kind: "rejected",
        reason: "authentication",
      });
    expect(await retryBookingAttempt(m.client, { ...a, partySize: 6 }, a.actorId)).toMatchObject({
      kind: "rejected",
    });
    expect(await queryBookingAttempt(m.client, a, IDS.customerB)).toMatchObject({
      kind: "rejected",
    });
    expect(m.client.from).not.toHaveBeenCalled();
  });
  it.each([
    [{ code: "23514", message: "private constraint" }, "invalid"],
    [{ code: "23P01", message: "private interval" }, "unavailable"],
    [{ code: "P0001", message: "Selected time slot is no longer available" }, "unavailable"],
    [
      {
        code: "42501",
        message: "이 상담사에게 신규 예약을 할 수 없습니다. 문의 경로를 확인해주세요.",
      },
      "restricted",
    ],
    [{ code: "PGRST301", message: "private token" }, "authentication"],
  ])(
    "reports a recognized first-statement rollback without leaking the database detail",
    async (error, reason) => {
      const a = createBookingAttempt(input()),
        m = clientMock();
      m.write.mockResolvedValue({ data: null, error });
      const result = await submitBookingAttempt(m.client, a, a.actorId);
      expect(result).toMatchObject({ kind: "rejected", reason });
      expect(JSON.stringify(result)).not.toContain("private");
      expect(m.read).not.toHaveBeenCalled();
    },
  );
  it("distinguishes a cancelled historical row from a new successful acceptance", async () => {
    const a = createBookingAttempt(input()),
      m = clientMock();
    m.read.mockResolvedValue({ data: row(a, { status: "cancelled" }), error: null });
    expect(await retryBookingAttempt(m.client, a, a.actorId)).toMatchObject({
      kind: "existing",
      booking: { status: "cancelled" },
    });
    expect(m.insert).not.toHaveBeenCalled();
  });
});

describe("existing SQL party and amount guards (PGlite synthetic fixture only)", () => {
  let db: PGlite;
  beforeAll(async () => {
    db = await createBookingDb();
    await db.exec(migrationSql("20261026010000_payment_sandbox.sql"));
    await db.exec(migrationSql("20261026020000_availability_customer_blocks.sql"));
    await db.exec(migrationSql("20261130010000_counselor_booking_option.sql"));
  }, 60000);
  afterAll(async () => {
    await db?.close();
  });
  beforeEach(async () => {
    await db.exec("BEGIN");
  });
  afterEach(async () => {
    await db.exec("ROLLBACK");
  });
  async function execute(sql: string, actor = IDS.customerA) {
    await db.exec(
      `SAVEPOINT statement; SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub','${actor}',true)`,
    );
    try {
      const r = await db.query(sql);
      await db.exec("RESET ROLE; RELEASE SAVEPOINT statement");
      return r;
    } catch (error) {
      await db.exec("ROLLBACK TO SAVEPOINT statement; RESET ROLE; RELEASE SAVEPOINT statement");
      throw error;
    }
  }
  const insertSql = (party: string, price = "1", duration = "30", id = IDS.booking) =>
    `INSERT INTO public.bookings(id,user_id,tarotist_id,booking_date,booking_time,party_size,price,duration_min,status) VALUES('${id}','${IDS.customerA}','${IDS.tarotistId}','2099-01-05','10:00',${party},${price},${duration},'pending_payment') RETURNING id,party_size,duration_min,price,status,payment_status`;
  const optionSave = (counselor: string, revision: number, sizes: number[], published: boolean) =>
    `SELECT public.save_counselor_booking_option('${counselor}',${revision},ARRAY[${sizes.join(",")}]::integer[],${published}) AS option`;
  const offerSql = (id: string) =>
    `SELECT public.booking_offer(t) AS offer FROM public.tarotists t WHERE id='${id}'`;
  const insertWithOption = (party: number, option: string, duration = 30) =>
    `INSERT INTO public.bookings(id,user_id,tarotist_id,booking_date,booking_time,party_size,price,duration_min,booking_option_id) VALUES('${IDS.booking}','${IDS.customerA}','${IDS.tarotistId}','2099-01-05','10:00',${party},1,${duration},'${option}') RETURNING party_size,duration_min,price,booking_option_id`;
  it("publishes only owned settings and keeps a closed option private even to a caller who previously read it", async () => {
    expect((await execute(offerSql(IDS.tarotistId))).rows).toEqual([{ offer: null }]);
    await expect(
      execute(
        "SELECT public.get_counselor_booking_option('23000000-0000-4000-8000-000000000099')",
        IDS.admin,
      ),
    ).rejects.toThrow(/denied/);
    await expect(
      execute(optionSave(IDS.tarotistId, 0, [1, 3], true), IDS.customerA),
    ).rejects.toThrow(/denied/);
    await expect(
      execute(optionSave(IDS.tarotistId, 0, [1, 3], true), IDS.unrelatedTarotist),
    ).rejects.toThrow(/denied/);
    const saved = await execute(optionSave(IDS.tarotistId, 0, [3, 1], true), IDS.tarotist);
    expect(saved.rows).toEqual([{ option: { revision: 1, partySizes: [1, 3], published: true } }]);
    const offer = (await execute(offerSql(IDS.tarotistId))).rows[0] as {
      offer: { id: string; partySizes: number[] };
    };
    expect(offer.offer.partySizes).toEqual([1, 3]);
    await expect(execute(optionSave(IDS.tarotistId, 0, [1], false), IDS.tarotist)).rejects.toThrow(
      /updated/,
    );
    await expect(
      execute(optionSave(IDS.tarotistId, 1, [1, 1], true), IDS.tarotist),
    ).rejects.toThrow(/Invalid/);
    await execute(optionSave(IDS.tarotistId, 1, [1, 3], false), IDS.tarotist);
    expect((await execute(offerSql(IDS.tarotistId))).rows).toEqual([
      { offer: { id: null, partySizes: [] } },
    ]);
    await expect(execute(insertWithOption(3, offer.offer.id))).rejects.toThrow(
      /option unavailable/,
    );
    await expect(execute(insertSql("1"))).rejects.toThrow(/option unavailable/);
    expect((await db.query("SELECT count(*)::int n FROM public.bookings")).rows).toEqual([
      { n: 0 },
    ]);
  });
  it("binds counselor, option, number of people and duration; all three roles reread one unchanged server-priced booking", async () => {
    await execute(optionSave(IDS.tarotistId, 0, [1, 3], true), IDS.tarotist);
    await execute(optionSave(IDS.otherTarotistId, 0, [1, 2], true), IDS.admin);
    const own = ((await execute(offerSql(IDS.tarotistId))).rows[0] as { offer: { id: string } })
      .offer.id;
    const other = (
      (await execute(offerSql(IDS.otherTarotistId))).rows[0] as { offer: { id: string } }
    ).offer.id;
    await expect(execute(insertWithOption(1, other))).rejects.toThrow(/option unavailable/);
    await expect(execute(insertWithOption(2, own))).rejects.toThrow(/option unavailable/);
    await expect(execute(insertWithOption(3, own, 60))).rejects.toThrow(/option unavailable/);
    const stored = { party_size: 3, duration_min: 30, price: 90000, booking_option_id: own };
    expect((await execute(insertWithOption(3, own))).rows).toEqual([stored]);
    await expect(execute(insertWithOption(3, own))).rejects.toThrow();
    await execute(optionSave(IDS.tarotistId, 1, [1], false), IDS.tarotist);
    await db.exec(`UPDATE public.tarotists SET price_30min=50000 WHERE id='${IDS.tarotistId}'`);
    await db.exec(`UPDATE public.bookings SET price=price WHERE id='${IDS.booking}'`);
    const select = `SELECT party_size,duration_min,price,booking_option_id FROM public.bookings WHERE id='${IDS.booking}'`;
    for (const actor of [IDS.customerA, IDS.tarotist, IDS.admin])
      expect((await execute(select, actor)).rows).toEqual([stored]);
    for (const actor of [IDS.customerB, IDS.unrelatedTarotist])
      expect((await execute(select, actor)).rows).toEqual([]);
  });
  it.each([1, 3, 6])(
    "stores one thirty-minute booking for %i people using trigger price despite tampered total",
    async (party) => {
      const result = await execute(insertSql(String(party)));
      expect(result.rows).toEqual([
        {
          id: IDS.booking,
          party_size: party,
          duration_min: 30,
          price: 30000 * party,
          status: "pending_payment",
          payment_status: "unpaid",
        },
      ]);
      expect((await db.query("SELECT count(*)::int n FROM public.bookings")).rows).toEqual([
        { n: 1 },
      ]);
    },
  );
  it.each(["0", "-1", "7", "NULL", "'1.5'", "'wrong'"])(
    "rejects invalid participant input %s with no row or notification residue",
    async (party) => {
      await expect(execute(insertSql(party))).rejects.toThrow();
      expect((await db.query("SELECT count(*)::int n FROM public.bookings")).rows).toEqual([
        { n: 0 },
      ]);
      expect((await db.query("SELECT count(*)::int n FROM public.notifications")).rows).toEqual([
        { n: 0 },
      ]);
    },
  );
  it("retains authoritative changed price and refuses invalid duration and caller owner", async () => {
    await db.exec(`UPDATE public.tarotists SET price_30min=45000 WHERE id='${IDS.tarotistId}'`);
    await expect(execute(insertSql("3", "90000", "45"))).rejects.toThrow();
    await expect(execute(insertSql("3"), IDS.customerB)).rejects.toThrow();
    expect((await execute(insertSql("3", "90000"))).rows).toMatchObject([
      { price: 135000, party_size: 3, duration_min: 30 },
    ]);
  });
  it("keeps both same-UUID replay and different-UUID overlap from producing a second row", async () => {
    await execute(insertSql("3"));
    await expect(execute(insertSql("6"))).rejects.toThrow();
    await expect(
      execute(insertSql("1", "1", "30", "30000000-0000-4000-8000-000000000022")),
    ).rejects.toThrow();
    expect((await db.query("SELECT id,party_size,price FROM public.bookings")).rows).toEqual([
      { id: IDS.booking, party_size: 3, price: 90000 },
    ]);
  });
});
