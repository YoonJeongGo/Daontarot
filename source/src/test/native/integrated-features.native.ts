import { afterAll, beforeAll, expect, it } from "vitest";
import { actorBegin, createNativeBookingDb } from "./native-db";
import { asUser, IDS, migrationSql, seedBooking } from "../db/booking-db";
import {
  issueSandboxOrder,
  verifyPayment,
  type SandboxOrder,
  type SandboxStore,
} from "@/server/payment-sandbox-core";
import { LocalSimulatorProvider } from "@/server/payment-sandbox-provider";

let fixture: Awaited<ReturnType<typeof createNativeBookingDb>>;
const completeBooking = "30000000-0000-4000-8000-000000000071";
const deleteReviewBooking = "30000000-0000-4000-8000-000000000072";
const sandboxBooking = "30000000-0000-4000-8000-000000000073";
const policyBooking = "30000000-0000-4000-8000-000000000074";
const hash = "b".repeat(64);
const cards = ["과거", "현재", "미래"].map((position, index) => ({
  position,
  name: `합성 카드 ${index}`,
  meaning: "합성 의미",
}));
const cfg = {
  projectRef: "local-integrated-features",
  environment: "simulation",
  merchantId: "local-simulator",
};
const store: SandboxStore = {
  async call<T>(action: string, orderId: string | null, payload: Record<string, unknown> = {}) {
    const rows =
      await fixture.sql`SELECT payment_sandbox_backend(${action},${orderId},${fixture.sql.json({ ...payload, ...cfg } as never)}::jsonb) result`;
    return rows[0].result as T;
  },
};
const provider = new LocalSimulatorProvider(store);

beforeAll(async () => {
  fixture = await createNativeBookingDb("integrated_features");
  // The selected historical bootstrap has the tarot_readings table but does not
  // install every service. This explicitly includes the history RPC prerequisite.
  await fixture.db.exec(migrationSql("20261025040000_ai_request_guard.sql"));
  for (const file of [
    "20261026010000_payment_sandbox.sql",
    "20261026020000_availability_customer_blocks.sql",
    "20261026030000_reviews_presence_rankings.sql",
    "20261026040000_tarot_history.sql",
    "20261026050000_booking_policy_requests.sql",
  ])
    await fixture.db.exec(migrationSql(file));
  await fixture.sql
    .unsafe(
      `UPDATE public.tarotists SET price_30min=50000;
    UPDATE private.payment_sandbox_config SET enabled=true,project_ref='local-integrated-features';
    INSERT INTO private.payment_sandbox_users(user_id) VALUES('${IDS.customerB}');`,
    )
    .simple();
  await seedBooking(fixture.db, {
    id: sandboxBooking,
    user_id: IDS.customerB,
    booking_date: "2099-04-01",
    price: 50000,
    party_size: 1,
  });
  await seedBooking(fixture.db, {
    id: policyBooking,
    booking_date: "2099-04-02",
    price: 50000,
    party_size: 1,
  });
  // Synthetic already-scheduled historical consultations, not actual sessions.
  // Only fixture insertion disables user triggers; all exercised transitions run
  // with every trigger, constraint, permission and RPC body restored.
  await fixture.sql`ALTER TABLE public.bookings DISABLE TRIGGER USER`;
  try {
    await fixture.sql`INSERT INTO public.bookings(id,user_id,tarotist_id,booking_date,booking_time,duration_min,price,party_size,status,payment_status,paid_at)
      VALUES(${completeBooking},${IDS.customerA},${IDS.tarotistId},current_date-31,'10:00',30,50000,1,'confirmed','paid',now()-interval '32 days'),
      (${deleteReviewBooking},${IDS.customerA},${IDS.tarotistId},current_date-30,'10:00',30,50000,1,'confirmed','paid',now()-interval '31 days')`;
  } finally {
    await fixture.sql`ALTER TABLE public.bookings ENABLE TRIGGER USER`;
  }
});
afterAll(async () => {
  await fixture?.close();
});

