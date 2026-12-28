// @vitest-environment node
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { it, expect } from "vitest";
import { quote, createDisciplineFixture } from "./discipline-fixture";
import { asUser, IDS, seedBooking } from "./booking-db";
const {
  customerA: A,
  customerB: B,
  tarotist: T,
  tarotistId: C,
  unrelatedTarotist: X,
  admin: D,
  ops: O,
} = IDS;
const f = createDisciplineFixture("full");
const { queue, room, exec, lease } = f;
const E = IDS.otherTarotistId;
const note = "내부 검토 기록입니다.";
const reason = "실시간 상담 신청 규칙을 확인해 주세요.";
const directory = (filter = "teachers", search = "", offset = 0) =>
  exec(D, `consult_directory('${D}',${quote(filter)},${quote(search)},${offset})`);
function change(
  action: string,
  revision = 0,
  options: {
    user?: string;
    customer?: string;
    days?: number | null;
    message?: string;
    nonce?: string;
  } = {},
) {
  const {
    user = D,
    customer = A,
    days = action === "suspend" ? 2 : null,
    message = reason,
    nonce = randomUUID(),
  } = options;
  return exec(
    user,
    `customer_discipline('${user}','${customer}',${quote(action)},${quote(message)},${quote(days)},${revision},'${nonce}')`,
  );
}
const teacher = (action: string, revision = 0) =>
  exec(
    D,
    `teacher_discipline('${D}','${C}',${quote(action)},'선생님 조치 사유입니다.',${action === "suspend" ? 1 : "null"},${revision},'${randomUUID()}','${T}')`,
  );
async function restrictInquiry() {
  const id = randomUUID();
  await f.db.exec(
    `INSERT INTO private.inquiry_rooms(id,customer_id,counselor_id,counselor_user_id) VALUES('${id}','${A}','${C}','${T}')`,
  );
  await exec(T, `restrict_inquiry_peer('${id}',true,'${note}',0)`);
  return id;
}
it("verifies app role grants on the installed consultation RPCs and private helpers", async () => {
  const sql = readFileSync("scripts/verify-admin-rpc-permissions.sql", "utf8");
  const start = sql.indexOf("-- Consultation permissions.");
  expect(start).toBeGreaterThan(0);
  await f.db.exec("BEGIN;" + sql.slice(start));
});
it("checks authenticated admin identity on the directory and decisions and denies access to private helpers", async () => {
  for (const who of [A, B, T, O, X]) {
    await expect(exec(who, `consult_directory('${who}')`)).rejects.toThrow(/AUTH/);
    await expect(exec(who, `consult_directory('${D}')`)).rejects.toThrow(/AUTH/);
    await expect(exec(who, `customer_discipline('${D}','${A}')`)).rejects.toThrow(/AUTH/);
    for (const action of ["list", "warn", "suspend", "lift"])
      await expect(change(action, 0, { user: who })).rejects.toThrow(/AUTH/);
  }
  await expect(asUser(f.db, null, `SELECT customer_discipline('${D}','${A}')`)).rejects.toThrow(
    /permission/,
  );
  for (const who of [T, A, D]) {
    await expect(asUser(f.db, who, "SELECT * FROM private.review_blocks")).rejects.toThrow(
      /permission/,
    );
    await expect(
      asUser(f.db, who, "SELECT * FROM private.customer_discipline_events"),
    ).rejects.toThrow(/permission/);
    for (const suffix of ["base", "staff"])
      await expect(
        exec(
          who,
          `private.instant_consult_${suffix}('${who}','open','${C}',NULL,'${lease}',30000)`,
        ),
      ).rejects.toThrow(/permission/);
  }
  await expect(directory("unrecognized")).rejects.toThrow(/INVALID/);
  await expect(directory("customers", "", -1)).rejects.toThrow(/INVALID/);
  await expect(directory("teachers", "나".repeat(81))).rejects.toThrow(/INVALID/);
});

