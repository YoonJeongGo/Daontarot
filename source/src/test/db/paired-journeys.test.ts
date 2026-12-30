// @vitest-environment node
// DAON_PAIRED_REPORT=../../paired.json bun run test src/test/db/paired-journeys.test.ts
// One in-memory PostgreSQL instance. Each journey rolls back, including simulated times.
// Simulates deposit reporting and separate administrative bank reconciliation, not external payment, browser, or media transport.
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { afterAll, beforeAll, expect, it } from "vitest";
import { IDS, migrationSql } from "./booking-db";
import { createDisciplineFixture, quote } from "./discipline-fixture";

const {
  customerA: A,
  customerB: B,
  tarotist: T,
  tarotistId: C,
  admin: D,
  ops: O,
  unrelatedTarotist: X,
} = IDS;
const f = createDisciplineFixture("full");
beforeAll(async () => {
  for (const file of [
    "20261230010000_cash_review.sql",
    "20261230020000_time_protection.sql",
    "20261230030000_voice_samples.sql",
  ])
    await f.db.exec(migrationSql(file));
});
const roles: Record<string, string> = {
  [A]: "고객",
  [T]: "선생님",
  [B]: "다른 고객",
  [X]: "다른 선생님",
  [D]: "관리자",
  [O]: "운영 조회자",
};
const parties = [A, T],
  peer = (user: string) => (user === A ? T : A);