async function waitForLock(pid: number) {
  for (let i = 0; i < 150; i++) {
    const row = (
      await fixture.sql`SELECT wait_event_type FROM pg_stat_activity WHERE pid=${pid}`
    )[0];
    if (row?.wait_event_type === "Lock") return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw Error("Independent PostgreSQL connection did not enter the expected lock wait");
}
async function actorRpc(actor: string, sql: string) {
  return (await asUser(fixture.db, actor, `SELECT ${sql} result`)).rows[0] as {
    result: Record<string, unknown>;
  };
}
async function createReading(requestId: string) {
  const caller = fixture.connect();
  await actorBegin(caller, IDS.customerA);
  try {
    expect(
      (await caller`SELECT claim_tarot_request(${requestId},${hash}) result`)[0].result.status,
    ).toBe("claimed");
    const result = (
      await caller`SELECT complete_tarot_request(${requestId},${hash},'합성 질문',${caller.json(cards)}::jsonb,'합성 해석') result`
    )[0].result;
    await caller`COMMIT`;
    return result as { id: string };
  } finally {
    await caller`ROLLBACK`;
  }
}

it("installs all five new migrations together without exposing protected backend RPCs or ledgers", async () => {
  const signatures = [
    "payment_sandbox_begin(uuid)",
    "save_tarotist_schedule_exception(uuid,uuid,date,text,time without time zone,time without time zone,integer,text,integer)",
    "set_tarotist_customer_block(uuid,uuid,boolean,text,text,integer)",
    "save_booking_review(uuid,integer,text)",
    "delete_own_tarot_reading(uuid)",
    "request_booking_adjustment(uuid,uuid,integer,integer,text)",
    "override_cancel_booking(uuid,uuid,integer,text,text,boolean)",
  ];
  for (const signature of signatures) {
    const row = (
      await fixture.sql`SELECT to_regprocedure(${`public.${signature}`})::text name,
      has_function_privilege('anon',${`public.${signature}`},'EXECUTE') anonymous,
      has_function_privilege('authenticated',${`public.${signature}`},'EXECUTE') authenticated`
    )[0];
    expect(row.name).not.toBeNull();
    expect(row.anonymous).toBe(false);
    expect(row.authenticated).toBe(true);
  }
  expect(
    (
      await fixture.sql`SELECT has_function_privilege('authenticated','public.payment_sandbox_backend(text,text,jsonb)','EXECUTE') allowed`
    )[0].allowed,
  ).toBe(false);
  expect(
    (
      await fixture.sql`SELECT has_table_privilege('authenticated','private.tarot_requests','SELECT') allowed`
    )[0].allowed,
  ).toBe(false);
  expect(
    (
      await fixture.sql`SELECT has_table_privilege('authenticated','private.consultation_reviews','SELECT') allowed`
    )[0].allowed,
  ).toBe(false);
  for (const actor of [IDS.customerB, IDS.tarotist, IDS.unrelatedTarotist, IDS.ops])
    await expect(
      actorRpc(
        actor,
        `request_booking_adjustment('${policyBooking}','80000000-0000-4000-8000-000000000001',60,1,'합성 차액 문의')`,
      ),
    ).rejects.toThrow(/booking_not_owned/);
  await expect(
    actorRpc(
      IDS.admin,
      `override_cancel_booking('${policyBooking}','80000000-0000-4000-8000-000000000002',50000,'test','승인되지 않은 정책 확인용 합성 사유',true)`,
    ),
  ).rejects.toThrow(/override_permission_required/);
});

it("keeps accepted simulation payment working after a closure/block and prevents self-report bypass", async () => {
  await actorRpc(
    IDS.tarotist,
    `save_tarotist_schedule_exception('40000000-0000-4000-8000-000000000071','${IDS.tarotistId}','2099-04-01','closed',NULL,NULL,30,'합성 휴무',NULL)`,
  );
  await actorRpc(
    IDS.tarotist,
    `set_tarotist_customer_block('${IDS.tarotistId}','${IDS.customerB}',true,'safety','합성 안전 사유',NULL)`,
  );
  const order = (await actorRpc(IDS.customerB, `payment_sandbox_begin('${sandboxBooking}')`))
    .result as unknown as SandboxOrder;
  await expect(
    actorRpc(IDS.customerB, `report_booking_deposit('${sandboxBooking}','합성 고객',NULL)`),
  ).rejects.toThrow(/PG 주문/);
  await issueSandboxOrder(store, provider, order.order_id);
  expect(
    (await fixture.sql`SELECT payment_status FROM bookings WHERE id=${sandboxBooking}`)[0]
      .payment_status,
  ).toBe("unpaid");
  await store.call("sim_inject", order.order_id, { scenario: "deposit" });
  const claim = await store.call<{ order: SandboxOrder; token: string }>("claim", order.order_id);
  const snapshot = verifyPayment(claim.order, await provider.lookup(claim.order));
  await store.call("apply", order.order_id, {
    ...snapshot,
    token: claim.token,
    version: claim.order.version,
  });
  expect(
    (
      await fixture.sql`SELECT status,payment_status,payment_environment,confirmation_basis FROM bookings WHERE id=${sandboxBooking}`
    )[0],
  ).toMatchObject({
    status: "confirmed",
    payment_status: "paid",
    payment_environment: "simulation",
    confirmation_basis: "simulator_verified",
  });
  await expect(
    actorRpc(IDS.customerB, `save_booking_review('${sandboxBooking}',5,'테스트 거래 후기 금지')`),
  ).rejects.toThrow(/non-test/);
  const discovery = (await actorRpc(IDS.customerA, "get_tarotist_discovery()")).result as {
    hot: { items: unknown[] };
    top: { items: unknown[] };
  };
  expect(discovery.hot.items).toEqual([]);
  expect(discovery.top.items).toEqual([]);
});

it("serializes trusted completion before a waiting customer review, then preserves that review through blocking", async () => {
  const counselor = fixture.connect(),
    customer = fixture.connect();
  await actorBegin(counselor, IDS.tarotist);
  await actorBegin(customer, IDS.customerA);
  const pids = await Promise.all([
    counselor`SELECT pg_backend_pid() pid`,
    customer`SELECT pg_backend_pid() pid`,
  ]);
  expect(pids[0][0].pid).not.toBe(pids[1][0].pid);
  try {
    await counselor`SELECT complete_booking_consultation(${completeBooking})`;
    let settled = false;
    const review =
      customer`SELECT save_booking_review(${completeBooking},1,'합성 낮은 별점 후기') result`.then(
        (rows) => {
          settled = true;
          return rows;
        },
      );
    await waitForLock(pids[1][0].pid);
    expect(settled).toBe(false);
    await counselor`COMMIT`;
    expect((await review)[0].result.rating).toBe(1);
    await customer`COMMIT`;
  } finally {
    await counselor`ROLLBACK`;
    await customer`ROLLBACK`;
  }
  await actorRpc(
    IDS.tarotist,
    `set_tarotist_customer_block('${IDS.tarotistId}','${IDS.customerA}',true,'safety','후기와 무관한 합성 안전 사유',NULL)`,
  );
  expect(
    (
      await actorRpc(
        IDS.customerA,
        `save_booking_review('${completeBooking}',2,'차단 뒤 기존 후기 수정')`,
      )
    ).result.rating,
  ).toBe(2);
  const publicPage = (await actorRpc(IDS.customerA, `list_tarotist_reviews('${IDS.tarotistId}')`))
    .result;
  expect(publicPage.stats).toEqual({ count: 1, averageRating: 2 });
});

it("serializes review save versus deletion and removes the saved content from public aggregates", async () => {
  await actorRpc(IDS.tarotist, `complete_booking_consultation('${deleteReviewBooking}')`);
  await actorRpc(
    IDS.customerA,
    `save_booking_review('${deleteReviewBooking}',5,'삭제 전 합성 후기')`,
  );
  const save = fixture.connect(),
    remove = fixture.connect();
  await actorBegin(save, IDS.customerA);
  await actorBegin(remove, IDS.customerA);
  try {
    await save`SELECT save_booking_review(${deleteReviewBooking},4,'동시에 수정한 합성 후기')`;
    const pid = (await remove`SELECT pg_backend_pid() pid`)[0].pid;
    const deletion = remove`SELECT delete_booking_review(${deleteReviewBooking}) result`.then(
      (rows) => rows,
    );
    await waitForLock(pid);
    await save`COMMIT`;
    expect((await deletion)[0].result.deleted).toBe(true);
    await remove`COMMIT`;
  } finally {
    await save`ROLLBACK`;
    await remove`ROLLBACK`;
  }
  const saved = (
    await fixture.sql`SELECT rating,body,reply,deleted_at FROM private.consultation_reviews WHERE booking_id=${deleteReviewBooking}`
  )[0];
  expect(saved).toMatchObject({ rating: null, body: null, reply: null });
  expect(saved.deleted_at).toBeTruthy();
  const page = (await actorRpc(IDS.customerA, `list_tarotist_reviews('${IDS.tarotistId}')`)).result;
  expect(page.stats).toEqual({ count: 1, averageRating: 2 });
});

it("AI deletion first blocks a concurrent duplicate completion and permanently prevents regeneration", async () => {
  const requestId = "50000000-0000-4000-8000-000000000071",
    reading = await createReading(requestId);
  const remove = fixture.connect(),
    complete = fixture.connect();
  await actorBegin(remove, IDS.customerA);
  await actorBegin(complete, IDS.customerA);
  try {
    expect(
      (await remove`SELECT delete_own_tarot_reading(${reading.id}) result`)[0].result.deleted,
    ).toBe(true);
    const pid = (await complete`SELECT pg_backend_pid() pid`)[0].pid;
    const completion =
      complete`SELECT complete_tarot_request(${requestId},${hash},'합성 질문',${complete.json(cards)}::jsonb,'합성 해석') result`.then(
        () => "",
        (error) => String(error.message),
      );
    await waitForLock(pid);
    await remove`COMMIT`;
    expect(await completion).toMatch(/reading_deleted/);
    await complete`ROLLBACK`;
  } finally {
    await remove`ROLLBACK`;
    await complete`ROLLBACK`;
  }
  expect(
    (await actorRpc(IDS.customerA, `claim_tarot_request('${requestId}','${hash}')`)).result,
  ).toEqual({ status: "deleted" });
  expect(
    (await fixture.sql`SELECT count(*)::int n FROM tarot_readings WHERE id=${reading.id}`)[0].n,
  ).toBe(0);
});

it("AI duplicate completion first lets the waiting deletion remove content while retaining the request tombstone", async () => {
  const requestId = "50000000-0000-4000-8000-000000000072",
    reading = await createReading(requestId);
  const complete = fixture.connect(),
    remove = fixture.connect();
  await actorBegin(complete, IDS.customerA);
  await actorBegin(remove, IDS.customerA);
  try {
    expect(
      (
        await complete`SELECT complete_tarot_request(${requestId},${hash},'합성 질문',${complete.json(cards)}::jsonb,'합성 해석') result`
      )[0].result.id,
    ).toBe(reading.id);
    const pid = (await remove`SELECT pg_backend_pid() pid`)[0].pid;
    const deletion = remove`SELECT delete_own_tarot_reading(${reading.id}) result`.then(
      (rows) => rows,
    );
    await waitForLock(pid);
    await complete`COMMIT`;
    expect((await deletion)[0].result.deleted).toBe(true);
    await remove`COMMIT`;
  } finally {
    await complete`ROLLBACK`;
    await remove`ROLLBACK`;
  }
  expect(
    (await actorRpc(IDS.customerA, `claim_tarot_request('${requestId}','${hash}')`)).result,
  ).toEqual({ status: "deleted" });
  expect(
    (
      await fixture.sql`SELECT status,reading_id FROM private.tarot_requests WHERE request_id=${requestId}`
    )[0],
  ).toEqual({ status: "completed", reading_id: null });
  expect((await actorRpc(IDS.customerA, "list_own_tarot_history()")).result.items).toEqual([]);
});

it("adjustment requests remain separate from accepted payment facts even for a blocked customer", async () => {
  const requestId = "80000000-0000-4000-8000-000000000071";
  await actorRpc(IDS.customerA, `report_booking_deposit('${policyBooking}','합성 고객',NULL)`);
  const before = (
    await fixture.sql`SELECT price,paid_at,payment_status FROM bookings WHERE id=${policyBooking}`
  )[0];
  const first = (
    await actorRpc(
      IDS.customerA,
      `request_booking_adjustment('${policyBooking}','${requestId}',60,2,'합성 시간 및 인원 변경 문의')`,
    )
  ).result;
  expect(first).toMatchObject({
    old_amount: 50000,
    quoted_amount: 200000,
    state: "requested",
    payment_environment: "live",
  });
  expect(
    (
      await actorRpc(
        IDS.customerA,
        `request_booking_adjustment('${policyBooking}','${requestId}',60,2,'합성 시간 및 인원 변경 문의')`,
      )
    ).result.id,
  ).toBe(requestId);
  await expect(
    actorRpc(
      IDS.ops,
      `review_booking_adjustment('${requestId}','reviewed','열람자가 처리하려는 합성 시도')`,
    ),
  ).rejects.toThrow(/admin_required/);
  await actorRpc(
    IDS.admin,
    `review_booking_adjustment('${requestId}','reviewed','승인된 금액정책 필요 — 실제 정산 없음')`,
  );
  expect(
    (
      await fixture.sql`SELECT price,paid_at,payment_status FROM bookings WHERE id=${policyBooking}`
    )[0],
  ).toEqual(before);
});

it("an explicitly enabled synthetic admin override preserves sandbox payment facts and creates one reconciliation audit", async () => {
  // This policy activation exists only inside this disposable local fixture.
  // The migration's operational default remains disabled/unapproved.
  await fixture.sql`INSERT INTO public.role_permissions(role,permission) VALUES('admin','booking.cancel.override')`;
  await fixture.sql`UPDATE private.booking_override_policy SET enabled=true,policy_version='synthetic-integrated-v1',allowed_reasons=ARRAY['synthetic_safety']`;
  try {
    const before = (
      await fixture.sql`SELECT price,paid_at,payment_status,refund_amount,refunded_at FROM bookings WHERE id=${sandboxBooking}`
    )[0];
    const requestId = "80000000-0000-4000-8000-000000000072";
    const sql = `override_cancel_booking('${sandboxBooking}','${requestId}',50000,'synthetic_safety','합성 안전 검증을 위한 관리자 예외 취소',true)`;
    for (const actor of [IDS.customerA, IDS.customerB, IDS.tarotist, IDS.ops])
      await expect(actorRpc(actor, sql)).rejects.toThrow(/override_permission_required/);
    const first = (await actorRpc(IDS.admin, sql)).result;
    expect(first).toMatchObject({
      status: "cancelled",
      refundState: "review_required",
      moneyMoved: false,
    });
    expect((await actorRpc(IDS.admin, sql)).result).toEqual(first);
    expect(
      (
        await fixture.sql`SELECT price,paid_at,payment_status,refund_amount,refunded_at FROM bookings WHERE id=${sandboxBooking}`
      )[0],
    ).toEqual(before);
    expect(
      (
        await fixture.sql`SELECT exception_code FROM payment_sandbox_orders WHERE booking_id=${sandboxBooking}`
      )[0].exception_code,
    ).toBe("booking_cancelled_review");
    expect(
      (
        await fixture.sql`SELECT count(*)::int n FROM payment_sandbox_audit a JOIN payment_sandbox_orders o USING(order_id) WHERE o.booking_id=${sandboxBooking} AND a.action='override_cancelled_refund_review'`
      )[0].n,
    ).toBe(1);
    expect(
      (
        await fixture.sql`SELECT count(*)::int n FROM private.booking_policy_audit WHERE id=${requestId}`
      )[0].n,
    ).toBe(1);
  } finally {
    await fixture.sql`UPDATE private.booking_override_policy SET enabled=false,policy_version='unapproved',allowed_reasons='{}'`;
    await fixture.sql`DELETE FROM public.role_permissions WHERE role='admin' AND permission='booking.cancel.override'`;
  }
});
