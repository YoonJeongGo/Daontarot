// Test an isolated browser build only. See docs/QA_2026-12-28.md for build and run commands.
import { localWorker, fixtureContext, counselor } from "./local-worker.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
const matrix = [
  [320, 640, "소형 모바일 웹"],
  [375, 812, "휴대폰 웹앱", true],
  [412, 915, "대형 휴대폰 웹앱", true],
  [834, 1112, "태블릿 터치"],
  [1280, 800, "노트북"],
  [1440, 900, "PC 키보드"],
].map(([width, height, name, app]) => ({ width, height, name, app }));
const selected = "/consult?tarotistId=" + counselor(1);
const tomorrow = new Date(Date.now() + 9 * 3600000 + 2 * 86400000).toISOString().slice(0, 10);
const ready = selected + "&date=" + tomorrow;
const tasks = [];
const add = (feature, url, scenario, expected, run, mode = "") =>
  tasks.push({ feature, url, scenario, expected, run, mode });
const wait = async (p, selector) => p.locator(selector).first().waitFor({ state: "visible" });
const btn = (p, n) => p.getByRole("button", { name: n, exact: true }).first();
const main = (p) => p.getByRole("main").first();
const link = (p, n) => p.getByRole("link", { name: n, exact: true }).first();
const press = async (l, cfg) => {
  if (cfg.width === 1440) {
    await l.focus();
    await l.press("Enter");
  } else if (cfg.width <= 834) await l.tap();
  else await l.click();
};
async function at(p, path) {
  await p.waitForURL((u) => u.pathname === path, { waitUntil: "commit" });
  await main(p).waitFor();
  await p.waitForFunction(() => document.querySelector("main")?.innerText.trim().length > 4);
  return "이동 완료 · " + path;
}
function navigate(feature, url, label, path, scope = main, check) {
  add(
    feature,
    url,
    label + " 선택",
    path + " 이동" + (check ? " 및 선택 정보 유지" : ""),
    async (p, cfg) => {
      const item = link(scope(p), label);
      await press(item, cfg);
      const text = await at(p, path);
      if (check) assert.ok(check(new URL(p.url()).searchParams), p.url());
      return text + (check ? " · 전달값 확인" : "");
    },
  );
}
for (const [label, target] of [
  ["실시간 상담", "/instant"],
  ["예약 상담", "/consult"],
  ["문의 채팅", "/messages"],
  ["내 예약 · 상담방", "/mypage"],
])
  navigate("홈 바로가기", "/", label, target);
