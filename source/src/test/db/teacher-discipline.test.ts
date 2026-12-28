// @vitest-environment node
import { randomUUID } from "node:crypto";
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
const f = createDisciplineFixture("base");
const { queue, room, exec, lease } = f;
const reason = "실시간 상담 요청 미응답이 확인되었습니다.";
const list = (who: string) => exec(who, `teacher_discipline('${who}','${C}')`);
function change(
  action: string,
  revision = 0,
  options: {
    user?: string;
    owner?: string;
    reason?: string;
    days?: number | null;
    nonce?: string;
  } = {},
) {
  const {
    user = D,
    owner = T,
    reason: message = reason,
    days = action === "suspend" ? 1 : null,
    nonce = randomUUID(),
  } = options;
  return exec(
    user,
    `teacher_discipline('${user}','${C}',${quote(action)},${quote(message)},${quote(days)},${revision},'${nonce}','${owner}')`,
  );
}

it("requires a real administrator for every change and denies direct writes and the old entry point", async () => {
  await expect(asUser(f.db, null, `SELECT teacher_discipline('${D}','${C}')`)).rejects.toThrow(
    /permission/,
  );
  for (const user of [A, B, O, X, T]) {
    await expect(change("warn", 0, { user })).rejects.toThrow(/AUTH/);
    await expect(change("suspend", 0, { user })).rejects.toThrow(/AUTH/);
    await expect(change("lift", 0, { user })).rejects.toThrow(/AUTH/);
    await expect(exec(user, `teacher_discipline('${D}','${C}')`)).rejects.toThrow(/AUTH/);
    if (user !== T) await expect(list(user)).rejects.toThrow(/AUTH/);
  }
  for (const user of [T, D]) {
    await expect(
      exec(user, `private.instant_consult_base('${T}','open','${C}',NULL,'${lease}',30000)`),
    ).rejects.toThrow(/permission/);
    await expect(
      asUser(f.db, user, "DELETE FROM private.teacher_discipline_events"),
    ).rejects.toThrow(/permission/);
    await expect(
      asUser(f.db, user, "SELECT * FROM private.teacher_discipline_events"),
    ).rejects.toThrow(/permission/);
  }
  expect(await list(D)).toMatchObject({
    actorId: D,
    counselorId: C,
    ownerId: T,
    revision: 0,
    activeUntil: null,
    events: [],
  });
});

it("records a warning only once, notifies the owner only, and leaves intake open", async () => {
  const nonce = randomUUID();
  const first = await change("warn", 0, { nonce });
  expect(first).toMatchObject({
    revision: 1,
    activeUntil: null,
    events: [{ actorId: D, action: "warn", reason, until: null }],
  });
  expect(await change("warn", 0, { nonce })).toEqual(first);
  await expect(change("warn", 0, { nonce, reason: "다른 경고 사유입니다." })).rejects.toThrow(
    /CHANGED/,
  );
  await expect(change("warn", 0)).rejects.toThrow(/CHANGED/);
  expect(await list(T)).toMatchObject({ events: [{ actorId: null, action: "warn", reason }] });
  expect(await queue(T, "desk")).toMatchObject({
    offers: [{ online: true }],
    discipline: { activeUntil: null, latest: { action: "warn", reason } },
  });
  expect(JSON.stringify(await queue(T, "desk"))).not.toContain(D);
  expect(await queue(A, "list")).not.toHaveProperty("discipline");
  expect(
    (
      await f.db.query(
        "SELECT user_id FROM public.notifications WHERE event_key LIKE 'consult:discipline:%'",
      )
    ).rows,
  ).toEqual([{ user_id: T }]);
});

it("rejects missing or malformed approvals, duplicate suspensions, stale owner and stale release", async () => {
  await expect(exec(D, `teacher_discipline('${D}','${C}','warn')`)).rejects.toThrow(/INVALID/);
  for (const days of [0, -1, 31, null])
    await expect(change("suspend", 0, { days })).rejects.toThrow(/INVALID/);
  for (const message of ["", " 짧음  ", "가    나", "\n\t      \n", "가".repeat(301)])
    await expect(change("warn", 0, { reason: message })).rejects.toThrow(/INVALID/);
  await expect(change("warn", 0, { days: 3 })).rejects.toThrow(/INVALID/);
  await expect(change("warn", 0, { owner: D })).rejects.toThrow(/INVALID/);
  await expect(change("suspend", 0, { owner: X })).rejects.toThrow(/CHANGED/);
  await expect(change("lift")).rejects.toThrow(/CHANGED/);
  await change("suspend", 0, { days: 30 });
  await expect(change("suspend", 1)).rejects.toThrow(/CHANGED/);
  await expect(change("warn", 1)).rejects.toThrow(/CHANGED/);
  await expect(change("lift", 0)).rejects.toThrow(/CHANGED/);
  expect(await list(D)).toMatchObject({ revision: 1 });
});

