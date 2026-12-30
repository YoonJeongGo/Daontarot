// Run against an isolated fixture build. No real login, external payment or network connection.
import { localWorker, fixtureContext } from "./local-worker.mjs";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import assert from "node:assert/strict";
import fs from "node:fs";
const child = spawn(process.execPath, ["--import", "tsx", "scripts/qa/paired-bridge.ts"], {
  stdio: ["ignore", "pipe", "inherit"],
});
const env = await localWorker();
const pages = [],
  history = [],
  errors = [];
const action = (name) => {
  console.log(name);
  history.push(name);
};
const button = (page, name) => page.getByRole("button", { name, exact: true }).first();
const show = async (page) =>
  console.log(
    (
      await page
        .locator("main")
        .innerText({ timeout: 1000 })
        .catch(() => "")
    ).slice(0, 520),
  );
try {
  const lines = createInterface({ input: child.stdout });
  const fixture = JSON.parse((await lines[Symbol.asyncIterator]().next()).value);
  const { teacher, counselor } = fixture;
  const bridge = async (role, path, data) => {
    const result = await fetch(fixture.url + "/rpc/" + path, {
      method: "POST",
      headers: { "content-type": "application/json", "x-actor": role, "x-qa-token": fixture.token },
      body: JSON.stringify(data),
    });
    const out = await result.json();
    if (!result.ok)
      throw Object.assign(new Error(path + " " + JSON.stringify(out)), { response: out });
    return out;
  };
  const root = ".output/server/_ssr";
  const bundle = fs
    .readdirSync(root)
    .filter((f) => f.startsWith("teacher-inbox.functions-") && f.endsWith(".mjs"))
    .map((f) => fs.readFileSync(root + "/" + f, "utf8"))
    .join("");
  const fn = Object.fromEntries(
    [...bundle.matchAll(/id:"([a-f0-9]+)",name:"(\w+Fn)"/g)].map((m) => [m[1], m[2]]),
  );
  assert.ok(Object.values(fn).includes("teacherProfilesFn"));
  const make = async (role, width, height) => {
    const id = fixture[role];
    const me = {
      id,
      email: role + "@example.invalid",
      role: "authenticated",
      aud: "authenticated",
      app_metadata: { provider: "email" },
      user_metadata: {},
      created_at: new Date().toISOString(),
    };
    const p = await fixtureContext(env, { width, height }, async (r, u) => {
      if (u.origin === env.origin) {
        const name = fn[u.pathname.split("/").at(-1)];
        const result =
          name === "teacherProfilesFn"
            ? {
                actorId: teacher,
                profiles: [{ id: counselor, name: "합성 상담사 A" }],
                hasHistoryAccess: true,
              }
            : name === "teacherDayFn"
              ? []
              : name === "teacherInboxFn"
                ? await bridge("teacher", "teacher_inbox_overview", {
                    _counselor_id: counselor,
                    _booking_ids: [],
                  })
                : null;
        if (!result) return false;
        await r.fulfill({ json: { result, context: {} } });
        return true;
      }
      if (u.pathname === "/auth/v1/user") {
        await r.fulfill({ json: me });
        return true;
      }
      const match = u.pathname.match(
        /^\/rest\/v1\/rpc\/(instant_consult|consult_room|consult_call|consult_misses|consult_time_protection|voice_match|list_voice_samples)$/,
      );
      if (!match) return false;
      const data = r.request().postDataJSON();
      try {
        const json = await bridge(role, match[1], data);
        await r.fulfill({ json });
      } catch (e) {
        if (
          match[1] === "consult_call" &&
          data._action === "read" &&
          e.response?.code === "42501"
        ) {
          // A stale call poll must be denied after close. Verify actor and booking in the DB.
          const room = await bridge(role, "consult_room", {
            _action: "read",
            _actor: id,
            _booking: data._booking,
          });
          if (room.stage !== "ended" || room.bookingId !== data._booking) errors.push(e.message);
          else console.log("종료 뒤 통화 조회 거부 및 상담 종료 상태 확인");
          await r.fulfill({ status: 403, json: e.response });
        } else {
          errors.push(e.message);
          await r.fulfill({ status: 400, json: { message: "fixture_error" } });
        }
      }
      return true;
    });
    p.setDefaultTimeout(13000);
    pages.push(p);
    p.on("pageerror", (e) => errors.push(e.message));
    await p.addInitScript(
      (user) =>
        localStorage.setItem(
          "sb-qa-auth-token",
          JSON.stringify({
            access_token: "isolated-fixture",
            refresh_token: "isolated-fixture",
            expires_in: 3600,
            expires_at: Math.floor(Date.now() / 1000) + 3600,
            token_type: "bearer",
            user,
          }),
        ),
      me,
    );
    await p.goto(env.origin + (role === "teacher" ? "/counselor-dashboard" : "/instant"));
    return p;
  };
  const t = await make("teacher", 1280, 900);
  const deskLinks = t.getByRole("navigation", { name: "주 메뉴" });
  await deskLinks.getByRole("link", { name: "담당 예약" }).waitFor();
  assert.equal(await deskLinks.locator('a[href^="/consult?"]').count(), 0);
  await t.setViewportSize({ width: 360, height: 780 });
  const bar = t.getByRole("navigation", { name: "하단 빠른 이동" });
  for (const [label, to] of [
    ["상담실", "/counselor-dashboard"],
    ["담당 예약", "/counselor-bookings"],
    ["일정 관리", "/tarotist-availability"],
    ["고객 문의", "/messages"],
  ]) {
    const item = bar.getByRole("link", { name: label, exact: true });
    await item.waitFor();
    assert.equal(new URL(await item.getAttribute("href"), env.origin).pathname, to);
  }
  assert.ok(await t.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await t.setViewportSize({ width: 1280, height: 900 });
  action("선생님 전용 PC·모바일 메뉴에서 담당 예약과 일정 관리 경로 확인");
  await button(t, "접수 열기").click();
  await button(t, "접수 닫기").waitFor();
  action("PC 선생님 상담실에서 실시간 접수 시작");
  const c = await make("customer", 375, 812);
  await button(c, "실시간 신청").click();
  await button(c, "상담 신청").click();
  await button(c, "대기 취소").waitFor();
  action("모바일 고객이 금액 확인 후 신청해 대기 진입");
  await button(t, "수락").click();
  await button(t, "수락하기").click();
  const payLink = c.locator('main a[href*="/payments/checkout"]').first();
  await payLink.waitFor();
  const booking = new URL(await payLink.getAttribute("href"), env.origin).searchParams.get(
    "bookingId",
  );
  assert.ok(booking);
  action("선생님 수락 후 고객 화면에 입금 링크 표시");
  const [row] = await bridge("customer", "report_booking_deposit", {
    _booking_id: booking,
    _depositor_name: "합성 고객",
    _memo: null,
  });
  assert.equal(row.status, "pending_payment");
  assert.equal(row.payment_status, "unpaid");
  assert.ok(row.deposit_reported_at);
  const pending = await bridge("customer", "consult_room", {
    _actor: fixture.customer,
    _booking: booking,
    _action: "join",
  });
  assert.equal(pending.stage, "unpaid");
  assert.equal(pending.joined, false);
  await c
    .getByText(/입금 확인 중|입금 대조 중|입금 확인 대기/)
    .first()
    .waitFor();
  const decision = await bridge("admin", "review_cash_booking", { _booking: booking });
  assert.equal(decision.action, "verify");
  action("입금 보고만으로는 입장 불가, 테스트 관리자 거래 대조 후 확정");
  for (const p of [c, t]) {
    await p
      .locator('main a[href="/consult-room/' + booking + '"]')
      .first()
      .click();
    await button(p, "상담방 입장").click();
  }
  action("양쪽에서 같은 예약의 상담방을 열고 입장");
  const chat = async (from, to, body) => {
    await from.getByRole("textbox", { name: "상담 메시지 입력" }).fill(body);
    await button(from, "메시지 보내기").click();
    await to.getByText(body, { exact: true }).waitFor();
    assert.equal(await to.getByText(body, { exact: true }).count(), 1);
  };
  await chat(c, t, "이직을 고민하고 있어요. 이야기 나눌 수 있을까요?");
  action("고객 메시지 한 건이 선생님에게 한 번 표시");
  await chat(t, c, "네, 가장 망설여지는 부분부터 말씀해 주세요.");
  action("선생님 답장 한 건이 고객에게 한 번 표시");
  for (const p of pages)
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  if (process.env.DAON_SHOTS) {
    for (const [p, name] of [
      [c, "customer"],
      [t, "teacher"],
    ]) {
      await p.screenshot({
        path: process.env.DAON_SHOTS + "/" + name + ".jpg",
        quality: 85,
        animations: "disabled",
      });
    }
  }
  await button(t, "상담 종료").click();
  await button(t, "종료 확정").click();
  for (const p of pages) {
    await p
      .getByText(/상담이 종료되어|상담이 종료됐어요|상담이 끝났어요/)
      .first()
      .waitFor();
    assert.equal(await p.locator("textarea:enabled").count(), 0);
    assert.equal(await p.getByText(/채팅은 계속 이용/).count(), 0);
    assert.equal(await p.getByRole("button", { name: "음성 통화 요청" }).count(), 0);
  }
  assert.deepEqual(errors, []);
  action("선생님 상담 종료 후 양쪽 입력창이 닫히고 기록 조회 상태로 전환");
  if (process.env.DAON_PAIR_BROWSER_REPORT)
    fs.writeFileSync(process.env.DAON_PAIR_BROWSER_REPORT, JSON.stringify(history));
} catch (e) {
  for (const p of pages) await show(p);
  console.error(errors.slice(0, 6));
  throw e;
} finally {
  child.kill("SIGTERM");
  await env.close();
}