add(
  "홈 검색",
  "/",
  "고민 검색 후 상담사 목록에 검색어 전달",
  "검색어 ‘이직 고민’ 유지",
  async (p) => {
    const box = p.getByRole("searchbox").first();
    await box.fill("이직 고민");
    await box.press("Enter");
    await at(p, "/counselors");
    assert.equal(new URL(p.url()).searchParams.get("query"), "이직 고민");
    return "검색어 전달 · 이직 고민";
  },
);
add("오늘의 카드", "/", "비회원 카드 열기 후 다시 닫기", "한 장 공개 후 숨김", async (p, cfg) => {
  const area = p.getByRole("region", { name: "오늘의 카드 한 장" });
  await press(btn(area, "오늘의 카드 뽑기"), cfg);
  await area.locator("h3").waitFor();
  const name = await area.locator("h3").innerText();
  await press(btn(area, "카드 메시지 닫기"), cfg);
  await area.locator("h3").waitFor({ state: "hidden" });
  return name + " 공개 후 닫힘";
});
add("접근성", "/", "본문 바로가기 키보드 사용", "탭과 엔터로 본문에 포커스", async (p) => {
  await p.keyboard.press("Tab");
  await p.keyboard.press("Enter");
  await p.waitForFunction(() => document.activeElement?.id === "home-main");
  return "본문 포커스 확인";
});
for (const [label, target] of [
  ["실시간 상담", "/instant"],
  ["예약 상담", "/consult"],
  ["문의 채팅", "/messages"],
  ["상담사 찾기", "/counselors"],
  ["선생님 상담실", "/counselor-dashboard"],
  ["고객센터", "/support"],
  ["상담 요금 안내", "/pricing"],
  ["상담사·운영자 로그인", "/staff-login"],
]) {
  add(
    "전체 메뉴",
    "/",
    "메뉴 열고 " + label + " 이동",
    target + " 표시 및 메뉴 닫힘",
    async (p, cfg) => {
      await press(btn(p, "전체 메뉴"), cfg);
      const nav = p.getByRole("navigation", { name: "펼친 메뉴" });
      await press(link(nav, label), cfg);
      await nav.waitFor({ state: "hidden" });
      return (await at(p, target)) + " · 메뉴 닫힘";
    },
  );
}
add(
  "전체 메뉴",
  "/",
  "메뉴를 닫고 본래 위치에서 다시 이용",
  "닫기 후 메뉴 버튼 포커스 복원",
  async (p, cfg) => {
    const open = btn(p, "전체 메뉴");
    await press(open, cfg);
    await p.getByRole("dialog").waitFor();
    if (cfg.width >= 1280) await p.keyboard.press("Escape");
    else await press(btn(p, "전체 메뉴 닫기"), cfg);
    await p.waitForFunction(
      () => document.activeElement?.getAttribute("aria-label") === "전체 메뉴",
    );
    return "포커스 복원 확인";
  },
);
for (const [label, target] of [
  ["실시간 상담", "/instant"],
  ["예약 상담", "/consult"],
  ["문의 채팅", "/messages"],
  ["내 예약 · 마이", "/mypage"],
]) {
  add(
    "공통 이동",
    "/pricing",
    "다른 화면에서 " + label + "로 전환",
    target + " 도착",
    async (p, cfg) => {
      let area = "주 메뉴";
      if (cfg.width < 768) area = "하단 빠른 이동";
      else if (cfg.width < 1280) area = "빠른 메뉴";
      const nav = p.getByRole("navigation", { name: area });
      const item = link(
        nav,
        cfg.width < 768 ? ({ "/instant": "실시간", "/mypage": "내 예약" }[target] ?? label) : label,
      );
      const bounds = await item.boundingBox();
      assert.ok(
        bounds && bounds.height >= 43 && bounds.x >= -1 && bounds.x + bounds.width <= cfg.width + 1,
      );
      await press(item, cfg);
      return area + " · " + (await at(p, target));
    },
  );
}
for (const [from, label, target] of [
  ["/instant", "로그인", "/login"],
  ["/instant", "예약 상담", "/consult"],
  ["/counselor-dashboard", "상담사 아이디로 로그인", "/staff-login"],
  ["/counselor-dashboard", "로그인", "/login"],
  ["/staff-login", "회원 로그인", "/login"],
  ["/messages", "로그인", "/login"],
  ["/mypage", "결제내역", "/payments/history"],
  ["/mypage", "자주 묻는 질문", "/help"],
  ["/pricing", "실시간 상담 요청하기", "/instant"],
  ["/pricing", "상담사와 예약 요금 확인", "/consult"],
])
  navigate(
    "역할별 진입",
    from,
    label,
    target,
    main,
    target === "/login" && from !== "/staff-login"
      ? (params) => params.get("redirectTo")?.startsWith(from)
      : null,
  );