it("stops intake, releases all waiting customers with a neutral notice, and keeps accepted appointments", async () => {
  const req = randomUUID();
  await queue(A, "request", req);
  await queue(B, "request", randomUUID());
  await queue(X, "request", randomUUID());
  const bid = (await queue(T, "accept", req)).items.find((item) => item.id === req)!.bookingId;
  const until = (await change("suspend")).activeUntil;
  expect(typeof until).toBe("string");
  expect(await queue(T, "desk")).toMatchObject({
    offers: [{ online: false, waiting: 0 }],
    discipline: { activeUntil: until, latest: { action: "suspend", reason, until } },
  });
  for (const user of [B, X]) {
    const snapshot = await queue(user, "list");
    expect(snapshot).toMatchObject({ offers: [], items: [{ state: "declined" }] });
    expect(JSON.stringify(snapshot)).not.toContain(reason);
    const notices = (
      await f.db.query<{ body: string }>(
        "SELECT body FROM public.notifications WHERE user_id=$1 AND event_key LIKE 'consult:intake-closed:%'",
        [user],
      )
    ).rows;
    expect(notices).toHaveLength(1);
    expect(notices[0].body).toContain("결제 없이");
    expect(notices[0].body).not.toContain(reason);
  }
  await expect(queue(T, "open")).rejects.toThrow(/SUSPENDED/);
  expect((await queue(T, "pulse")).offers[0].online).toBe(false);
  await expect(queue(B, "request", randomUUID())).rejects.toThrow(/UNAVAILABLE/);
  expect(await queue(A, "list")).toMatchObject({
    items: [{ state: "pending_payment", bookingId: bid }],
  });
  await exec(A, `report_booking_deposit('${bid}','합성손님')`);
  expect(await room(T, bid, "join")).toMatchObject({ stage: "waiting" });
  expect(await room(A, bid, "join")).toMatchObject({ stage: "active" });
  expect(await room(T, bid, "finish")).toMatchObject({ stage: "ended" });
});

it("records expired tickets separately and requires a fresh open after a manual lift", async () => {
  await queue(A, "request", randomUUID());
  await f.db.exec(
    "UPDATE private.instant_requests SET expires_at=clock_timestamp()-interval '1 second'",
  );
  const nonce = randomUUID();
  await change("suspend", 0, { nonce });
  expect((await queue(A, "list")).items[0].state).toBe("expired");
  const lifted = await change("lift", 1, { reason: "확인 후 조기 해제합니다." });
  expect(lifted).toMatchObject({
    revision: 2,
    activeUntil: null,
    events: [{ action: "lift" }, { action: "suspend" }],
  });
  expect(await change("suspend", 0, { nonce })).toEqual(lifted);
  expect((await queue(T, "desk")).offers[0].online).toBe(false);
  expect((await queue(T, "open")).offers[0].online).toBe(true);
  expect(
    (await queue(A, "request", randomUUID())).items.some((row) => row.state === "queued"),
  ).toBe(true);
});

it("expires by wall clock without a scheduler and does not transfer notices on profile reassignment", async () => {
  await change("suspend");
  await f.db.exec(
    "UPDATE private.teacher_discipline_events SET created_at=created_at-interval '2 days',until_at=until_at-interval '2 days'",
  );
  expect((await list(T)).activeUntil).toBeNull();
  expect((await queue(T, "open")).offers[0].online).toBe(true);
  await f.db.exec(`UPDATE public.tarotists SET user_id='${B}' WHERE id='${C}'`);
  try {
    await expect(change("suspend", 1)).rejects.toThrow(/CHANGED/);
    await expect(list(T)).rejects.toThrow(/AUTH/);
    expect(await list(B)).toMatchObject({ ownerId: B, events: [], activeUntil: null });
    expect(await queue(B, "desk")).toMatchObject({
      discipline: { latest: null, activeUntil: null },
    });
  } finally {
    await f.db.exec(`UPDATE public.tarotists SET user_id='${T}' WHERE id='${C}'`);
  }
});

it("shows the teacher's active customer inquiry blocks only to admins and keeps booking controls separate", async () => {
  const r = randomUUID();
  await f.db.exec(
    `INSERT INTO private.inquiry_rooms(id,customer_id,counselor_id,counselor_user_id) VALUES('${r}','${A}','${C}','${T}')`,
  );
  await exec(T, `restrict_inquiry_peer('${r}',true,'발신 제한 사유',0)`);
  await exec(A, `restrict_inquiry_peer('${r}',true,'손님 개인 사유',0)`);
  expect(await list(D)).toMatchObject({
    inquiryBlockCount: 1,
    inquiryBlocks: [{ customerId: A, reason: "발신 제한 사유" }],
  });
  expect(JSON.stringify(await list(D))).not.toContain("손님 개인 사유");
  expect(await list(T)).toMatchObject({ inquiryBlockCount: 0, inquiryBlocks: [] });
  await seedBooking(f.db);
  await exec(
    T,
    `set_tarotist_customer_block('${C}','${A}',true,'safety','신규 예약 차단 사유',NULL)`,
  );
  expect(await exec(D, `list_tarotist_customer_blocks('${C}')`)).toMatchObject({
    blocks: [{ customer_id: A, is_active: true, revision: 1 }],
  });
  await expect(queue(A, "request", randomUUID())).rejects.toThrow(/UNAVAILABLE/);
  await exec(D, `set_tarotist_customer_block('${C}','${A}',false,'safety','확인 후 해제합니다',1)`);
  expect(await list(D)).toMatchObject({ inquiryBlockCount: 1 });
  expect((await queue(A, "request", randomUUID())).items[0].state).toBe("queued");
  await exec(T, `restrict_inquiry_peer('${r}',false,'확인 완료',1)`);
  expect(await list(D)).toMatchObject({ inquiryBlockCount: 0, inquiryBlocks: [] });
});