const modes = ["예약", "실시간"] as const;
type Mode = (typeof modes)[number];
type Result = {
  id: string;
  feature: string;
  scenario: string;
  expected: string;
  actual: string;
  passed: boolean;
};
const results: Result[] = [];
const labels: Record<string, string> = {
  pending_payment: "결제 대기",
  confirmed: "예약 확정",
  cancelled: "취소",
  queued: "접수 대기",
  declined: "거절",
  withdrawn: "철회",
  expired: "기한 만료",
  unpaid: "결제 전",
  active: "진행 중",
  ended: "종료",
  paid: "결제 완료",
  refunded: "환불 완료",
  open: "검토 대기",
  closed: "검토 종결",
  refund_pending: "환불 예정",
};
const db = (sql: string) => f.db.exec(sql);
async function attempt(
  feature: string,
  scenario: string,
  expected: string,
  run: () => Promise<string>,
) {
  const id = "D" + String(results.length + 1).padStart(3, "0");
  await db("BEGIN");
  try {
    const actual = await run();
    results.push({ id, feature, scenario, expected, actual, passed: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    results.push({
      id,
      feature,
      scenario,
      expected,
      actual: "검증 실패 " + message.slice(0, 400),
      passed: false,
    });
  } finally {
    await db("ROLLBACK");
  }
}
function group(name: string, n: number, run: () => Promise<void>) {
  it(
    name,
    async () => {
      const start = results.length;
      await run();
      const rows = results.slice(start);
      expect(rows).toHaveLength(n);
      expect(new Set(rows.map((row) => row.scenario)).size).toBe(n);
      expect(rows.filter((row) => !row.passed).slice(0, 2)).toEqual([]);
    },
    120000,
  );
}
afterAll(() => {
  const path = process.env.DAON_PAIRED_REPORT;
  if (path && results.length === 600) writeFileSync(path, JSON.stringify(results, null, 2));
});
// Scope the JWT and authenticated role to a single statement. Recover expected
// validation errors at a savepoint so the same journey can continue as the peer.
async function as<R = Record<string, unknown>>(user: string, sql: string): Promise<R> {
  await db(
    `SAVEPOINT actor; SET LOCAL ROLE authenticated; SET LOCAL "request.jwt.claim.sub"='${user}'`,
  );
  try {
    const { rows } = await f.db.query<R>(sql);
    await db('RESET ROLE; RESET "request.jwt.claim.sub"; RELEASE SAVEPOINT actor');
    return rows[0];
  } catch (error) {
    await db("ROLLBACK TO SAVEPOINT actor; RELEASE SAVEPOINT actor");
    throw error;
  }
}
async function rpc<R = Record<string, unknown>>(u: string, call: string) {
  return (await as<{ v: R }>(u, "SELECT " + call + " AS v")).v;
}
type State = {
  offers: { waiting: number; online: boolean }[];
  items: { id: string; bookingId: string; state: string; position: number }[];
};
const queue = (u: string, cmd: string, id?: string) =>
  rpc<State>(u, `instant_consult('${u}','${cmd}','${C}',${quote(id)},'${f.lease}',30000)`);
const room = (
  u: string,
  b: string,
  cmd = "read",
  body?: string,
  key: string = randomUUID(),
  after = 0,
  seen = 0,
) =>
  rpc<{ stage: string; messages: unknown[]; peerSeen: number }>(
    u,
    `consult_room('${u}','${b}','${cmd}',${quote(body)},'${key}',${after},${seen})`,
  );
const reserve = (user: string, time = "12:00", party = 1) =>
  as<{ id: string; price: number }>(
    user,
    `INSERT INTO bookings(user_id,tarotist_id,booking_date,booking_time,party_size,duration_min,price,contact_phone)
 VALUES('${user}','${C}','2099-01-05','${time}',${party},30,${party * 30000},'010-0000-0000') RETURNING id,price`,
  );
const pay = async (u: string, b: string) => {
  const report = await as(u, `SELECT * FROM report_booking_deposit('${b}','합성 고객')`);
  expect(report).toMatchObject({
    status: "pending_payment",
    paid_at: null,
    payment_status: "unpaid",
  });
  const { price } = await as(D, `SELECT price FROM bookings WHERE id='${b}'`);
  await rpc(D, `review_cash_booking('${D}','${b}','verify',${price},'IN-${b}',true)`);
  return as(u, `SELECT status,payment_status FROM bookings WHERE id='${b}'`);
};
const cancel = (u: string, b: string) => as(u, `SELECT * FROM cancel_booking('${b}')`);
const block = (u: string) =>
  rpc(T, `set_tarotist_customer_block('${C}','${u}',true,'safety','테스트 신규 예약 제한',NULL)`);
const expire = () => db("UPDATE private.consult_sessions SET ends_at=now()-interval '1 minute'");
async function book(mode: Mode, paid = true) {
  const id = randomUUID();
  let bid: string;
  if (mode === "실시간") {
    await queue(A, "request", id);
    bid = (await queue(T, "accept", id)).items[0].bookingId;
    expect((await queue(A, "list")).items[0]).toMatchObject({
      id,
      bookingId: bid,
      state: "pending_payment",
    });
  } else bid = (await reserve(A)).id;
  if (paid) expect(await pay(A, bid)).toMatchObject({ status: "confirmed" });
  return { bid, id };
}
async function openRoom(mode: Mode, first = A) {
  const { bid } = await book(mode);
  if (mode === "예약") {
    expect(await room(A, bid, "join")).toMatchObject({ stage: "upcoming", joined: false });
    // Move just the fixture clock for this existing paid row, restoring triggers
    // before either participant calls the room API.
    await db(`ALTER TABLE bookings DISABLE TRIGGER USER;
   WITH span AS (SELECT (now() AT TIME ZONE 'Asia/Seoul') - interval '2 minutes' AS t)
   UPDATE bookings SET booking_date=t::date,booking_time=t::time FROM span WHERE id='${bid}';
   ALTER TABLE bookings ENABLE TRIGGER USER`);
  }
  expect(await room(first, bid, "join")).toMatchObject({
    stage: "waiting",
    joined: true,
    peerJoined: false,
  });
  expect(await room(peer(first), bid, "join")).toMatchObject({
    stage: "active",
    peerJoined: true,
    mode: mode === "예약" ? "scheduled" : "instant",
  });
  return bid;
}

group("예약 시간과 취소", 120, async () => {
  for (const status of ["결제 대기", "결제 완료", "취소 완료"])
    for (const policy of [
      "기본 영업",
      "전일 휴무",
      "11시 30분부터 1시간 휴식",
      "기존 고객의 신규 예약 차단",
    ])
      for (const time of ["09:00", "11:30", "12:00", "12:30", "17:30"])
        for (const n of [1, 6]) {
          const conflict = time === "12:00" && status !== "취소 완료";
          const off =
            policy === "전일 휴무" ||
            (policy.includes("휴식") && ["11:30", "12:00"].includes(time));
          const blocked = policy === "기존 고객의 신규 예약 차단";
          const denied = conflict || off || blocked;
          await attempt(
            "예약 시간과 취소",
            `12시 선예약 ${status} · ${policy} · 다른 고객 ${time} ${n}인 신청`,
            denied
              ? "신규 예약 거절, 기존 내역 유지"
              : `양측에 ${n * 30000}원 예약 확정 후 취소와 전액 환불 예정 반영`,
            async () => {
              const old = (await reserve(A)).id;
              if (status !== "결제 대기") await pay(A, old);
              if (status === "취소 완료") await cancel(A, old);
              if (blocked) {
                const prior = await reserve(B, "15:00");
                await pay(B, prior.id);
                await block(B);
                expect(await room(B, prior.id)).toMatchObject({ stage: "upcoming" });
              } else if (policy !== "기본 영업")
                await rpc(
                  T,
                  `save_tarotist_schedule_exception('${randomUUID()}','${C}','2099-01-05',${policy === "전일 휴무" ? "'closed',NULL,NULL" : "'blocked','11:30','12:30'"},30,'합성 휴무 사유',NULL)`,
                );
              let observation: string;
              if (denied) {
                await expect(reserve(B, time, n)).rejects.toThrow(
                  /신규 예약|outside active|no longer available|exclusion/,
                );
                const kept = await as<{ n: number }>(T, "SELECT count(*)::int AS n FROM bookings");
                expect(kept.n).toBe(blocked ? 2 : 1);
                observation = `신청 거절, 기존 예약 내역 ${kept.n}건 보존`;
              } else {
                const b = await reserve(B, time, n);
                expect(b.price).toBe(n * 30000);
                expect(await pay(B, b.id)).toMatchObject({ status: "confirmed" });
                expect(await room(T, b.id)).toMatchObject({ stage: "upcoming" });
                const cancellation = await cancel(B, b.id);
                expect(cancellation).toMatchObject({
                  refund_amount: n * 30000,
                  refund_policy_applied: "full",
                });
                const view = await room(T, b.id);
                expect(view).toMatchObject({ stage: "cancelled" });
                observation = `선생님 조회 결과 ${labels[view.stage]}, 고객 환불 예정액 ${cancellation.refund_amount}원`;
              }
              const prior = await as<{ status: string }>(
                A,
                `SELECT status FROM bookings WHERE id='${old}'`,
              );
              expect(prior).toEqual({
                status:
                  status === "결제 대기"
                    ? "pending_payment"
                    : status === "결제 완료"
                      ? "confirmed"
                      : "cancelled",
              });
              return `${observation} · 선예약 ${labels[prior.status]}`;
            },
          );
        }
});

group("상담 대화와 종료", 128, async () => {
  for (const mode of modes)
    for (const first of parties)
      for (const from of parties)
        for (const finish of ["선생님 종료", "시간 만료"])
          for (const event of [
            "전송 재시도",
            "같은 전송 번호로 수정",
            "공백만 입력",
            "2000자 전송",
            "2001자 초과",
            "이모지·줄바꿈",
            "상대와 같은 전송 번호",
            "고객의 종료 시도",
          ]) {
            await attempt(
              "상담 대화와 종료",
              `${mode} · ${roles[first]} 먼저 입장 · ${roles[from]} 먼저 전송 · ${event} · ${finish}`,
              "두 사람의 대화 2건과 읽음 표시 유지, 종료 후 추가 전송 거절",
              async () => {
                const b = await openRoom(mode, first),
                  to = peer(from),
                  nonce = randomUUID();
                const body =
                  event === "2000자 전송"
                    ? "가".repeat(2000)
                    : event === "이모지·줄바꿈"
                      ? "안녕하세요 🌙\n상담 부탁드려요"
                      : "안녕하세요";
                if (event === "공백만 입력" || event === "2001자 초과")
                  await expect(
                    room(from, b, "send", event === "공백만 입력" ? "  \t" : "가".repeat(2001)),
                  ).rejects.toThrow(/INVALID/);
                const send = () => room(from, b, "send", body, nonce);
                expect(await send()).toMatchObject({ messages: [{ mine: true, body, seq: 1 }] });
                if (event === "전송 재시도")
                  expect(await send()).toMatchObject({ messages: [{ seq: 1 }] });
                if (event === "같은 전송 번호로 수정")
                  await expect(room(from, b, "send", "바뀐 본문", nonce)).rejects.toThrow(/NONCE/);
                if (event === "고객의 종료 시도")
                  await expect(room(A, b, "finish")).rejects.toThrow(/AUTH/);
                expect(await room(to, b)).toMatchObject({ messages: [{ mine: false, body }] });
                await room(
                  to,
                  b,
                  "send",
                  "답장",
                  event === "상대와 같은 전송 번호" ? nonce : randomUUID(),
                  0,
                  1,
                );
                expect(await room(from, b, "read", undefined, randomUUID(), 1, 2)).toMatchObject({
                  peerSeen: 1,
                  messages: [{ seq: 2, mine: false, body: "답장" }],
                });
                if (finish === "시간 만료") await expire();
                else await room(T, b, "finish");
                const last = await room(to, b);
                expect(last).toMatchObject({
                  stage: "ended",
                  peerSeen: 2,
                  messages: [{ body }, { body: "답장" }],
                });
                expect(await room(from, b)).toMatchObject({ stage: "ended" });
                await expect(room(from, b, "send", "종료 후")).rejects.toThrow(/INACTIVE/);
                return `${labels[last.stage]}, 대화 ${last.messages.length}건, ${last.peerSeen}번째까지 읽음, 이후 전송 거절`;
              },
            );
          }
});

group("음성·영상 통화 신호", 96, async () => {
  const flows = [
    "수신 거절",
    "발신 취소",
    "자기 초대 수락 시도",
    "중복 발신",
    "맞발신",
    "수락 전 신호",
    "수락 후 양방향 신호",
    "통화 번호 불일치",
    "다른 고객의 통화 읽기",
    "수신자 연결 끊김",
    "발신자 연결 끊김",
    "통화 중 상담 종료",
  ];
  for (const mode of modes)
    for (const caller of parties)
      for (const kind of ["audio", "video"])
        for (const event of flows) {
          await attempt(
            "음성·영상 통화 신호",
            `${mode} · ${roles[caller]} ${kind === "audio" ? "음성" : "영상"} 발신 · ${event}`,
            "통화 상태 전환 검증 후 양쪽 통화·신호 데이터 정리",
            async () => {
              const b = await openRoom(mode),
                id = randomUUID(),
                other = peer(caller);
              let delivered = 0;
              const call = (u: string, action: string, key: string = id) =>
                rpc<{ signals: unknown[] }>(
                  u,
                  `consult_call('${u}','${b}','${action}','${key}','${kind}','{"description":{"type":"${u === caller ? "offer" : "answer"}","sdp":"synthetic"}}',0)`,
                );
              expect(await call(caller, "invite")).toMatchObject({
                stage: "ringing",
                mine: true,
                kind,
              });
              expect(await call(other, "read")).toMatchObject({
                stage: "ringing",
                mine: false,
                kind,
              });
              switch (event) {
                case "수신 거절":
                  await call(other, "decline");
                  break;
                case "발신 취소":
                  await call(caller, "hangup");
                  break;
                case "자기 초대 수락 시도":
                  await expect(call(caller, "accept")).rejects.toThrow(/NOT_CALLEE/);
                  break;
                case "중복 발신":
                  expect(await call(caller, "invite")).toMatchObject({
                    stage: "ringing",
                    callId: id,
                  });
                  break;
                case "맞발신":
                  await expect(call(other, "invite", randomUUID())).rejects.toThrow(/BUSY/);
                  break;
                case "수락 전 신호":
                  await expect(call(caller, "signal")).rejects.toThrow(/INVALID/);
                  break;
                default: {
                  expect(await call(other, "accept")).toMatchObject({
                    stage: "connected",
                    mine: false,
                  });
                  await call(caller, "signal");
                  const offer = await call(other, "signal");
                  const answer = await call(caller, "read");
                  delivered = offer.signals.length + answer.signals.length;
                  expect(offer).toMatchObject({
                    signals: [{ seq: 1, data: { description: { type: "offer" } } }],
                  });
                  expect(answer).toMatchObject({
                    signals: [{ seq: 2, data: { description: { type: "answer" } } }],
                  });
                  if (event === "통화 번호 불일치")
                    await expect(call(other, "hangup", randomUUID())).rejects.toThrow(/STALE/);
                  if (event === "다른 고객의 통화 읽기")
                    await expect(call(B, "read")).rejects.toThrow(/AUTH/);
                  if (event.includes("연결 끊김"))
                    await db(
                      `UPDATE private.consult_calls SET ${event.startsWith("수신자") ? "other_alive" : "creator_alive"}=now()-interval '31 seconds'`,
                    );
                  if (event === "통화 중 상담 종료") await room(T, b, "finish");
                }
              }
              if (event === "통화 중 상담 종료")
                await expect(call(A, "read")).rejects.toThrow(/AUTH/);
              else {
                if (!["수신 거절", "발신 취소"].includes(event) && !event.includes("연결 끊김"))
                  await call(caller, "hangup");
                for (const u of parties)
                  expect(await call(u, "read")).toMatchObject({
                    stage: "idle",
                    callId: null,
                    signals: [],
                  });
              }
              const remaining = await f.db.query(
                "SELECT call_id FROM private.consult_ice UNION ALL SELECT call_id FROM private.consult_calls",
              );
              expect(remaining.rows).toEqual([]);
              return `초대 도착, 전달된 연결 신호 ${delivered}건, 종료 후 남은 통화·신호 ${remaining.rows.length}건`;
            },
          );
        }
});

group("상담방 접근 권한", 96, async () => {
  const actions = {
    read: "대화 조회",
    join: "상담 입장",
    send: "메시지 전송",
    finish: "강제 종료",
  };
  for (const mode of modes)
    for (const stage of ["결제 전", "진행 중", "종료 후"])
      for (const u of [B, X, O, D])
        for (const [action, label] of Object.entries(actions)) {
          await attempt(
            "상담방 접근 권한",
            `${mode} · ${stage} · ${roles[u]}의 ${label}`,
            "참여자 외 접근 거절, 상담 상태와 대화 보존",
            async () => {
              const unpaid = stage === "결제 전",
                b = unpaid ? (await book(mode, false)).bid : await openRoom(mode);
              if (!unpaid) await room(A, b, "send", "비공개 상담");
              if (stage === "종료 후") await room(T, b, "finish");
              await expect(room(u, b, action, "다른 계정 메시지")).rejects.toThrow(/AUTH/);
              const view = await room(T, b);
              expect(view).toMatchObject({
                stage: unpaid ? "unpaid" : stage === "진행 중" ? "active" : "ended",
                messages: unpaid ? [] : [{ body: "비공개 상담" }],
              });
              return `${roles[u]} 접근 거절, ${labels[view.stage]} 상태, 대화 ${view.messages.length}건 유지`;
            },
          );
        }
});

group("예약 연결 문의 채팅", 80, async () => {
  const events = [
    "중복 전송",
    "같은 요청의 본문 변경",
    "수신 전 읽음 요청",
    "읽음 처리 후 재접속",
    "상대 차단 후 해제",
    "다른 선생님 접근",
    "다른 고객 접근",
    "예약 차단 후 기존 문의",
    "신고 중복 접수",
    "상대가 같은 방 다시 열기",
  ];
  for (const mode of modes)
    for (const paid of [true, false])
      for (const sender of parties)
        for (const event of events) {
          await attempt(
            "예약 연결 문의 채팅",
            `${mode} · ${paid ? "결제 후" : "결제 전"} · ${roles[sender]} 문의 시작 · ${event}`,
            "동일 문의방에서 양방향 대화와 읽음 반영, 상담방 내용과 분리",
            async () => {
              const { bid } = await book(mode, paid),
                recipient = peer(sender),
                nonce = randomUUID();
              const open = (u: string) =>
                u === A
                  ? rpc<{ room: { id: string } }>(u, `open_inquiry_room('${C}','${bid}')`).then(
                      (r) => r.room.id,
                    )
                  : rpc<{ roomId: string }>(
                      u,
                      `teacher_open_booking_inquiry('${u}','${bid}')`,
                    ).then((r) => r.roomId);
              const rid = await open(sender);
              const page = (u: string, after = 0) =>
                rpc<{ messages: unknown[]; room: { peerReadSeq: number } }>(
                  u,
                  `get_inquiry_messages('${rid}',${after})`,
                );
              const send = (u: string, text: string, key: string = randomUUID()) =>
                rpc(u, `send_inquiry_message('${rid}',${quote(text)},'${key}')`);
              const read = () => rpc(recipient, `mark_inquiry_read('${rid}',1)`);
              const restrict = (on: boolean) =>
                rpc(
                  recipient,
                  `restrict_inquiry_peer('${rid}',${on},'합성 문의 차단',${on ? 0 : 1})`,
                );
              const report = () =>
                rpc(recipient, `report_inquiry_message('${rid}',1,'spam','합성 문의 신고')`);
              expect(await send(sender, "시간 문의", nonce)).toMatchObject({
                seq: 1,
                duplicate: false,
              });
              expect(
                await rpc(T, `teacher_inbox_overview('${C}',ARRAY['${bid}'::uuid])`),
              ).toMatchObject({
                linked: [{ bookingId: bid, roomId: rid }],
                unread: sender === A ? 1 : 0,
              });
              switch (event) {
                case "중복 전송":
                  expect(await send(sender, "시간 문의", nonce)).toMatchObject({
                    seq: 1,
                    duplicate: true,
                  });
                  break;
                case "같은 요청의 본문 변경":
                  await expect(send(sender, "오후 시간 문의", nonce)).rejects.toThrow(
                    /REQUEST_CONFLICT/,
                  );
                  break;
                case "수신 전 읽음 요청":
                  await expect(read()).rejects.toThrow(/UNSEEN/);
                  break;
                case "상대 차단 후 해제":
                  await restrict(true);
                  await expect(send(sender, "차단 중")).rejects.toThrow(/SEND_RESTRICTED/);
                  await restrict(false);
                  break;
                case "다른 선생님 접근":
                  await expect(page(X)).rejects.toThrow(/FORBIDDEN/);
                  break;
                case "다른 고객 접근":
                  await expect(page(B)).rejects.toThrow(/FORBIDDEN/);
                  break;
                case "예약 차단 후 기존 문의":
                  await block(A);
                  break;
                case "신고 중복 접수": {
                  const firstReport = await report();
                  expect(firstReport.reportId).toEqual(expect.any(String));
                  expect((await report()).reportId).toEqual(firstReport.reportId);
                  break;
                }
                case "상대가 같은 방 다시 열기":
                  expect(await open(recipient)).toBe(rid);
                  break;
              }
              expect(await page(recipient)).toMatchObject({
                room: { unreadCount: 1 },
                messages: [{ mine: false, body: "시간 문의" }],
              });
              await read();
              expect(await send(recipient, "네, 확인했습니다")).toMatchObject({ seq: 2 });
              if (event === "읽음 처리 후 재접속")
                expect(await page(sender, 1)).toMatchObject({
                  messages: [{ seq: 2, mine: false }],
                });
              const history = await page(sender);
              expect(history).toMatchObject({
                room: { peerReadSeq: 1 },
                messages: [
                  { seq: 1, mine: true },
                  { seq: 2, mine: false },
                ],
              });
              const live = await room(recipient, bid);
              expect(live).toMatchObject({ messages: [] });
              return `문의 ${history.messages.length}건, 상대방 ${history.room.peerReadSeq}번째까지 읽음, 유료 상담방 메시지 ${live.messages.length}건`;
            },
          );
        }
});

group("미입장 검토와 환불", 40, async () => {
  const decisions = [
    "관리자 종결",
    "종결 재시도",
    "종결 후 환불 시도",
    "승인",
    "승인 재시도",
    "승인 후 종결 시도",
    "승인 전 완료 시도",
    "승인 확인 누락",
    "승인 금액 불일치",
    "승인 사유 누락",
    "완료 확인 누락",
    "완료 금액 불일치",
    "완료 기록",
    "완료 재시도",
    "완료 후 다른 사유로 수정",
    "고객 직접 승인",
    "선생님 직접 종결",
    "조회자 직접 송금 기록",
    "다른 고객 조회",
    "타 선생님 조회",
  ];
  for (const arrived of [true, false])
    for (const decision of decisions) {
      const closed =
        decision.includes("종결") && !decision.startsWith("승인") && !decision.startsWith("선생님");
      const paidBack = ["완료 기록", "완료 재시도", "완료 후 다른 사유로 수정"].includes(decision);
      const pending = [
        "승인",
        "승인 재시도",
        "승인 후 종결 시도",
        "완료 확인 누락",
        "완료 금액 불일치",
      ].includes(decision);
      const status = closed
        ? "closed"
        : paidBack
          ? "refunded"
          : pending
            ? "refund_pending"
            : "open";
      const expected = closed
        ? "환불 없이 종결"
        : paidBack
          ? "전액 환불 완료 기록"
          : pending
            ? "전액 환불 승인, 지급 대기"
            : "검토 대기, 결제 기록 유지";
      await attempt(
        "미입장 검토와 환불",
        `실시간 결제 완료 · ${arrived ? "선생님 미입장" : "양측 미입장"} · ${decision}`,
        expected,
        async () => {
          const { bid, id } = await book("실시간");
          if (arrived) {
            await room(A, bid, "join");
            await expire();
          } else
            await db(`ALTER TABLE bookings DISABLE TRIGGER USER;
     UPDATE bookings SET booking_date=booking_date-1 WHERE id='${bid}';
     ALTER TABLE bookings ENABLE TRIGGER USER`);
          const kind = arrived ? "teacher_absent" : "both_absent";
          const mine = (u: string) =>
            rpc<{ items: { status: string }[] }>(
              u,
              `consult_misses('${u}','mine',_booking=>'${bid}')`,
            );
          const approve = "approve_refund",
            record = "record_refund";
          const review = (
            action: string,
            u = D,
            amt = 30000,
            ack = true,
            reason = "합성 내역 확인 완료",
          ) =>
            rpc(
              u,
              `consult_misses('${u}','${action}','${id}',${quote(reason)},${amt},_acknowledge=>${ack})`,
            );
          expect(await rpc(D, `consult_misses('${D}')`)).toMatchObject({
            items: [{ id, kind, amount: 30000, status: "open" }],
          });
          if (closed) await review("close");
          if (pending || paidBack) await review(approve);
          const payout = () =>
            rpc(D, `review_cash_booking('${D}','${bid}','payout',30000,'OUT-${bid}',true)`);
          if (paidBack) {
            await rpc(D, `review_cash_booking('${D}','${bid}','claim',30000,'',true)`);
            await payout();
          }
          switch (decision) {
            case "종결 재시도":
              await review("close");
              break;
            case "종결 후 환불 시도":
              await expect(review(approve)).rejects.toThrow(/CHANGED/);
              break;
            case "승인 재시도":
              await review(approve);
              break;
            case "승인 후 종결 시도":
              await expect(review("close")).rejects.toThrow(/CHANGED/);
              break;
            case "승인 전 완료 시도":
              await expect(review(record)).rejects.toThrow(/CHANGED/);
              break;
            case "승인 확인 누락":
              await expect(review(approve, D, 30000, false)).rejects.toThrow(/ACK_REQUIRED/);
              break;
            case "승인 금액 불일치":
              await expect(review(approve, D, 30001)).rejects.toThrow(/AMOUNT_CHANGED/);
              break;
            case "승인 사유 누락":
              await expect(review(approve, D, 30000, true, "")).rejects.toThrow(/INVALID/);
              break;
            case "완료 확인 누락":
              await expect(review(record, D, 30000, false)).rejects.toThrow(/ACK_REQUIRED/);
              break;
            case "완료 금액 불일치":
              await expect(review(record, D, 1)).rejects.toThrow(/AMOUNT_CHANGED/);
              break;
            case "완료 재시도":
              expect(await payout()).toMatchObject({ duplicate: true });
              break;
            case "완료 후 다른 사유로 수정":
              await expect(review(record, D, 30000, true, "다른 사유입니다")).rejects.toThrow(
                /CHANGED/,
              );
              break;
            case "고객 직접 승인":
              await expect(review(approve, A)).rejects.toThrow(/AUTH/);
              break;
            case "선생님 직접 종결":
              await expect(review("close", T)).rejects.toThrow(/AUTH/);
              break;
            case "조회자 직접 송금 기록":
              await expect(review(record, O)).rejects.toThrow(/AUTH/);
              break;
            case "다른 고객 조회":
              expect(await mine(B)).toMatchObject({ items: [] });
              break;
            case "타 선생님 조회":
              expect(await mine(X)).toMatchObject({ items: [] });
              break;
          }
          const customerReview = await mine(A);
          for (const view of [customerReview, await mine(T)]) {
            expect(view).toMatchObject({
              items: [{ bookingId: bid, kind, status, amount: 30000 }],
            });
            expect(JSON.stringify(view)).not.toContain("합성 내역");
          }
          const payment = await as<{
            status: string;
            payment_status: string;
            refund_amount: number | null;
          }>(A, `SELECT status,payment_status,refund_amount FROM bookings WHERE id='${bid}'`);
          expect(payment).toEqual({
            status: pending || paidBack ? "cancelled" : "confirmed",
            payment_status: paidBack ? "refunded" : "paid",
            refund_amount: pending || paidBack ? 30000 : null,
          });
          const audit = await f.db.query("SELECT step FROM private.consult_miss_reviews");
          expect(audit.rows.length).toBe(paidBack ? 2 : closed || pending ? 1 : 0);
          return `양측 ${labels[customerReview.items[0].status]}, ${labels[payment.payment_status]}, 환불액 ${payment.refund_amount ?? 0}원, 검토 기록 ${audit.rows.length}건`;
        },
      );
    }
});

group("실시간 대기와 운영 제재", 40, async () => {
  const states = {
    "대기 순서 건너뛰기": ["queued", "queued", "1번과 2번 순서 유지"],
    "첫 고객 신청 재전송": ["queued", "queued", "대기 중복 방지"],
    "첫 고객 철회": ["withdrawn", "queued", "두 번째 고객을 1번으로 이동"],
    "선생님의 첫 요청 거절": ["declined", "queued", "거절 후 다음 고객을 1번으로 이동"],
    "선생님 접수 종료": ["declined", "declined", "두 건 모두 결제 없이 종료"],
    "미응답 기한 만료": ["expired", "queued", "첫 건만 미응답 기록, 환불 금액 0원"],
    "첫 수락 후 결제 전 철회": ["cancelled", "pending_payment", "첫 예약 취소, 다음 예약 수락"],
    "첫 결제 후 대기 철회 시도": ["confirmed", "queued", "확정 예약과 후순위 대기 유지"],
    "대기 중 선생님 제재": ["declined", "declined", "접수 정지 후 두 대기 종료"],
    "수락 후 선생님 제재": ["confirmed", "declined", "첫 예약 유지, 후순위 접수 종료"],
  };
  for (const history of ["제재 이력 없음", "경고 후", "정지 해제 후", "정지 기간 만료 후"])
    for (const [event, [first, second, expected]] of Object.entries(states)) {
      await attempt(
        "실시간 대기와 운영 제재",
        `${history} · 두 고객 대기 · ${event}`,
        expected,
        async () => {
          let revision = 0;
          const apply = async (action: string) => {
            const result = await rpc(
              D,
              `teacher_discipline('${D}','${C}','${action}','합성 접수 이력 확인',${action === "suspend" ? 1 : "NULL"},${revision},'${randomUUID()}','${T}')`,
            );
            expect(result.revision).toBe(++revision);
          };
          if (history === "경고 후") await apply("warn");
          if (history.startsWith("정지")) {
            await apply("suspend");
            await expect(queue(T, "open")).rejects.toThrow(/SUSPENDED/);
            if (history === "정지 해제 후") await apply("lift");
            else
              await db(
                "UPDATE private.teacher_discipline_events SET created_at=created_at-interval '2 days',until_at=until_at-interval '2 days'",
              );
            expect((await queue(T, "desk")).offers[0].online).toBe(false);
            await queue(T, "open");
          }
          const one = randomUUID(),
            two = randomUUID();
          await queue(A, "request", one);
          expect((await queue(B, "request", two)).items).toMatchObject([{ id: two, position: 2 }]);
          expect((await queue(T, "desk")).items).toMatchObject([{ id: one }, { id: two }]);
          switch (event) {
            case "대기 순서 건너뛰기":
              await expect(queue(T, "accept", two)).rejects.toThrow(/ORDER/);
              break;
            case "첫 고객 신청 재전송":
              await queue(A, "request", one);
              await expect(queue(A, "request", randomUUID())).rejects.toThrow(/DUPLICATE/);
              break;
            case "첫 고객 철회":
              await queue(A, "withdraw", one);
              break;
            case "선생님의 첫 요청 거절":
              await queue(T, "decline", one);
              break;
            case "선생님 접수 종료":
              await queue(T, "close");
              break;
            case "미응답 기한 만료":
              await db(
                `UPDATE private.instant_requests SET expires_at=now()-interval '1 minute' WHERE id='${one}'`,
              );
              expect(await rpc(D, `consult_misses('${D}')`)).toMatchObject({
                items: [{ id: one, kind: "unanswered", amount: 0 }],
              });
              await expect(
                rpc(
                  D,
                  `consult_misses('${D}','approve_refund','${one}','실제 입금액 없음',30000,_acknowledge=>true)`,
                ),
              ).rejects.toThrow(/AMOUNT_CHANGED/);
              break;
            case "첫 수락 후 결제 전 철회":
              await queue(T, "accept", one);
              await queue(A, "withdraw", one);
              await queue(T, "accept", two);
              break;
            case "첫 결제 후 대기 철회 시도":
              await pay(A, (await queue(T, "accept", one)).items[0].bookingId);
              await expect(queue(A, "withdraw", one)).rejects.toThrow(/CHANGED/);
              break;
            case "대기 중 선생님 제재":
              await apply("suspend");
              break;
            case "수락 후 선생님 제재": {
              const b = (await queue(T, "accept", one)).items[0].bookingId;
              await apply("suspend");
              await pay(A, b);
              await room(A, b, "join");
              expect(await room(T, b, "join")).toMatchObject({ stage: "active" });
              break;
            }
          }
          const a = await queue(A, "list"),
            b = await queue(B, "list");
          expect(a.items).toMatchObject([{ id: one, state: first }]);
          expect(b.items).toMatchObject([{ id: two, state: second }]);
          if (second === "queued") expect(b.items[0].position).toBe(first === "queued" ? 2 : 1);
          expect(JSON.stringify([a, b])).not.toContain("합성 접수 이력 확인");
          const desk = await queue(T, "desk");
          expect(desk.offers[0].waiting).toBe([first, second].filter((x) => x === "queued").length);
          if (event.includes("제재")) expect(desk.offers[0].online).toBe(false);
          return `첫 고객 ${labels[a.items[0].state]}, 다음 고객 ${labels[b.items[0].state]}, 선생님 대기 목록 ${desk.offers[0].waiting}명`;
        },
      );
    }
});
