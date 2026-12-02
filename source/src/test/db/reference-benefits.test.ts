// In-memory SQL fixture only; real Supabase Auth/API/UI proof is separate.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createBookingDb, IDS, migrationSql, seedBooking } from "./booking-db";
import type {
  BenefitAdminDashboard,
  BenefitDashboard,
  BenefitPointHistory,
  BenefitPolicy,
} from "@/lib/benefits";
let db: PGlite;
const q = (v: string) => `'${v.replaceAll("'", "''")}'`;
const uuid = () => q(randomUUID());
async function rpc<T>(actor: string | null, name: string, args = ""): Promise<T> {
  return (
    (await asUser(db, actor, `SELECT public.${name}(${args}) result`)).rows[0] as { result: T }
  ).result;
}
const dashboard = (actor = IDS.customerA) => rpc<BenefitDashboard>(actor, "benefit_dashboard", "1");
const defaults = {
  title: "격리 시험 쿠폰",
  attendancePoints: 100,
  couponCost: 40,
  totalStock: 5,
  perUserLimit: 2,
  validDays: 7,
};
const create = (overrides = {}, actor = IDS.admin, request = uuid()) =>
  rpc<BenefitPolicy>(
    actor,
    "benefit_create_policy",
    `${q(JSON.stringify({ ...defaults, ...overrides }))}::jsonb,${request}`,
  );
const select = async (id: string | null) => {
  const state = await rpc<BenefitAdminDashboard>(IDS.admin, "benefit_admin_dashboard", "1");
  return rpc(
    IDS.admin,
    "benefit_select_policy",
    `${id ? q(id) : "null"},${state.revision},${uuid()}`,
  );
};
const attend = (actor = IDS.customerA, request = uuid()) =>
  rpc<{ balance: number }>(actor, "benefit_attend", request);
const exchange = (policy: string, actor = IDS.customerA, request = uuid()) =>
  rpc<{ id: string; revision: number; balance: number }>(
    actor,
    "benefit_exchange",
    `${q(policy)},${request}`,
  );
const action = (
  id: string,
  kind: string,
  revision: number,
  actor = IDS.customerA,
  request = uuid(),
) =>
  rpc<{ revision: number; balance: number; status: string }>(
    actor,
    "benefit_coupon_action",
    `${q(id)},${q(kind)},${revision},${request}`,
  );