for (const [key, name] of [
  ["online", "접속 중인 선생님"],
  ["today", "오늘 예약 가능"],
  ["coupons", "쿠폰"],
]) {
  add(
    "선생님 찾기",
    "/counselors",
    name + " 필터 적용 후 초기화",
    "조건이 주소에 반영되고 초기화 시 해제",
    async (p, cfg) => {
      const input = p.getByRole("checkbox", { name, exact: true }).first();
      if (cfg.width === 1440) await input.press("Space");
      else await press(input, cfg);
      await p.waitForURL((u) => u.searchParams.get(key) === "true");
      await press(btn(p, "초기화"), cfg);
      await p.waitForURL((u) => u.searchParams.get(key) !== "true");
      assert.equal(await input.isChecked(), false);
      return name + " 적용·해제 확인";
    },
  );
}
add("선생님 찾기", "/counselors", "낮은 가격순으로 변경", "정렬 기준을 주소에 반영", async (p) => {
  await p.locator("select:has(option[value=price_asc])").first().selectOption("price_asc");
  await p.waitForURL((u) => u.searchParams.get("sort") === "price_asc");
  return "낮은 가격순 반영";
});
add(
  "예약 상담",
  "/consult",
  "첫 선택 전과 후의 인원·시간 안내 비교",
  "선택 뒤에만 인원과 시간 노출",
  async (p, cfg) => {
    const teacher = main(p).getByRole("button", { name: /은하 타로 선생님 선택/ });
    await teacher.waitFor();
    assert.equal(await p.locator("#consult-party-heading").count(), 0);
    await press(teacher, cfg);
    await wait(p, "#consult-party-heading");
    await wait(p, "[data-date]");
    return "선택 전 숨김 · 선택 후 단계 표시";
  },
);
add(
  "예약 상담",
  selected,
  "선생님 변경 후 인원과 합계 확인",
  "하늘 선생님 2인 90,000원",
  async (p, cfg) => {
    await press(main(p).getByRole("button", { name: /하늘 타로 선생님 선택/ }), cfg);
    await p.waitForURL((u) => u.searchParams.get("tarotistId") === counselor(2));
    await press(btn(p, "2명"), cfg);
    await p
      .getByText(/30분 · 90,000원/)
      .first()
      .waitFor();
    return "2인 상담료 90,000원";
  },
);
navigate(
  "예약 상담",
  selected,
  "예약 전 문의 채팅",
  "/messages",
  main,
  (params) => params.get("counselorId") === counselor(1),
);
navigate(
  "예약 상담",
  selected,
  "은하 선생님 실시간 접수 확인",
  "/instant",
  main,
  (params) => params.get("counselorId") === counselor(1),
);
add(
  "예약 상담",
  ready,
  "월간과 주간을 오가며 같은 날짜 유지",
  "주간과 월간 모두 선택한 날짜 유지",
  async (p, cfg) => {
    for (const label of ["월간", "주간"]) {
      await press(btn(p, label), cfg);
      await wait(p, 'button[data-date="' + tomorrow + '"][aria-pressed=true]');
      const count = await p.locator("[data-date]").count();
      assert.ok(label === "월간" ? count >= 28 : count === 7);
    }
    return "월간 → 주간 전환 뒤 날짜 유지";
  },
);
add(
  "예약 상담",
  ready,
  "시간 선택 후 로그인으로 이동",
  "선생님·날짜·시간을 복귀 주소에 보존",
  async (p, cfg) => {
    await press(p.getByTestId("slot-10:30"), cfg);
    await press(btn(p, "로그인 후 예약 접수하기"), cfg);
    await at(p, "/login");
    const next = new URL(new URL(p.url()).searchParams.get("redirectTo"), p.url());
    assert.equal(next.pathname, "/consult");
    assert.equal(next.searchParams.get("tarotistId"), counselor(1));
    assert.equal(next.searchParams.get("date"), tomorrow);
    assert.equal(next.searchParams.get("time"), "10:30");
    return "선생님 및 " + tomorrow + " 10:30 정보 보존";
  },
);
add(
  "예약 상담",
  ready,
  "선점된 시간과 남은 시간 비교",
  "10시 숨김 · 10시 30분 선택 가능",
  async (p, cfg) => {
    await p.getByTestId("consult-booked-slots-hidden").waitFor();
    assert.equal(await p.getByTestId("slot-10:00").count(), 0);
    await press(p.getByTestId("slot-10:30"), cfg);
    await btn(p, "로그인 후 예약 접수하기").waitFor();
    return "선점된 한 칸 제외 후 다음 칸 선택";
  },
  "busy",
);
add(
  "예약 복구",
  "/consult",
  "선생님이 없을 때 다른 상담 방식 확인",
  "빈 목록 안내 후 실시간 접수 이동",
  async (p, cfg) => {
    await p.getByText("지금 예약을 받는 선생님이 없어요.").waitFor();
    await press(link(main(p), "실시간 접수 확인"), cfg);
    return at(p, "/instant");
  },
  "empty",
);
add(
  "예약 복구",
  "/consult",
  "목록 조회 오류 후 다시 불러오기",
  "기존 화면에서 선생님 목록 복구",
  async (p, cfg) => {
    await press(btn(p, "예약 옵션 다시 불러오기"), cfg);
    await p.getByRole("button", { name: /은하 타로 선생님 선택/ }).waitFor();
    return "목록 재조회 성공";
  },
  "retry",
);
for (const kind of ["잘못된 이메일", "이메일 수정", "취소"]) {
  add(
    "회원 로그인",
    "/login",
    kind,
    {
      "잘못된 이메일": "입력 오류 안내",
      "이메일 수정": "이메일 보존 후 다시 편집",
      취소: "이메일 양식 닫힘",
    }[kind],
    async (p, cfg) => {
      await press(btn(p, "이메일로 로그인"), cfg);
      const input = p.locator("#customer-email");
      await input.waitFor();
      if (kind === "취소") {
        await press(btn(p, "취소"), cfg);
        await input.waitFor({ state: "hidden" });
        return "양식 닫힘";
      }
      await input.fill(kind === "이메일 수정" ? "user@example.invalid" : "wrong");
      await press(btn(p, "다음"), cfg);
      if (kind === "잘못된 이메일") {
        await p.getByText("이메일을 확인해 주세요.").waitFor();
        return "이메일 오류 안내 표시";
      }
      await press(btn(p, "이전 · 이메일 수정"), cfg);
      assert.equal(await input.inputValue(), "user@example.invalid");
      assert.ok(await input.isEditable());
      return "이메일 보존 · 편집 가능";
    },
  );
}
for (const old of ["/tarot", "/ai-conversations"]) {
  add(
    "기존 링크",
    old + "?roomId=example&question=private",
    old + " 즐겨찾기로 진입",
    "기존 매개변수 없이 선생님 찾기로 연결",
    async (p) => {
      await at(p, "/counselors");
      assert.ok(!/example|private/.test(p.url()));
      await main(p).getByText("선생님 찾기").first().waitFor();
      return "이전 정보 제거 후 선생님 찾기로 연결";
    },
  );
}
for (const [label, path] of [
  ["서비스 공지", "/notices"],
  ["정책 문서", "/policies"],
])
  navigate("고객센터", "/support", label, path);