it("aggregates booking and teacher-originated inquiry restrictions without disclosing internal notes in search", async () => {
  expect(await directory("blocked")).toMatchObject({ items: [], hasMore: false });
  const roomId = await restrictInquiry();
  await exec(A, `restrict_inquiry_peer('${roomId}',true,'고객 본인의 안전 선택',0)`);
  await seedBooking(f.db);
  await exec(T, `set_tarotist_customer_block('${C}','${A}',true,'safety','예약 차단 사유',NULL)`);
  const blocked = await directory("blocked");
  expect(blocked).toMatchObject({
    actorId: D,
    items: [{ id: C, ownerId: T, bookingBlocks: 1, inquiryBlocks: 1 }],
  });
  expect(JSON.stringify(blocked)).not.toContain(note);
  expect(await directory("customers")).toMatchObject({
    items: [{ id: A, bookingBlocks: 1, inquiryBlocks: 1 }],
  });
  expect(await directory("teachers", "상담사 a")).toMatchObject({ items: [{ id: C }] });
  expect(await directory("teachers", E)).toMatchObject({ items: [{ id: E }] });
  expect(await directory("teachers", "%")).toMatchObject({ items: [] });
  expect(await directory("teachers", "_")).toMatchObject({ items: [] });
  expect(await directory("teachers", "", 2)).toMatchObject({ items: [] });
  const event = await change("list");
  expect(event).toMatchObject({ customerId: A, activeUntil: null, events: [], revision: 0 });
  expect(event.sources).toHaveLength(2);
  expect(event.sources).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ channel: "inquiry", note }),
      expect.objectContaining({ channel: "booking", category: "safety" }),
    ]),
  );
  expect(JSON.stringify(event)).not.toContain("고객 본인의 안전 선택");
  expect(await queue(A, "list", null, null)).not.toHaveProperty("discipline");
});

it("requires evidence and a valid explicit decision and handles lost response retries without duplicate notifications", async () => {
  await expect(change("warn")).rejects.toThrow(/CHANGED/);
  await expect(change("suspend")).rejects.toThrow(/CHANGED/);
  await restrictInquiry();
  await expect(change("suspend", 0, { customer: B })).rejects.toThrow(/CHANGED/);
  for (const days of [null, -1, 0, 31])
    await expect(change("suspend", 0, { days })).rejects.toThrow(/INVALID/);
  for (const message of ["짧아", "가".repeat(301), "\n\t\r\t\n\t"])
    await expect(change("warn", 0, { message })).rejects.toThrow(/INVALID/);
  await expect(change("warn", 0, { days: 1 })).rejects.toThrow(/INVALID/);
  await expect(change("lift")).rejects.toThrow(/CHANGED/);
  const nonce = randomUUID();
  const warning = await change("warn", 0, { nonce });
  expect(warning).toMatchObject({ revision: 1, events: [{ action: "warn", actorId: D, reason }] });
  expect(await change("warn", 0, { nonce })).toEqual(warning);
  await expect(change("warn", 0, { nonce, message: "다른 판단을 전달합니다." })).rejects.toThrow(
    /CHANGED/,
  );
  await expect(change("suspend", 0)).rejects.toThrow(/CHANGED/);
  const observed = await queue(A, "list");
  expect(observed).toMatchObject({
    discipline: { activeUntil: null, latest: { action: "warn", reason } },
  });
  expect(JSON.stringify(observed)).not.toContain(note);
  expect(JSON.stringify(observed)).not.toContain(D);
  expect(await queue(B, "list")).not.toHaveProperty("discipline");
  expect(await queue(A, "request", randomUUID())).toMatchObject({ items: [{ state: "queued" }] });
  expect(
    (
      await f.db.query(
        "SELECT user_id FROM public.notifications WHERE event_key LIKE 'consult:customer-action:%'",
      )
    ).rows,
  ).toEqual([{ user_id: A }]);
});