async function active(overrides = {}) {
  const policy = await create(overrides);
  await select(policy.id);
  return policy;
}
beforeAll(async () => {
  db = await createBookingDb();
  // Fixture column only. No payment simulator, provider or network is started here.
  await db.exec(
    "ALTER TABLE public.bookings ADD COLUMN IF NOT EXISTS payment_environment text NOT NULL DEFAULT 'live'",
  );
  for (const file of [
    "20261027030000_reference_support.sql",
    "20261027040000_reference_support_guards.sql",
    "20261029010000_reference_benefits_ledger.sql",
    "20261029040000_reference_benefit_gifts.sql",
    "20261129010000_benefit_point_history.sql",
    "20261130090000_trial_consult_passes.sql",
    "20261201020000_trial_consult_pass_usage.sql",
  ])
    await db.exec(migrationSql(file));
}, 60000);
beforeEach(async () => {
  // Resets only this ephemeral PGlite fixture. Never connects to the local server.
  await db.exec("TRUNCATE private.trial_consult_pass_offers CASCADE");
  await db.exec(
    `UPDATE private.benefit_settings SET active_policy=NULL,allow_test=true; TRUNCATE private.benefit_events,private.benefit_coupons,private.benefit_attendance,private.benefit_wallets,private.benefit_policies,private.benefit_test_participants,private.support_requests CASCADE; INSERT INTO private.benefit_settings(singleton,allow_test) VALUES(true,true); INSERT INTO private.benefit_test_participants(user_id) VALUES('${IDS.customerA}'),('${IDS.customerB}');`,
  );
});
afterAll(async () => {
  await db?.close();
});
describe("test-only attendance and coupon ledger", () => {
  it("applies an exchanged pass to one matching simulation and returns it once on cancellation", async () => {
    const pass = randomUUID();
    await db.query(
      "INSERT INTO private.trial_consult_pass_offers(counselor_id,published) VALUES($1,true)",
      [IDS.otherTarotistId],
    );
    await db.query(
      "INSERT INTO private.trial_consult_pass_allocations(id,counselor_id,owner_id) VALUES($1,$2,$3)",
      [pass, IDS.otherTarotistId, IDS.customerB],
    );
    const booking = async (time: string, values = {}) =>
      String(
        await seedBooking(db, {
          id: randomUUID(),
          user_id: IDS.customerB,
          tarotist_id: IDS.otherTarotistId,
          booking_time: time,
          payment_environment: "simulation",
          ...values,
        }),
      );
    const first = await booking("10:00"),
      second = await booking("11:00");
    const live = await booking("12:00", { payment_environment: "live" });
    const other = await booking("13:00", { user_id: IDS.customerA });
    const otherCounselor = await booking("14:00", { tarotist_id: IDS.tarotistId });
    const read = (actor: string | null = IDS.customerB) =>
      rpc<{
        eligible: { bookingId: string }[];
        history: { bookingId: string; returnedAt: string | null }[];
      }>(actor, "trial_consult_pass_usage", q(pass));
    const use = (bookingId: string, request = uuid(), actor = IDS.customerB) =>
      rpc(actor, "apply_trial_consult_pass", `${q(pass)},${q(bookingId)},${request}`);
    await expect(use(first)).rejects.toThrow("BENEFIT_UNAVAILABLE");
    await rpc(IDS.customerB, "exchange_trial_consult_pass", `${q(pass)},${uuid()}`);
    expect((await read()).eligible.map((b) => b.bookingId)).toEqual([first, second]);
    for (const invalid of [live, other, otherCounselor])
      await expect(use(invalid)).rejects.toThrow("BENEFIT_UNAVAILABLE");
    await expect(read(IDS.customerA)).rejects.toThrow("BENEFIT_UNAVAILABLE");
    await expect(read(null)).rejects.toThrow(/permission denied/);
    await expect(use(first, uuid(), IDS.customerA)).rejects.toThrow("BENEFIT_UNAVAILABLE");
    const request = uuid();
    const receipt = await use(first, request);
    expect(await use(first, request)).toEqual(receipt);
    await expect(use(second)).rejects.toThrow("BENEFIT_CONFLICT");
    expect(await read()).toMatchObject({
      eligible: [],
      history: [{ bookingId: first, returnedAt: null }],
    });
    const cancel = () =>
      db.query("UPDATE public.bookings SET status='cancelled' WHERE id=$1", [first]);
    await cancel();
    const restored = await read();
    expect(restored.history[0].returnedAt).toBeTruthy();
    expect(restored.eligible.map((b) => b.bookingId)).toEqual([second]);
    await cancel();
    expect((await read()).history).toEqual(restored.history);
    await use(second);
    expect((await read()).history).toHaveLength(2);
    expect(
      (await db.query("SELECT paid_at,payment_status FROM public.bookings WHERE id=$1", [second]))
        .rows[0],
    ).toMatchObject({ paid_at: null, payment_status: "unpaid" });
  });
  it("exchanges an allocated trial pass once, isolates the wallet and keeps all point and coupon balances intact", async () => {
    const id = randomUUID(),
      request = uuid();
    const catalog = () => rpc<unknown[]>(null, "list_trial_consult_pass_offers");
    const wallet = (actor: string) =>
      rpc<{ actorId: string; items: { id: string; exchangedAt: string | null }[] }>(
        actor,
        "my_trial_consult_passes",
      );
    const claim = (actor: string, token = request) =>
      rpc<{ id: string; exchangedAt: string }>(
        actor,
        "exchange_trial_consult_pass",
        `${q(id)},${token}`,
      );
    expect(await catalog()).toEqual([]);
    await db.query("INSERT INTO private.trial_consult_pass_offers(counselor_id) VALUES($1)", [
      IDS.tarotistId,
    ]);
    await db.query(
      "INSERT INTO private.trial_consult_pass_allocations(id,counselor_id,owner_id) VALUES($1,$2,$3)",
      [id, IDS.tarotistId, IDS.customerA],
    );
    await expect(claim(IDS.customerA)).rejects.toThrow("BENEFIT_UNAVAILABLE");
    await db.exec("UPDATE private.trial_consult_pass_offers SET published=true");
    expect(await catalog()).toEqual([{ counselorId: IDS.tarotistId, name: "합성 상담사 A" }]);
    expect((await wallet(IDS.customerA)).items[0]).toMatchObject({ id, exchangedAt: null });
    expect((await wallet(IDS.customerB)).items).toEqual([]);
    await expect(claim(IDS.customerB)).rejects.toThrow("BENEFIT_UNAVAILABLE");
    await expect(rpc(null, "my_trial_consult_passes")).rejects.toThrow(/permission denied/);
    const saved = await claim(IDS.customerA);
    expect(saved).toMatchObject({ id, actorId: IDS.customerA });
    expect(await claim(IDS.customerA)).toEqual(saved);
    await expect(claim(IDS.customerA, uuid())).rejects.toThrow("BENEFIT_CONFLICT");
    expect((await wallet(IDS.customerA)).items[0].exchangedAt).toBe(saved.exchangedAt);
    await db.exec("UPDATE private.trial_consult_pass_offers SET published=false");
    expect(await catalog()).toEqual([]);
    expect((await wallet(IDS.customerA)).items).toHaveLength(1);
    expect(await dashboard()).toMatchObject({ balance: 0, coupons: [], events: [] });
    for (const actor of [null, IDS.customerA, IDS.admin])
      await expect(
        asUser(db, actor, "SELECT * FROM private.trial_consult_pass_allocations"),
      ).rejects.toThrow(/permission denied/);
  });
  const points = (actor: string | null = IDS.customerA, page = 1) =>
    rpc<BenefitPointHistory>(actor, "benefit_point_history", String(page));
  it("reads only the caller's actual point changes and reflects later returns and idempotent attendance", async () => {
    const policy = await active();
    const request = uuid();
    await attend(IDS.customerA, request);
    await attend(IDS.customerA, request);
    await attend(IDS.customerB);
    const coupon = await exchange(policy.id);
    await action(coupon.id, "use", 1);
    await action(coupon.id, "undo_use", 2);
    await action(coupon.id, "return", 3);
    const a = await points();
    expect(a).toMatchObject({
      available: true,
      balance: 100,
      total: 3,
      size: 20,
      page: 1,
      events: [
        { kind: "return", points: 40, balanceAfter: 100 },
        { kind: "exchange", points: -40, balanceAfter: 60 },
        { kind: "attendance", points: 100, balanceAfter: 100 },
      ],
    });
    expect(await points()).toEqual(a);
    expect(await points(IDS.customerB)).toMatchObject({
      balance: 100,
      total: 1,
      events: [{ kind: "attendance" }],
    });
    expect(JSON.stringify(a)).not.toMatch(/ownerId|actorId|couponId/);
  });
  it("counts changes before slicing pages and excludes nonparticipants and anonymous readers", async () => {
    await db.exec(`INSERT INTO private.benefit_events(actor_id,owner_id,kind,points,balance_after)
      SELECT '${IDS.customerA}','${IDS.customerA}','attendance',2,n*2 FROM generate_series(1,21) n;
      INSERT INTO private.benefit_events(actor_id,owner_id,kind,points,balance_after)
      SELECT '${IDS.customerA}','${IDS.customerA}','use',0,42 FROM generate_series(1,25);`);
    const a = await points(),
      b = await points(IDS.customerA, 2);
    expect(a).toMatchObject({ available: true, total: 21, page: 1 });
    expect(b).toMatchObject({
      available: true,
      total: 21,
      page: 2,
      events: [{ points: 2, balanceAfter: 2 }],
    });
    if (!a.available || !b.available) throw Error("fixture gate unexpectedly disabled");
    expect(a.events).toHaveLength(20);
    expect(new Set([...a.events, ...b.events].map((e) => e.id)).size).toBe(21);
    expect(await points(IDS.customerA, 3)).toMatchObject({ total: 21, events: [] });
    expect(await points(IDS.tarotist)).toEqual({ available: false });
    await expect(points(null)).rejects.toThrow(/permission denied/);
    await expect(points(IDS.customerA, 0)).rejects.toThrow(/BENEFIT_INVALID/);
    await db.exec("UPDATE private.benefit_settings SET allow_test=false");
    expect(await points()).toEqual({ available: false });
  });
  it("defaults to no policy and requires both explicit isolated enablement and participant membership", async () => {
    expect((await dashboard()).policy).toBeNull();
    await expect(attend()).rejects.toThrow(/PAUSED/);
    await expect(attend(IDS.tarotist)).rejects.toThrow(/UNAVAILABLE/);
    await db.exec("UPDATE private.benefit_settings SET allow_test=false");
    expect((await dashboard()).available).toBe(false);
    await expect(create()).rejects.toThrow(/UNAVAILABLE/);
    await expect(attend()).rejects.toThrow(/UNAVAILABLE/);
  });
  it("denies anonymous RPCs, other roles' policy management and direct balance/allowlist writes", async () => {
    await expect(rpc(null, "benefit_dashboard", "1")).rejects.toThrow(/permission denied/);
    for (const actor of [IDS.customerA, IDS.customerB, IDS.tarotist, IDS.ops]) {
      await expect(create({}, actor)).rejects.toThrow(/FORBIDDEN/);
      await expect(rpc(actor, "benefit_admin_dashboard", "1")).rejects.toThrow(/FORBIDDEN/);
      for (const table of [
        "benefit_wallets",
        "benefit_settings",
        "benefit_test_participants",
        "benefit_events",
      ])
        await expect(asUser(db, actor, `DELETE FROM private.${table}`)).rejects.toThrow(
          /permission denied/,
        );
    }
  });
  it("keeps policy versions immutable and rejects forged input keys, missing values and invalid amounts", async () => {
    const p1 = await create();
    const p2 = await create({ couponCost: 50 });
    expect(p2.version).toBe(p1.version + 1);
    for (const invalid of [
      { balance: 999 },
      { couponCost: -5 },
      { title: " " },
      { totalStock: 0 },
      { attendancePoints: 1001 },
      { perUserLimit: 21 },
      { validDays: 366 },
      { couponCost: 1.5 },
    ])
      await expect(create(invalid)).rejects.toThrow(/INVALID/);
    await expect(rpc(IDS.admin, "benefit_create_policy", `'{}',${uuid()}`)).rejects.toThrow(
      /INVALID/,
    );
    await expect(
      asUser(
        db,
        IDS.admin,
        `UPDATE private.benefit_policies SET coupon_cost=1 WHERE id=${q(p1.id)}`,
      ),
    ).rejects.toThrow(/permission denied/);
  });
  it("credits once per server KST day and replays the same successful request without double credit", async () => {
    await active();
    const request = uuid();
    const first = await attend(IDS.customerA, request);
    expect(await attend(IDS.customerA, request)).toEqual(first);
    await expect(attend()).rejects.toThrow(/ALREADY_ATTENDED/);
    const state = await dashboard();
    expect(state.balance).toBe(100);
    expect(state.attendedToday).toBe(true);
    expect(state.events?.filter((e) => e.kind === "attendance")).toHaveLength(1);
  });
  it("does not award twice after an administrator changes the active policy", async () => {
    await active();
    await attend();
    await active({ attendancePoints: 1000 });
    await expect(attend()).rejects.toThrow(/ALREADY_ATTENDED/);
    expect((await dashboard()).balance).toBe(100);
  });
  it("exchanges at the server policy cost, persists ownership and replays a lost response exactly once", async () => {
    const p = await active();
    await attend();
    const request = uuid();
    const c = await exchange(p.id, IDS.customerA, request);
    expect(await exchange(p.id, IDS.customerA, request)).toEqual(c);
    const a = await dashboard();
    const b = await dashboard(IDS.customerB);
    expect(a.balance).toBe(60);
    expect(a.coupons).toHaveLength(1);
    expect(a.coupons?.[0]).toMatchObject({
      id: c.id,
      cost: 40,
      status: "available",
      policyVersion: p.version,
    });
    expect(b.balance).toBe(0);
    expect(b.coupons).toHaveLength(0);
    await expect(action(c.id, "use", 1, IDS.customerB)).rejects.toThrow(/NOT_FOUND/);
  });
  it("rejects request reuse with different operations or policies", async () => {
    const p = await active();
    const request = uuid();
    await attend(IDS.customerA, request);
    await expect(exchange(p.id, IDS.customerA, request)).rejects.toThrow(/REQUEST_CONFLICT/);
    const exchangeRequest = uuid();
    await exchange(p.id, IDS.customerA, exchangeRequest);
    const next = await active();
    await expect(exchange(next.id, IDS.customerA, exchangeRequest)).rejects.toThrow(
      /REQUEST_CONFLICT/,
    );
  });
  it("prevents negative balance and rolls back a rejected exchange without a coupon or debit", async () => {
    const p = await active({ couponCost: 101 });
    await attend();
    await expect(exchange(p.id)).rejects.toThrow(/BALANCE/);
    const state = await dashboard();
    expect(state.balance).toBe(100);
    expect(state.coupons).toHaveLength(0);
  });
  it("enforces total inventory across different owners and per-owner lifetime issuance limits", async () => {
    const p = await active({ totalStock: 1 });
    await attend();
    await attend(IDS.customerB);
    await exchange(p.id);
    await expect(exchange(p.id, IDS.customerB)).rejects.toThrow(/SOLD_OUT/);
    const next = await active({ perUserLimit: 1 });
    const c = await exchange(next.id);
    await action(c.id, "return", 1);
    await expect(exchange(next.id)).rejects.toThrow(/LIMIT/);
  });
  it("supports use, cancellation to available, and one exchange refund with an audit trail", async () => {
    const p = await active();
    await attend();
    const c = await exchange(p.id);
    const used = await action(c.id, "use", 1);
    expect(used.status).toBe("used");
    await expect(action(c.id, "use", 1)).rejects.toThrow(/CONFLICT/);
    await expect(action(c.id, "return", 2)).rejects.toThrow(/NOT_USABLE/);
    expect((await action(c.id, "undo_use", 2)).status).toBe("available");
    const request = uuid();
    const returned = await action(c.id, "return", 3, IDS.customerA, request);
    expect(returned).toMatchObject({ status: "returned", balance: 100, revision: 4 });
    expect(await action(c.id, "return", 3, IDS.customerA, request)).toEqual(returned);
    await expect(action(c.id, "return", 4)).rejects.toThrow(/NOT_USABLE/);
    const state = await dashboard();
    expect(state.balance).toBe(100);
    expect(state.events?.map((e) => e.kind)).toEqual([
      "return",
      "undo_use",
      "use",
      "exchange",
      "attendance",
    ]);
  });
  it("keeps old coupon terms after policy replacement and allows cancellation while issuance is paused", async () => {
    const p = await active();
    await attend();
    const c = await exchange(p.id);
    await active({ couponCost: 99 });
    await select(null);
    await expect(exchange(p.id)).rejects.toThrow(/POLICY_CHANGED/);
    expect((await action(c.id, "return", 1)).balance).toBe(100);
    expect((await dashboard()).coupons?.[0].cost).toBe(40);
  });
  it("denies use of an expired fixture coupon but preserves the original-cost return", async () => {
    const p = await active();
    await attend();
    const c = await exchange(p.id);
    await db.exec(
      `UPDATE private.benefit_coupons SET expires_at=now()-interval '1 second' WHERE id=${q(c.id)}`,
    );
    expect((await dashboard()).coupons?.[0].status).toBe("expired");
    await expect(action(c.id, "use", 1)).rejects.toThrow(/NOT_USABLE/);
    expect((await action(c.id, "return", 1)).balance).toBe(100);
  });
  it("exposes administrative policy/audit summaries without leaking other users into customer results", async () => {
    await active();
    await attend();
    const a = await rpc<BenefitAdminDashboard>(IDS.admin, "benefit_admin_dashboard", "1");
    expect(a.policies).toHaveLength(1);
    expect(a.participants).toBe(2);
    expect(a.events.map((e) => e.kind)).toContain("attendance");
    expect(a.events.find((e) => e.kind === "attendance")).toMatchObject({
      ownerId: IDS.customerA,
      actorId: IDS.customerA,
    });
    const own = JSON.stringify(await dashboard());
    expect(own).not.toContain(IDS.customerB);
    expect(own).not.toContain("owner_id");
    expect(own).not.toContain("ownerId");
    expect(own).not.toContain("actorId");
    await expect(rpc(IDS.admin, "benefit_admin_dashboard", "0")).rejects.toThrow(/INVALID/);
  });
  it("rejects a stale administrator policy selection instead of overwriting a newer selection", async () => {
    const first = await active();
    const old = await rpc<BenefitAdminDashboard>(IDS.admin, "benefit_admin_dashboard", "1");
    const second = await active({ title: "다음 버전" });
    await expect(
      rpc(IDS.admin, "benefit_select_policy", `${q(first.id)},${old.revision},${uuid()}`),
    ).rejects.toThrow(/CONFLICT/);
    expect(
      (await rpc<BenefitAdminDashboard>(IDS.admin, "benefit_admin_dashboard", "1")).activePolicyId,
    ).toBe(second.id);
  });
});