assert.equal(tasks.length, 50);
const env = await localWorker(),
  results = [];
const one = async (cfg) => {
  let mode = "",
    attempts = 0;
  const p = await fixtureContext(env, cfg, async (r, u) => {
    if (mode === "busy" && u.pathname.endsWith("/get_booked_slots")) {
      await r.fulfill({ json: [{ booking_time: "10:00:00" }] });
      return true;
    }
    if (u.pathname === "/rest/v1/tarotists") {
      if (mode === "empty") {
        await r.fulfill({ json: [] });
        return true;
      }
      if (mode === "retry" && !attempts++) {
        await r.fulfill({ status: 400, json: { message: "offline" } });
        return true;
      }
    }
    return false;
  });
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  p.setDefaultTimeout(5500);
  for (const [i, t] of tasks.entries()) {
    if (process.env.CASES && !process.env.CASES.split(",").includes(String(i + 1))) continue;
    mode = t.mode;
    attempts = 0;
    errors.length = 0;
    const id = "B" + String(matrix.indexOf(cfg) * 50 + i + 1).padStart(3, "0");
    const row = {
      id,
      feature: t.feature,
      scenario:
        cfg.name +
        " " +
        cfg.width +
        "×" +
        cfg.height +
        " · " +
        t.url.split("?")[0] +
        " · " +
        t.scenario,
      expected: t.expected,
      actual: "",
      passed: false,
    };
    try {
      await p.goto(env.origin + t.url, { waitUntil: "load", timeout: 18000 });
      await p.waitForFunction(() =>
        [...document.querySelectorAll('button[aria-label="전체 메뉴"]')].some((b) =>
          Object.keys(b).some((k) => k.startsWith("__reactProps")),
        ),
      );
      if (cfg.app) await p.waitForFunction(() => Boolean(navigator.serviceWorker?.controller));
      row.actual = await t.run(p, cfg);
      await p.evaluate(
        () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
      );
      const check = await p.evaluate(() => [
        document.documentElement.scrollWidth - innerWidth,
        /AI 타로|AI 카드|AI 대화|페이지를 찾을 수 없어요|오류가 발생했어요/.test(
          document.body.innerText,
        ),
      ]);
      assert.ok(check[0] <= 1, "가로 넘침 " + check[0] + "px");
      assert.equal(check[1], false);
      assert.deepEqual(errors, []);
      row.passed = true;
    } catch (e) {
      row.actual = String(e.message).slice(0, 220);
      console.log(
        id,
        i + 1,
        row.scenario,
        row.actual.replaceAll("\n", " ").slice(0, 140),
        p.url().replace(env.origin, "").slice(0, 98),
      );
    }
    results.push(row);
  }
  await p.context().close();
};
try {
  const queue = matrix.filter(
    (m) => !process.env.WIDTHS || process.env.WIDTHS.split(",").includes(String(m.width)),
  );
  await Promise.all(
    Array.from({ length: 3 }, async () => {
      while (queue.length) await one(queue.shift());
    }),
  );
  results.sort((a, b) => a.id.localeCompare(b.id));
  fs.writeFileSync(
    process.env.DAON_BROWSER_REPORT || "browser-matrix.json",
    JSON.stringify(results, null, 2),
  );
  console.log("PASS", results.filter((r) => r.passed).length, "/", results.length);
  if (results.some((r) => !r.passed)) process.exitCode = 1;
} finally {
  await env.close();
}