it("blocks only new instant requests across profiles while a sanction is active, keeping old requests and appeals available", async () => {
  const roomId = await restrictInquiry();
  const id = randomUUID();
  await queue(A, "request", id);
  await queue(X, "open", null, E);
  const decision = await change("suspend");
  expect(typeof decision.activeUntil).toBe("string");
  expect(await queue(A, "request", id)).toMatchObject({
    items: [{ id, state: "queued" }],
    discipline: { activeUntil: decision.activeUntil, latest: { action: "suspend", reason } },
  });
  expect(await queue(A, "withdraw", id)).toMatchObject({ items: [{ state: "withdrawn" }] });
  for (const c of [C, E])
    await expect(queue(A, "request", randomUUID(), c)).rejects.toThrow(/CUSTOMER_SUSPENDED/);
  expect(await queue(B, "request", randomUUID())).toMatchObject({ items: [{ state: "queued" }] });
  await seedBooking(f.db);
  await expect(change("suspend", 1)).rejects.toThrow(/CHANGED/);
  await expect(change("warn", 1)).rejects.toThrow(/CHANGED/);
  await exec(T, `restrict_inquiry_peer('${roomId}',false,'오류 확인 후 해제',1)`);
  expect(await directory("blocked")).toMatchObject({ items: [] });
  expect(await directory("customers")).toMatchObject({
    items: [{ id: A, inquiryBlocks: 0, activeUntil: decision.activeUntil }],
  });
  expect(await change("lift", 1)).toMatchObject({ activeUntil: null, revision: 2, sources: [] });
  await expect(change("warn", 2)).rejects.toThrow(/CHANGED/);
  expect(await queue(A, "request", randomUUID(), E)).toMatchObject({
    discipline: { activeUntil: null, latest: { action: "lift" } },
  });
});

it("keeps already accepted and paid sessions reachable through both final wrappers and separates missed cases from forced closures", async () => {
  await restrictInquiry();
  const request = randomUUID();
  await queue(A, "request", request);
  await queue(B, "request", randomUUID());
  const booking = (await queue(T, "accept", request)).items.find(
    (x) => x.id === request,
  )!.bookingId;
  await exec(A, `report_booking_deposit('${booking}','합성손님')`);
  await change("suspend");
  const decision = await teacher("suspend");
  expect(await directory("restricted")).toMatchObject({
    items: [{ id: C, activeUntil: decision.activeUntil }],
  });
  expect(await queue(T, "desk")).toMatchObject({
    offers: [{ online: false, waiting: 0 }],
    discipline: {
      activeUntil: decision.activeUntil,
      latest: { reason: "선생님 조치 사유입니다." },
    },
  });
  await expect(queue(T, "open")).rejects.toThrow(/SUSPENDED/);
  expect(await queue(A, "list")).toMatchObject({
    items: [{ state: "confirmed", bookingId: booking }],
    discipline: { latest: { reason } },
  });
  expect(await queue(B, "list")).toMatchObject({ items: [{ state: "declined" }] });
  expect(await exec(D, `consult_misses('${D}')`)).toMatchObject({ items: [] });
  expect(await room(A, booking, "join")).toMatchObject({ stage: "waiting" });
  expect(await room(T, booking, "join")).toMatchObject({ stage: "active" });
  expect(await room(T, booking, "finish")).toMatchObject({ stage: "ended" });
  await teacher("lift", 1);
  expect(await directory("restricted")).toMatchObject({ items: [] });
  expect((await queue(T, "open")).offers[0].online).toBe(true);
});
it("expires existing application restrictions on the server clock without deleting the audit trail", async () => {
  await restrictInquiry();
  await change("suspend");
  await f.db.exec(
    "UPDATE private.customer_discipline_events SET created_at=created_at-interval '3 days',until_at=until_at-interval '3 days'",
  );
  expect(await change("list")).toMatchObject({
    activeUntil: null,
    revision: 1,
    events: [{ action: "suspend" }],
  });
  expect(await queue(A, "request", randomUUID())).toMatchObject({
    items: [{ state: "queued" }],
    discipline: { activeUntil: null },
  });
});
