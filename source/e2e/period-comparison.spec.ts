import { type Page, type TestInfo } from "@playwright/test";
import { test, expect } from "./local-fixture";

const HARNESS = "/dev/period-comparison";

function isReducedProject(testInfo: TestInfo) {
  return testInfo.project.name.endsWith("-reduced-motion");
}

function isMobileProject(testInfo: TestInfo) {
  return testInfo.project.name.includes("-mobile");
}

async function open(page: Page, testInfo: TestInfo) {
  // 일부 러너에서 project 단위 reducedMotion 이 적용되지 않는 경우가 있어
  // 페이지 단위로 명시적으로 OS 설정을 에뮬레이션한다.
  await page.emulateMedia({
    reducedMotion: isReducedProject(testInfo) ? "reduce" : "no-preference",
  });
  await page.goto(HARNESS, { waitUntil: "load" });
  // 하이드레이션이 끝나기 전 클릭하면 토글이 반응하지 않으므로 대기한다.
  await expect(page.locator('main[data-hydrated="true"]')).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByTestId("period-comparison-host")).toHaveCount(1);
  await expect(page.getByTestId("period-comparison-host")).toBeVisible();
}

async function expectMotionState(page: Page, state: "normal" | "reduced") {
  await expect(page.getByTestId("reduce-motion-state")).toHaveText(state);
}

async function expectIdleAnimations(page: Page) {
  // The reduced-motion contract keeps 100ms color transitions. A transition
  // started just before the toggle can also finish at its original 200ms.
  // Assert eventual idle (including all animation types), not the click frame.
  await expect
    .poll(
      () =>
        page.evaluate(
          () =>
            document.getAnimations().filter((animation) => animation.playState === "running")
              .length,
        ),
      { timeout: 2_000, intervals: [50, 100, 200] },
    )
    .toBe(0);
}

/** 모션 감소 상태(앱 토글 또는 OS 설정)를 보장한다. */
async function ensureReduced(page: Page, testInfo: TestInfo) {
  if (!isReducedProject(testInfo)) {
    await page.getByRole("switch", { name: "애니메이션 줄이기" }).click();
  }
  await expectMotionState(page, "reduced");
}

test.describe("period-comparison 범례 + 모션 감소", () => {
  test("차트 패턴과 축이 완성 색상 토큰을 실제 SVG 색으로 적용한다", async ({ page }, testInfo) => {
    await open(page, testInfo);
    const chart = page.getByTestId("period-comparison-host");
    await expect(
      chart.locator(".recharts-xAxis .recharts-cartesian-axis-tick text").first(),
    ).toBeVisible();
    const colors = await chart.evaluate((host) => {
      const svg = host.querySelector("svg.recharts-surface")!;
      const probe = document.createElementNS("http://www.w3.org/2000/svg", "rect");
      // Read the resolved token, not an intermediate reduced-motion color transition.
      probe.style.setProperty("transition", "none", "important");
      svg.append(probe);
      const samples = [
        ["#slaPatternPrev rect", "fill", "--muted-foreground", "fillOpacity", "0.35"],
        ["#slaPatternPrev path", "stroke", "--foreground", "strokeOpacity", "1"],
        ["#slaPatternCurr rect", "fill", "--primary", "fillOpacity", "0.45"],
        ["#slaPatternCurr circle", "fill", "--gold", "fillOpacity", "1"],
        [".recharts-cartesian-grid line", "stroke", "--border", "strokeOpacity", "1"],
        [
          ".recharts-xAxis .recharts-cartesian-axis-tick text",
          "fill",
          "--muted-foreground",
          "fillOpacity",
          "1",
        ],
        [
          ".recharts-yAxis .recharts-cartesian-axis-tick text",
          "fill",
          "--muted-foreground",
          "fillOpacity",
          "1",
        ],
        [".recharts-bar-rectangle path", "stroke", "--foreground", "strokeOpacity", "0.6"],
      ] as const;
      const result = samples.map(([selector, property, token, opacity, expectedOpacity]) => {
        const element = host.querySelector(selector);
        if (!element) throw new Error(`Missing rendered chart element: ${selector}`);
        const value = getComputedStyle(host).getPropertyValue(token).trim();
        probe.style.setProperty(property, `var(${token})`);
        return {
          selector,
          validToken: CSS.supports("color", value),
          actual: getComputedStyle(element)[property],
          expected: getComputedStyle(probe)[property],
          opacity: getComputedStyle(element)[opacity],
          expectedOpacity,
        };
      });
      probe.remove();
      return result;
    });
    for (const sample of colors) {
      expect(sample.validToken, sample.selector).toBe(true);
      expect(sample.actual, sample.selector).toBe(sample.expected);
      expect(sample.opacity, sample.selector).toBe(sample.expectedOpacity);
    }
    await testInfo.attach("resolved-chart-colors", {
      body: JSON.stringify(colors, null, 2),
      contentType: "application/json",
    });
    await testInfo.attach("chart-color-review", {
      body: await chart.screenshot({ animations: "disabled" }),
      contentType: "image/png",
    });
  });

  test("수동 토글로 모션 감소를 켜도 범례 열기/닫기가 정상 동작한다", async ({
    page,
  }, testInfo) => {
    test.skip(!isMobileProject(testInfo), "외부 하단 범례는 모바일 폭 전용");
    test.skip(isReducedProject(testInfo), "OS 감소 상태는 별도 테스트에서 검증");
    await open(page, testInfo);
    await expectMotionState(page, "normal");

    const toggle = page.getByRole("switch", { name: "애니메이션 줄이기" });
    await toggle.click();
    await expectMotionState(page, "reduced");
    await expect(page.locator("html")).toHaveAttribute("data-reduce-motion", "true");

    const hide = page.getByRole("button", { name: "범례 숨기기" });
    await expect(hide).toBeVisible();
    await hide.click();

    const show = page.getByRole("button", { name: "범례 보기" });
    await expect(show).toBeVisible();
    // 닫은 뒤 포커스가 토글 버튼으로 복귀해야 한다.
    await expect(show).toBeFocused();

    await show.click();
    await expect(page.getByRole("button", { name: "범례 닫기" })).toBeVisible();
  });

  test("OS prefers-reduced-motion 에서도 범례 키보드 이동이 동작한다", async ({
    page,
  }, testInfo) => {
    test.skip(!isMobileProject(testInfo), "외부 하단 범례는 모바일 폭 전용");
    test.skip(!isReducedProject(testInfo), "OS 감소 프로젝트 전용");
    await open(page, testInfo);

    // OS 감소 상태이므로 앱 토글은 비활성 + 항상 reduced
    await expectMotionState(page, "reduced");

    const legend = page.getByRole("listbox").first();
    await legend.focus();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("option", { name: /최근 기간/ }).first()).toHaveAttribute(
      "aria-selected",
      "true",
    );

    const close = page.getByRole("button", { name: "범례 닫기" });
    await close.click();
    await expect(page.getByRole("button", { name: "범례 보기" })).toBeFocused();
  });

  test("모션 감소 상태에서 Tab/Enter 로 범례를 닫고 다시 열 수 있다", async ({
    page,
  }, testInfo) => {
    test.skip(!isMobileProject(testInfo), "외부 하단 범례는 모바일 폭 전용");
    await open(page, testInfo);
    await ensureReduced(page, testInfo);

    // 닫기 버튼까지 Tab 으로 이동해 Enter 로 닫는다.
    const close = page.getByRole("button", { name: "범례 닫기" });
    await close.focus();
    await expect(close).toBeFocused();
    await page.keyboard.press("Enter");

    // 닫히면 포커스가 "범례 보기" 토글로 복귀하고, Enter 로 다시 열 수 있다.
    const show = page.getByRole("button", { name: "범례 보기" });
    await expect(show).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("button", { name: "범례 숨기기" })).toBeVisible();

    // Shift+Tab 으로 되돌아온 뒤에도 Enter 가 동일하게 동작한다(숨기기).
    const hide = page.getByRole("button", { name: "범례 숨기기" });
    await hide.focus();
    await page.keyboard.press("Shift+Tab");
    await expect(hide).not.toBeFocused();
    await hide.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("button", { name: "범례 보기" })).toBeFocused();
  });

  test("모션 감소 상태에서 Tab 으로 범례 항목에 진입해 Enter 로 선택한다", async ({
    page,
  }, testInfo) => {
    test.skip(!isMobileProject(testInfo), "외부 하단 범례는 모바일 폭 전용");
    await open(page, testInfo);
    await ensureReduced(page, testInfo);

    const close = page.getByRole("button", { name: "범례 닫기" });
    await close.focus();
    // 닫기 버튼 다음 tab stop 은 범례 리스트의 활성 항목이어야 한다.
    await page.keyboard.press("Tab");
    const options = page.getByRole("option");
    await expect(options.first()).toBeFocused();

    // Enter 로 현재 활성 항목 선택 확정
    await page.keyboard.press("Enter");
    await expect(options.first()).toHaveAttribute("aria-selected", "true");

    // 화살표로 다음 항목으로 이동 후 Enter 로 선택 변경
    await page.keyboard.press("ArrowDown");
    await expect(options.nth(1)).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(options.nth(1)).toHaveAttribute("aria-selected", "true");
    await expect(options.first()).toHaveAttribute("aria-selected", "false");

    // Shift+Tab 으로 범례를 벗어나 닫기 버튼으로 돌아온다.
    await page.keyboard.press("Shift+Tab");
    await expect(close).toBeFocused();
  });

  test("시각 회귀: 뷰포트별 범례 열림 상태 스냅샷", async ({ page }, testInfo) => {
    await open(page, testInfo);
    if (isMobileProject(testInfo)) {
      for (const id of ["legend-toggle", "legend-close"]) {
        const bounds = await page.getByTestId(id).boundingBox();
        expect(bounds?.height, id).toBeGreaterThanOrEqual(44);
        expect(bounds?.width, id).toBeGreaterThanOrEqual(44);
      }
    }
    await expect(page.getByTestId("period-comparison-host")).toHaveScreenshot(
      `period-comparison-${testInfo.project.name}.png`,
    );
  });
});

test.describe("period-comparison 범례 ARIA 속성 (모션 감소)", () => {
  test("열기/닫기 시 aria-expanded / aria-controls / 포커스 이동이 올바르다", async ({
    page,
  }, testInfo) => {
    test.skip(!isMobileProject(testInfo), "외부 하단 범례는 모바일 폭 전용");
    await open(page, testInfo);
    await ensureReduced(page, testInfo);

    // 열림 상태: 토글은 aria-expanded=true, aria-controls 가 실제 범례 리스트를 가리킨다.
    const toggle = page.getByTestId("legend-toggle");
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    const legendId = await toggle.getAttribute("aria-controls");
    expect(legendId).toBeTruthy();
    const legend = page.locator(`[id="${legendId}"]`);
    await expect(legend).toBeVisible();
    await expect(legend).toHaveAttribute("role", "listbox");

    // 범례 영역은 region 으로 노출되고 안내문(aria-describedby)이 연결되어 있다.
    const region = page.locator(`[role="region"][aria-labelledby="${legendId}"]`);
    await expect(region).toBeVisible();
    await expect(region).toHaveAttribute("aria-labelledby", legendId!);
    const describedBy = await region.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    await expect(page.locator(`[id="${describedBy}"]`)).toHaveCount(1);

    // 닫기 버튼도 동일한 범례를 제어하며 열림 상태를 알린다.
    const close = page.getByTestId("legend-close");
    await expect(close).toHaveAttribute("aria-controls", legendId!);
    await expect(close).toHaveAttribute("aria-expanded", "true");

    // 활성 항목은 aria-activedescendant 로 연결되고 로빙 tabindex 를 사용한다.
    const activeId = await legend.getAttribute("aria-activedescendant");
    expect(activeId).toBeTruthy();
    await expect(page.locator(`[id="${activeId}"]`)).toHaveAttribute("tabindex", "0");

    // 닫으면 aria-expanded=false, 범례는 DOM 에서 제거되고 포커스는 토글로 복귀한다.
    await close.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(toggle).toBeFocused();
    await expect(legend).toHaveCount(0);

    // 다시 열면 aria-expanded=true 로 돌아오고 동일한 범례가 연결된다.
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator(`[id="${legendId}"]`)).toBeVisible();
  });
});

test.describe("period-comparison 설정 영속성", () => {
  test("애니메이션 줄이기 토글이 새로고침 후에도 유지된다", async ({ page }, testInfo) => {
    test.skip(isReducedProject(testInfo), "OS 감소 상태에서는 수동 토글 검증 불가");
    await open(page, testInfo);
    await expectMotionState(page, "normal");

    const toggle = page.getByRole("switch", { name: "애니메이션 줄이기" });
    await toggle.click();
    await expectMotionState(page, "reduced");

    // 새로고침 후에도 저장된 설정이 복원되어야 한다.
    await page.reload({ waitUntil: "load" });
    await expect(page.locator('main[data-hydrated="true"]')).toBeVisible({
      timeout: 30_000,
    });
    await expectMotionState(page, "reduced");
    await expect(page.locator("html")).toHaveAttribute("data-reduce-motion", "true");
    await expect(page.getByRole("switch", { name: "애니메이션 줄이기" })).toHaveAttribute(
      "aria-checked",
      "true",
    );

    // 다시 끄면 그 상태도 유지된다.
    await page.getByRole("switch", { name: "애니메이션 줄이기" }).click();
    await expectMotionState(page, "normal");
    await page.reload({ waitUntil: "load" });
    await expect(page.locator('main[data-hydrated="true"]')).toBeVisible({
      timeout: 30_000,
    });
    await expectMotionState(page, "normal");
    await expect(page.locator("html")).not.toHaveAttribute("data-reduce-motion", "true");
  });

  test("범례 열림/닫힘 상태가 재방문 후에도 유지된다", async ({ page }, testInfo) => {
    test.skip(!isMobileProject(testInfo), "외부 하단 범례는 모바일 폭 전용");
    await open(page, testInfo);

    await page.getByTestId("legend-close").click();
    await expect(page.getByTestId("legend-toggle")).toHaveAttribute("aria-expanded", "false");

    // 같은 브라우저 컨텍스트로 다시 방문(재방문)해도 닫힘 상태가 복원된다.
    await page.goto("about:blank");
    await open(page, testInfo);
    await expect(page.getByTestId("legend-toggle")).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByRole("listbox")).toHaveCount(0);

    // 다시 열고 새로고침하면 열림 상태가 복원된다.
    await page.getByTestId("legend-toggle").click();
    await page.reload({ waitUntil: "load" });
    await expect(page.locator('main[data-hydrated="true"]')).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.getByTestId("legend-toggle")).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByRole("listbox").first()).toBeVisible();
  });
});

// Read the duration of the actual completed transition. Sampling getAnimations()
// on a particular animation frame can miss short transitions in WebKit.
async function runTransition(page: Page, color: string) {
  return page
    .getByTestId("period-comparison-host")
    .locator(".pc-transition")
    .first()
    .evaluate(async (node, target) => {
      const el = node as HTMLElement;
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      void getComputedStyle(el).backgroundColor;
      return new Promise<{ engine: number; wall: number }>((resolve, reject) => {
        const start = performance.now();
        const finished = (event: TransitionEvent) => {
          if (event.target !== el || event.propertyName !== "background-color") return;
          cleanup();
          resolve({
            engine: Math.round(event.elapsedTime * 1000),
            wall: performance.now() - start,
          });
        };
        const timer = setTimeout(() => {
          cleanup();
          reject(new Error("Background transition did not finish"));
        }, 3000);
        const cleanup = () => {
          clearTimeout(timer);
          el.removeEventListener("transitionend", finished);
        };
        el.addEventListener("transitionend", finished);
        el.style.backgroundColor = target;
        void getComputedStyle(el).backgroundColor;
      });
    }, color);
}

test.describe("period-comparison 전환 지속 시간 (성능 타이밍)", () => {
  /** 첫 번째 .pc-transition 컨테이너의 계산된 transition-duration(ms). */
  async function computedDurationMs(page: Page) {
    return page.evaluate(() => {
      const el = document.querySelector(".pc-transition");
      if (!el) return -1;
      const raw = getComputedStyle(el).transitionDuration.split(",")[0]!.trim();
      return raw.endsWith("ms") ? parseFloat(raw) : Math.round(parseFloat(raw) * 1000);
    });
  }

  test("토글 OFF 는 200ms, ON 은 100ms 로 전환된다", async ({ page }, testInfo) => {
    test.skip(isReducedProject(testInfo), "OS 감소 상태에서는 200ms 비교 불가");
    await open(page, testInfo);
    await expectMotionState(page, "normal");

    expect(await computedDurationMs(page)).toBe(200);
    const normal = await runTransition(page, "rgb(1, 2, 3)");
    expect(normal.engine).toBe(200);
    expect(normal.wall).toBeGreaterThan(120);

    await page.getByRole("switch", { name: "애니메이션 줄이기" }).click();
    await expectMotionState(page, "reduced");

    expect(await computedDurationMs(page)).toBe(100);
    const reduced = await runTransition(page, "rgb(4, 5, 6)");
    expect(reduced.engine).toBe(100);
    expect(reduced.wall).toBeGreaterThan(30);
    await testInfo.attach("background-transition-timings", {
      body: JSON.stringify({ normal, reduced }),
      contentType: "application/json",
    });
  });

  test("OS prefers-reduced-motion 에서도 100ms 로 전환된다", async ({ page }, testInfo) => {
    test.skip(!isReducedProject(testInfo), "OS 감소 프로젝트 전용");
    await open(page, testInfo);
    await expectMotionState(page, "reduced");

    expect(await computedDurationMs(page)).toBe(100);
    const measured = await runTransition(page, "rgb(1, 2, 3)");
    expect(measured.engine).toBe(100);
    expect(measured.wall).toBeGreaterThan(30);
    await testInfo.attach("background-transition-timings", {
      body: JSON.stringify({ measured }),
      contentType: "application/json",
    });
  });
});

test.describe("period-comparison 최초 진입 (OS prefers-reduced-motion)", () => {
  // OS 에서 모션 감소가 켜진 채로 처음 접속하면,
  // 하이드레이션을 기다리지 않고도 이미 100ms 전환 + 애니메이션 비활성이
  // 적용되어 있어야 한다(200ms 가 잠깐 보이는 플래시가 없어야 한다).
  test("하이드레이션 전부터 100ms 전환과 애니메이션 비활성이 적용된다", async ({
    page,
  }, testInfo) => {
    test.skip(!isReducedProject(testInfo), "OS 감소 프로젝트 전용");
    await page.emulateMedia({ reducedMotion: "reduce" });
    // load 대신 domcontentloaded: React 하이드레이션 완료를 기다리지 않는다.
    await page.goto(HARNESS, { waitUntil: "domcontentloaded" });
    // 요소가 DOM 에 부착되는 즉시(아직 data-hydrated=false 일 수 있음) 검사한다.
    const target = page.locator(".pc-transition").first();
    await target.waitFor({ state: "attached", timeout: 30_000 });

    const early = await target.evaluate((el) => {
      const s = getComputedStyle(el);
      const ms = (raw: string) => {
        const v = raw.split(",")[0]!.trim();
        return v.endsWith("ms") ? parseFloat(v) : parseFloat(v) * 1000;
      };
      return {
        transitionDuration: ms(s.transitionDuration),
        animationDuration: ms(s.animationDuration),
        animationIterationCount: s.animationIterationCount.split(",")[0]!.trim(),
        transitionProperty: s.transitionProperty,
      };
    });
    expect(early.transitionDuration).toBe(100);
    expect(early.animationDuration).toBeLessThanOrEqual(1);
    expect(early.animationIterationCount).toBe("1");
    expect(early.transitionProperty).not.toContain("transform");

    // 하이드레이션 후에도 상태가 유지되는지 확인한다.
    await expect(page.locator('main[data-hydrated="true"]')).toBeVisible({
      timeout: 30_000,
    });
    await expectMotionState(page, "reduced");
    const late = await target.evaluate((el) =>
      getComputedStyle(el).transitionDuration.split(",")[0]!.trim(),
    );
    expect(late).toBe("0.1s");
  });
});

test.describe("period-comparison 모션 감소 computed style", () => {
  /** 지정한 셀렉터의 애니메이션/전환 계산 스타일을 읽는다. */
  async function computed(page: Page, selector: string) {
    return page.evaluate((sel: string) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const s = getComputedStyle(el);
      const ms = (raw: string) => {
        const v = raw.split(",")[0]!.trim();
        return v.endsWith("ms") ? parseFloat(v) : parseFloat(v) * 1000;
      };
      return {
        animationDuration: ms(s.animationDuration),
        animationIterationCount: s.animationIterationCount.split(",")[0]!.trim(),
        transitionDuration: ms(s.transitionDuration),
        transitionProperty: s.transitionProperty,
      };
    }, selector);
  }

  test("토글을 켜면 애니메이션이 비활성화되고 전환만 100ms 로 남는다", async ({
    page,
  }, testInfo) => {
    test.skip(isReducedProject(testInfo), "OS 감소 상태는 별도 테스트에서 검증");
    await open(page, testInfo);
    await expectMotionState(page, "normal");

    const before = await computed(page, ".pc-transition");
    expect(before?.transitionDuration).toBe(200);

    await page.getByRole("switch", { name: "애니메이션 줄이기" }).click();
    await expectMotionState(page, "reduced");

    const after = await computed(page, ".pc-transition");
    expect(after?.transitionDuration).toBe(100);
    // 애니메이션은 사실상 즉시 종료되고 1회만 실행된다.
    expect(after!.animationDuration).toBeLessThanOrEqual(1);
    expect(after!.animationIterationCount).toBe("1");
    // transform/height 같은 레이아웃 속성은 전환 대상에서 제외된다.
    expect(after!.transitionProperty).not.toContain("transform");
    expect(after!.transitionProperty).not.toContain("all");
  });

  test("OS prefers-reduced-motion 에서도 애니메이션이 비활성화된다", async ({ page }, testInfo) => {
    test.skip(!isReducedProject(testInfo), "OS 감소 프로젝트 전용");
    await open(page, testInfo);
    await expectMotionState(page, "reduced");

    const s = await computed(page, ".pc-transition");
    expect(s?.transitionDuration).toBe(100);
    expect(s!.animationDuration).toBeLessThanOrEqual(1);
    expect(s!.animationIterationCount).toBe("1");
    expect(s!.transitionProperty).not.toContain("transform");
  });
});

test.describe("period-comparison 범례 전환 레이아웃 안정성 (CLS)", () => {
  /** 콜백 실행 동안 발생한 layout-shift 점수 합계를 측정한다. */
  async function measureCls(page: Page, action: () => Promise<void>) {
    await page.evaluate(() => {
      const w = window as unknown as { __cls?: number; __clsObs?: PerformanceObserver };
      w.__cls = 0;
      w.__clsObs?.disconnect();
      const obs = new PerformanceObserver((list) => {
        for (const entry of list.getEntries() as unknown as Array<{
          value: number;
          hadRecentInput: boolean;
        }>) {
          if (!entry.hadRecentInput) w.__cls = (w.__cls ?? 0) + entry.value;
        }
      });
      obs.observe({ type: "layout-shift", buffered: false });
      w.__clsObs = obs;
    });

    await action();
    // 전환이 끝나고 남은 시프트 엔트리까지 수집될 시간을 준다.
    await page.waitForTimeout(600);

    return page.evaluate(() => {
      const w = window as unknown as { __cls?: number; __clsObs?: PerformanceObserver };
      w.__clsObs?.takeRecords();
      w.__clsObs?.disconnect();
      return w.__cls ?? 0;
    });
  }

  test("범례 열기/닫기 반복 시 누적 레이아웃 시프트가 임계치 미만이다", async ({
    page,
  }, testInfo) => {
    test.skip(!isMobileProject(testInfo), "외부 하단 범례는 모바일 폭 전용");
    test.skip(
      testInfo.project.name.startsWith("chromium") === false,
      "layout-shift PerformanceObserver 는 Chromium 전용",
    );
    await open(page, testInfo);

    const toggle = page.getByTestId("legend-toggle");
    const cls = await measureCls(page, async () => {
      for (let i = 0; i < 3; i++) {
        await page.getByTestId("legend-close").click();
        await expect(toggle).toHaveAttribute("aria-expanded", "false");
        await toggle.click();
        await expect(toggle).toHaveAttribute("aria-expanded", "true");
      }
    });

    // 사용자 조작 직후 시프트는 hadRecentInput 으로 제외되므로 사실상 0 에 가까워야 한다.
    expect(cls).toBeLessThan(0.1);
  });

  test("모션 감소 상태에서도 범례 전환의 레이아웃 시프트가 늘어나지 않는다", async ({
    page,
  }, testInfo) => {
    test.skip(!isMobileProject(testInfo), "외부 하단 범례는 모바일 폭 전용");
    test.skip(
      testInfo.project.name.startsWith("chromium") === false,
      "layout-shift PerformanceObserver 는 Chromium 전용",
    );
    await open(page, testInfo);
    await ensureReduced(page, testInfo);

    const toggle = page.getByTestId("legend-toggle");
    const cls = await measureCls(page, async () => {
      await page.getByTestId("legend-close").click();
      await expect(toggle).toHaveAttribute("aria-expanded", "false");
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-expanded", "true");
    });

    expect(cls).toBeLessThan(0.1);
  });
});

test.describe("period-comparison 토글 즉시 반영 (새로고침 없음)", () => {
  /** 현재 .pc-transition 의 전환/애니메이션 계산값을 읽는다. */
  async function snapshotStyle(page: Page) {
    return page.evaluate(() => {
      const el = document.querySelector(".pc-transition");
      if (!el) return null;
      const s = getComputedStyle(el);
      const ms = (raw: string) => {
        const v = raw.split(",")[0]!.trim();
        return v.endsWith("ms") ? parseFloat(v) : parseFloat(v) * 1000;
      };
      return {
        transitionDuration: ms(s.transitionDuration),
        animationDuration: ms(s.animationDuration),
      };
    });
  }

  test("토글을 켜는 즉시(새로고침 없이) 전환이 100ms 로 줄고 애니메이션이 꺼진다", async ({
    page,
  }, testInfo) => {
    test.skip(isReducedProject(testInfo), "OS 감소 상태에서는 전/후 비교 불가");
    await open(page, testInfo);
    await expectMotionState(page, "normal");

    const before = await snapshotStyle(page);
    expect(before?.transitionDuration).toBe(200);

    const toggle = page.getByRole("switch", { name: "애니메이션 줄이기" });
    await toggle.click();

    // 새로고침 없이 즉시 DOM 속성과 계산 스타일이 갱신되어야 한다.
    await expect(page.locator("html")).toHaveAttribute("data-reduce-motion", "true");
    await expectMotionState(page, "reduced");
    await expect
      .poll(async () => (await snapshotStyle(page))?.transitionDuration, {
        timeout: 2000,
      })
      .toBe(100);
    const after = await snapshotStyle(page);
    expect(after!.animationDuration).toBeLessThanOrEqual(1);

    // 실제 실행되는 전환 타이밍도 즉시 100ms 로 적용된다.
    expect((await runTransition(page, "rgb(7, 8, 9)")).engine).toBe(100);
  });

  test("토글을 다시 끄면 새로고침 없이 200ms 로 즉시 복귀한다", async ({ page }, testInfo) => {
    test.skip(isReducedProject(testInfo), "OS 감소 상태에서는 복귀 검증 불가");
    await open(page, testInfo);

    const toggle = page.getByRole("switch", { name: "애니메이션 줄이기" });
    await toggle.click();
    await expectMotionState(page, "reduced");
    await expect.poll(async () => (await snapshotStyle(page))?.transitionDuration).toBe(100);

    await toggle.click();
    await expectMotionState(page, "normal");
    await expect(page.locator("html")).not.toHaveAttribute("data-reduce-motion", "true");
    await expect
      .poll(async () => (await snapshotStyle(page))?.transitionDuration, {
        timeout: 2000,
      })
      .toBe(200);
  });
});

test.describe("period-comparison OS 설정 실행 중 토글", () => {
  /** .pc-transition 의 전환/애니메이션 계산값을 읽는다. */
  async function styleOf(page: Page) {
    return page
      .locator(".pc-transition")
      .first()
      .evaluate((el) => {
        const s = getComputedStyle(el);
        const ms = (raw: string) => {
          const v = raw.split(",")[0]!.trim();
          return v.endsWith("ms") ? parseFloat(v) : parseFloat(v) * 1000;
        };
        return {
          transitionDuration: ms(s.transitionDuration),
          animationDuration: ms(s.animationDuration),
          animationIterationCount: s.animationIterationCount.split(",")[0]!.trim(),
          transitionProperty: s.transitionProperty,
        };
      });
  }

  test("실행 중 prefers-reduced-motion 을 켜고 끄면 새로고침 없이 즉시 반영된다", async ({
    page,
  }, testInfo) => {
    test.skip(isReducedProject(testInfo), "일반 프로젝트에서 전/후를 비교한다");
    await open(page, testInfo);
    await expectMotionState(page, "normal");
    expect((await styleOf(page)).transitionDuration).toBe(200);

    // 브라우저 설정만 바꾼다(앱 토글은 건드리지 않음).
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect
      .poll(async () => (await styleOf(page)).transitionDuration, {
        timeout: 2000,
      })
      .toBe(100);

    const reduced = await styleOf(page);
    expect(reduced.animationDuration).toBeLessThanOrEqual(1);
    expect(reduced.animationIterationCount).toBe("1");
    expect(reduced.transitionProperty).not.toContain("transform");
    expect(reduced.transitionProperty).not.toContain("all");
    // 앱 UI 도 OS 값을 즉시 반영한다.
    await expectMotionState(page, "reduced");

    // 실제 실행되는 전환 타이밍도 즉시 100ms 다.
    expect((await runTransition(page, "rgb(11, 12, 13)")).engine).toBe(100);

    // 다시 끄면 200ms 로 복귀한다.
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await expect
      .poll(async () => (await styleOf(page)).transitionDuration, {
        timeout: 2000,
      })
      .toBe(200);
    await expectMotionState(page, "normal");
  });
});

test.describe("period-comparison 소형 모바일(375x667) 최초 진입", () => {
  test("reduced-motion 으로 진입하면 처음부터 100ms 전환만 사용한다", async ({
    page,
  }, testInfo) => {
    test.skip(!isMobileProject(testInfo), "모바일 프로젝트에서만 실행");
    await page.setViewportSize({ width: 375, height: 667 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(HARNESS, { waitUntil: "domcontentloaded" });

    const target = page.locator(".pc-transition").first();
    await target.waitFor({ state: "attached", timeout: 30_000 });

    const early = await target.evaluate((el) => {
      const s = getComputedStyle(el);
      const ms = (raw: string) => {
        const v = raw.split(",")[0]!.trim();
        return v.endsWith("ms") ? parseFloat(v) : parseFloat(v) * 1000;
      };
      return {
        transitionDuration: ms(s.transitionDuration),
        animationDuration: ms(s.animationDuration),
        animationIterationCount: s.animationIterationCount.split(",")[0]!.trim(),
        transitionProperty: s.transitionProperty,
      };
    });
    // 200ms 플래시 없이 처음부터 감소 값이어야 한다.
    expect(early.transitionDuration).toBe(100);
    expect(early.animationDuration).toBeLessThanOrEqual(1);
    expect(early.animationIterationCount).toBe("1");
    expect(early.transitionProperty).not.toContain("transform");

    await expect(page.locator('main[data-hydrated="true"]')).toBeVisible({
      timeout: 30_000,
    });
    await expectMotionState(page, "reduced");
    expect((await styleOfFirst(page)).transitionDuration).toBe(100);
  });
});

/** 첫 번째 .pc-transition 요소의 전환 계산값. */
async function styleOfFirst(page: Page) {
  return page
    .locator(".pc-transition")
    .first()
    .evaluate((el) => {
      const s = getComputedStyle(el);
      const v = s.transitionDuration.split(",")[0]!.trim();
      return {
        transitionDuration: v.endsWith("ms") ? parseFloat(v) : parseFloat(v) * 1000,
      };
    });
}

test.describe("reduced-motion 접근성 · 성능 지표", () => {
  test("포커스 링이 유지되고 스크린리더 읽기 순서가 보존되며 레이아웃 시프트가 없다", async ({
    page,
  }, testInfo) => {
    test.skip(!isMobileProject(testInfo), "외부 하단 범례는 모바일 폭 전용");
    await open(page, testInfo);
    await ensureReduced(page, testInfo);

    const toggle = page.getByTestId("legend-toggle");
    const close = page.getByTestId("legend-close");

    // 1) 포커스 링: 키보드 포커스 시 outline 또는 box-shadow 가 남아 있어야 한다.
    // 프로그래매틱 focus() 는 :focus-visible 을 켜지 않으므로 Tab 으로 이동한다.
    await toggle.focus();
    for (let i = 0; i < 8 && !(await close.evaluate((el) => el === document.activeElement)); i++) {
      await page.keyboard.press("Tab");
    }
    await expect(close).toBeFocused();
    const ring = await close.evaluate((el) => {
      const s = getComputedStyle(el);
      return {
        outlineWidth: parseFloat(s.outlineWidth || "0"),
        outlineStyle: s.outlineStyle,
        boxShadow: s.boxShadow,
      };
    });
    const hasRing =
      (ring.outlineWidth > 0 && ring.outlineStyle !== "none") ||
      (ring.boxShadow !== "none" && ring.boxShadow !== "");
    expect(hasRing).toBe(true);

    // 2) 스크린리더 읽기 순서: 범례 영역 → 토글 → 리스트박스 순서가 DOM 순서와 일치한다.
    const order = await page.evaluate(() => {
      const nodes = Array.from(
        document.querySelectorAll(
          '[data-testid="legend-toggle"],[data-testid="legend-close"],[role="listbox"],[role="option"]',
        ),
      );
      return nodes.map((n) => n.getAttribute("data-testid") ?? n.getAttribute("role") ?? "");
    });
    expect(order.indexOf("legend-toggle")).toBeLessThan(order.indexOf("listbox"));
    expect(order.indexOf("listbox")).toBeLessThan(order.indexOf("option"));
    // aria 연결이 유지되어 읽기 맥락이 끊기지 않는다.
    const controls = await toggle.getAttribute("aria-controls");
    expect(controls).toBeTruthy();
    await expect(page.locator(`[id="${controls}"]`)).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");

    // 3) 닫은 뒤에도 포커스가 사라지지 않고 토글로 이동한다(포커스 유실 방지).
    await page.keyboard.press("Enter");
    await expect(toggle).toBeFocused();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    const ringAfter = await toggle.evaluate((el) => {
      const s = getComputedStyle(el);
      return (
        (parseFloat(s.outlineWidth || "0") > 0 && s.outlineStyle !== "none") ||
        (s.boxShadow !== "none" && s.boxShadow !== "")
      );
    });
    expect(ringAfter).toBe(true);

    // 4) 레이아웃 시프트(Chromium 한정): 전환 중 CLS 가 임계치 미만.
    if (testInfo.project.name.startsWith("chromium")) {
      const cls = await page.evaluate(async () => {
        let score = 0;
        const obs = new PerformanceObserver((list) => {
          for (const e of list.getEntries() as unknown as Array<{
            value: number;
            hadRecentInput: boolean;
          }>) {
            if (!e.hadRecentInput) score += e.value;
          }
        });
        obs.observe({ type: "layout-shift", buffered: false });
        const t = document.querySelector<HTMLElement>('[data-testid="legend-toggle"]');
        t?.click();
        await new Promise((r) => setTimeout(r, 400));
        t?.click();
        await new Promise((r) => setTimeout(r, 600));
        obs.takeRecords();
        obs.disconnect();
        return score;
      });
      expect(cls).toBeLessThan(0.1);
    }
  });
});

test.describe("reduced-motion 전체 레이아웃 Tab 순회", () => {
  test("Tab 으로 레이아웃 전체를 DOM 순서대로 포커스하며 포커스 링과 aria 속성이 올바르다", async ({
    page,
  }, testInfo) => {
    await open(page, testInfo);
    await ensureReduced(page, testInfo);

    // 문서 처음부터 Tab 순회를 시작한다.
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur();
      document.body.focus();
    });

    type Stop = {
      testid: string | null;
      role: string | null;
      tag: string;
      name: string;
      domIndex: number;
      tabIndex: number;
      ring: boolean;
      ariaExpanded: string | null;
      ariaControls: string | null;
      controlsResolved: boolean;
      ariaHiddenAncestor: boolean;
    };

    const stops: Stop[] = [];
    const seen = new Set<string>();

    for (let i = 0; i < 40; i++) {
      await page.keyboard.press("Tab");
      const stop = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        if (!el || el === document.body) return null;
        const s = getComputedStyle(el);
        const all = Array.from(document.querySelectorAll<HTMLElement>("*"));
        // 접근 가능한 이름: aria-label → aria-labelledby → <label for> → 텍스트 → title
        const labelledby = el.getAttribute("aria-labelledby");
        const forLabel = el.id
          ? document.querySelector(`label[for="${el.id}"]`)?.textContent
          : null;
        const label =
          el.getAttribute("aria-label") ??
          (labelledby ? (document.getElementById(labelledby)?.textContent ?? "") : null) ??
          forLabel ??
          (el.textContent || "").trim() ??
          "";
        const resolvedName = (label || "").trim() || el.getAttribute("title") || "";
        const controls = el.getAttribute("aria-controls");
        return {
          testid: el.getAttribute("data-testid"),
          role: el.getAttribute("role"),
          tag: el.tagName.toLowerCase(),
          name: resolvedName.slice(0, 40),
          domIndex: all.indexOf(el),
          tabIndex: el.tabIndex,
          ring:
            (parseFloat(s.outlineWidth || "0") > 0 && s.outlineStyle !== "none") ||
            (s.boxShadow !== "none" && s.boxShadow !== ""),
          ariaExpanded: el.getAttribute("aria-expanded"),
          ariaControls: controls,
          // Radix 등 일부 컴포넌트는 닫힌 동안 대상 노드를 언마운트하므로
          // 펼쳐진(aria-expanded="true") 경우에만 id 해석을 요구한다.
          controlsResolved:
            controls && el.getAttribute("aria-expanded") !== "false"
              ? !!document.querySelector(`[id="${controls}"]`)
              : true,
          ariaHiddenAncestor: !!el.closest('[aria-hidden="true"]'),
        } satisfies Stop;
      });
      if (!stop) {
        // 포커스가 잠시 브라우저 UI 로 빠질 수 있으므로 곧바로 종료하지 않는다.
        if (stops.length > 0) break;
        continue;
      }
      const key = `${stop.tag}:${stop.domIndex}`;
      if (seen.has(key)) break; // 순환하면 종료(브라우저 UI 로 빠져나간 경우 포함)
      seen.add(key);
      stops.push(stop);
    }

    // 최소한 모션 토글 + 범례 관련 컨트롤은 순회에 포함되어야 한다.
    expect(stops.length).toBeGreaterThanOrEqual(2);

    for (const s of stops) {
      // 1) 모든 정지점에 접근 가능한 이름이 있어야 한다.
      expect(s.name.length, `이름 없는 포커스 대상: ${s.tag}#${s.domIndex}`).toBeGreaterThan(0);
      // 2) 포커스 링(outline 또는 box-shadow)이 보여야 한다.
      expect(s.ring, `포커스 링 없음: ${s.name || s.tag}`).toBe(true);
      // 3) 양수 tabIndex 로 순서를 뒤틀지 않아야 한다.
      expect(s.tabIndex).toBeLessThanOrEqual(0);
      // 4) aria-hidden 하위 요소는 포커스를 받으면 안 된다.
      expect(s.ariaHiddenAncestor, `aria-hidden 내부 포커스: ${s.name}`).toBe(false);
      // 5) aria-controls 는 실제 존재하는 id 를 가리켜야 한다.
      expect(s.controlsResolved, `깨진 aria-controls: ${s.ariaControls}`).toBe(true);
      // 6) aria-expanded 는 boolean 문자열이어야 한다.
      if (s.ariaExpanded !== null) {
        expect(["true", "false"]).toContain(s.ariaExpanded);
      }
    }

    // 7) Tab 순서가 DOM 순서와 일치해야 한다(시각 순서와 읽기 순서 불일치 방지).
    const domOrder = stops.map((s) => s.domIndex);
    expect(domOrder).toEqual([...domOrder].sort((a, b) => a - b));

    // 8) 모션 감소 상태가 순회 중에도 유지된다.
    await expectMotionState(page, "reduced");
  });

  test("Shift+Tab 역순회가 정순 Tab 순서를 그대로 되짚는다", async ({ page }, testInfo) => {
    await open(page, testInfo);
    await ensureReduced(page, testInfo);

    // DOM 인덱스는 포털/리렌더로 흔들릴 수 있어 안정적인 서명으로 식별한다.
    const identify = () =>
      page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        if (!el || el === document.body) return null;
        const name =
          el.getAttribute("data-testid") ??
          el.getAttribute("aria-label") ??
          (el.textContent ?? "").trim().slice(0, 30);
        return `${el.tagName.toLowerCase()}|${el.getAttribute("role") ?? ""}|${name}`;
      });

    // 매 순회를 동일 지점에서 시작하도록 문서의 첫 포커스 가능한 요소로 되돌린다.
    const resetFocus = async () => {
      await page.evaluate(() => {
        (document.activeElement as HTMLElement | null)?.blur();
        const first = document.querySelector<HTMLElement>(
          'a[href],button:not([disabled]),select,input:not([disabled]),[tabindex]:not([tabindex="-1"])',
        );
        first?.focus();
      });
    };

    const tabThroughForward = async (steps: number) => {
      const seq: string[] = [];
      for (let i = 0; i < steps + 4 && seq.length < steps; i++) {
        await page.keyboard.press("Tab");
        const id = await identify();
        if (id === null) {
          if (seq.length > 0) break;
          continue;
        }
        if (seq.includes(id)) break;
        seq.push(id);
      }
      return seq;
    };

    await resetFocus();
    const forward = await tabThroughForward(4);
    expect(forward.length).toBeGreaterThanOrEqual(2);

    // 같은 지점까지 다시 정순 이동한 뒤 Shift+Tab 으로 되짚는다.
    await resetFocus();
    const replay = await tabThroughForward(forward.length);
    expect(replay).toEqual(forward);

    const backward: string[] = [forward.at(-1)!];
    for (let i = 0; i < forward.length - 1; i++) {
      await page.keyboard.press("Shift+Tab");
      const id = await identify();
      if (id === null) break;
      backward.push(id);
    }

    expect(backward).toEqual([...forward].reverse().slice(0, backward.length));
  });
});

/** 실데이터 모드로 하네스를 연다(데이터가 없으면 고정 데이터로 폴백). */
async function openLive(page: Page, testInfo: TestInfo) {
  await page.emulateMedia({
    reducedMotion: isReducedProject(testInfo) ? "reduce" : "no-preference",
  });
  await page.goto(`${HARNESS}?data=live`, { waitUntil: "load" });
  await expect(page.locator('main[data-hydrated="true"]')).toBeVisible({
    timeout: 30_000,
  });
  const main = page.locator("main[data-source]");
  await expect(main).not.toHaveAttribute("data-source", "loading", {
    timeout: 30_000,
  });
  return (await main.getAttribute("data-source")) ?? "fixture";
}

test.describe("period-comparison 실데이터 렌더", () => {
  test("실제 데이터로 전환해도 차트와 범례가 올바르게 렌더된다", async ({ page }, testInfo) => {
    const source = await openLive(page, testInfo);
    const rowCount = Number(
      (await page.locator("main[data-source]").getAttribute("data-row-count")) ?? "0",
    );
    testInfo.annotations.push({ type: "data-source", description: source });
    testInfo.annotations.push({ type: "row-count", description: String(rowCount) });
    // 관리자 화면과 동일한 원본 데이터를 서버에서 직접 읽어오므로
    // 알림 레코드가 하나라도 있으면 반드시 live 로 렌더돼야 한다.
    if (rowCount > 0) expect(source).toBe("live");

    const host = page.getByTestId("period-comparison-host");
    await expect(host).toBeVisible();

    // 1) 차트가 실제로 그려진다(막대/도형이 하나 이상).
    const shapes = host.locator("svg rect, svg path, [role='img'] rect");
    await expect(shapes.first()).toBeVisible();
    expect(await shapes.count()).toBeGreaterThan(0);

    // 2) 지표 텍스트가 NaN/undefined 없이 렌더된다.
    const text = (await host.innerText()).replace(/\s+/g, " ");
    expect(text).not.toMatch(/NaN|undefined|Infinity/);
    expect(text.length).toBeGreaterThan(10);

    // 3) 범례가 렌더된다. 모바일 폭에서는 listbox/option, 그 외에는 SVG 내부 범례.
    const options = page.getByRole("option");
    if (isMobileProject(testInfo)) {
      expect(await options.count()).toBeGreaterThan(0);
      for (const opt of await options.all()) {
        await expect(opt).toHaveAttribute("aria-selected", /true|false/);
      }
    } else {
      expect(text).toContain("최근 기간");
      expect(text).toContain("직전 기간");
    }

    // 4) 모션 감소로 전환해도 차트/범례가 그대로 유지된다.
    await ensureReduced(page, testInfo);
    await expect(shapes.first()).toBeVisible();
    if (isMobileProject(testInfo)) {
      expect(await page.getByRole("option").count()).toBeGreaterThan(0);
    }
    expect((await host.innerText()).replace(/\s+/g, " ")).not.toMatch(/NaN|undefined/);
  });
});

test.describe("reduced-motion 렌더 성능 · CPU 예산", () => {
  test("모션 감소 상태의 전체 렌더 시간과 CPU 사용량이 예산 안에 든다", async ({
    page,
  }, testInfo) => {
    test.skip(!testInfo.project.name.startsWith("chromium"), "CDP 성능 메트릭은 Chromium 전용");

    // 모션 감소 설정을 먼저 저장해 최초 렌더부터 감소 상태가 되게 한다.
    await open(page, testInfo);
    await ensureReduced(page, testInfo);

    const client = await page.context().newCDPSession(page);
    await client.send("Performance.enable");
    const before = await client.send("Performance.getMetrics");
    const metric = (list: { metrics: { name: string; value: number }[] }, name: string) =>
      list.metrics.find((m) => m.name === name)?.value ?? 0;

    const started = Date.now();
    await page.reload({ waitUntil: "load" });
    await expect(page.locator('main[data-hydrated="true"]')).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.getByTestId("period-comparison-host")).toBeVisible();
    await expectMotionState(page, "reduced");
    const wallMs = Date.now() - started;

    const after = await client.send("Performance.getMetrics");
    const cpuMs = (metric(after, "TaskDuration") - metric(before, "TaskDuration")) * 1000;
    const scriptMs = (metric(after, "ScriptDuration") - metric(before, "ScriptDuration")) * 1000;
    const layoutMs = (metric(after, "LayoutDuration") - metric(before, "LayoutDuration")) * 1000;

    // 브라우저 내부 타이밍(내비게이션 → 렌더 완료)도 함께 측정한다.
    const paint = await page.evaluate(() => {
      const nav = performance.getEntriesByType("navigation")[0] as
        | PerformanceNavigationTiming
        | undefined;
      const fcp = performance.getEntriesByName("first-contentful-paint").at(0)?.startTime;
      return {
        domContentLoaded: nav?.domContentLoadedEventEnd ?? 0,
        loadEnd: nav?.loadEventEnd ?? 0,
        fcp: fcp ?? 0,
      };
    });

    testInfo.annotations.push({
      type: "perf",
      description: `wall=${wallMs}ms fcp=${Math.round(paint.fcp)}ms cpu=${Math.round(cpuMs)}ms script=${Math.round(scriptMs)}ms layout=${Math.round(layoutMs)}ms`,
    });

    // 회귀 감지를 위한 넉넉한 예산(dev 서버 기준).
    expect(wallMs).toBeLessThan(15_000);
    expect(paint.fcp).toBeLessThan(10_000);
    expect(cpuMs).toBeLessThan(10_000);
    expect(layoutMs).toBeLessThan(2_000);

    // 모션 감소 상태에서는 재생 중인 애니메이션이 남아 있지 않아야 한다(유휴 CPU 절감).
    await expectIdleAnimations(page);
    await client.detach();
  });
});

test.describe("실데이터 경로 ARIA · Tab 순회", () => {
  test("실데이터(comparePeriods)로 렌더해도 aria-expanded / aria-controls 가 올바르다", async ({
    page,
  }, testInfo) => {
    test.skip(!isMobileProject(testInfo), "외부 하단 범례는 모바일 폭 전용");
    const source = await openLive(page, testInfo);
    testInfo.annotations.push({ type: "data-source", description: source });
    await ensureReduced(page, testInfo);

    const toggle = page.getByTestId("legend-toggle");
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    const legendId = await toggle.getAttribute("aria-controls");
    expect(legendId).toBeTruthy();
    const legend = page.locator(`[id="${legendId}"]`);
    await expect(legend).toBeVisible();
    await expect(legend).toHaveAttribute("role", "listbox");

    // 실데이터에서도 옵션이 존재하고 aria-selected 가 boolean 이어야 한다.
    const options = page.getByRole("option");
    expect(await options.count()).toBeGreaterThan(0);
    for (const opt of await options.all()) {
      await expect(opt).toHaveAttribute("aria-selected", /^(true|false)$/);
    }

    // 활성 항목 연결 + 로빙 tabindex
    const activeId = await legend.getAttribute("aria-activedescendant");
    expect(activeId).toBeTruthy();
    await expect(page.locator(`[id="${activeId}"]`)).toHaveAttribute("tabindex", "0");

    // 닫기 → 열기 왕복에서 상태와 포커스 복귀가 유지된다.
    const close = page.getByTestId("legend-close");
    await expect(close).toHaveAttribute("aria-controls", legendId!);
    await close.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(toggle).toBeFocused();
    await expect(legend).toHaveCount(0);
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator(`[id="${legendId}"]`)).toBeVisible();
  });

  test("실데이터 경로에서 Tab 순회가 DOM 순서를 따르고 포커스 링·aria 속성이 유효하다", async ({
    page,
  }, testInfo) => {
    const source = await openLive(page, testInfo);
    testInfo.annotations.push({ type: "data-source", description: source });
    await ensureReduced(page, testInfo);

    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur();
      document.body.focus();
    });

    const stops: Array<{
      tag: string;
      name: string;
      domIndex: number;
      tabIndex: number;
      ring: boolean;
      ariaExpanded: string | null;
      ariaControls: string | null;
      controlsResolved: boolean;
      ariaHiddenAncestor: boolean;
    }> = [];
    const seen = new Set<string>();

    for (let i = 0; i < 40; i++) {
      await page.keyboard.press("Tab");
      const stop = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        if (!el || el === document.body) return null;
        const s = getComputedStyle(el);
        const all = Array.from(document.querySelectorAll<HTMLElement>("*"));
        const labelledby = el.getAttribute("aria-labelledby");
        const forLabel = el.id
          ? document.querySelector(`label[for="${el.id}"]`)?.textContent
          : null;
        const name = (
          el.getAttribute("aria-label") ??
          (labelledby ? (document.getElementById(labelledby)?.textContent ?? "") : null) ??
          forLabel ??
          (el.textContent || "").trim() ??
          ""
        ).trim();
        const controls = el.getAttribute("aria-controls");
        return {
          tag: el.tagName.toLowerCase(),
          name: (name || el.getAttribute("title") || "").slice(0, 40),
          domIndex: all.indexOf(el),
          tabIndex: el.tabIndex,
          ring:
            (parseFloat(s.outlineWidth || "0") > 0 && s.outlineStyle !== "none") ||
            (s.boxShadow !== "none" && s.boxShadow !== ""),
          ariaExpanded: el.getAttribute("aria-expanded"),
          ariaControls: controls,
          controlsResolved:
            controls && el.getAttribute("aria-expanded") !== "false"
              ? !!document.querySelector(`[id="${controls}"]`)
              : true,
          ariaHiddenAncestor: !!el.closest('[aria-hidden="true"]'),
        };
      });
      if (!stop) {
        if (stops.length > 0) break;
        continue;
      }
      const key = `${stop.tag}:${stop.domIndex}`;
      if (seen.has(key)) break;
      seen.add(key);
      stops.push(stop);
    }

    expect(stops.length).toBeGreaterThanOrEqual(2);
    for (const s of stops) {
      expect(s.name.length, `이름 없는 포커스 대상: ${s.tag}`).toBeGreaterThan(0);
      expect(s.ring, `포커스 링 없음: ${s.name || s.tag}`).toBe(true);
      expect(s.tabIndex).toBeLessThanOrEqual(0);
      expect(s.ariaHiddenAncestor, `aria-hidden 내부 포커스: ${s.name}`).toBe(false);
      expect(s.controlsResolved, `깨진 aria-controls: ${s.ariaControls}`).toBe(true);
      if (s.ariaExpanded !== null) {
        expect(["true", "false"]).toContain(s.ariaExpanded);
      }
    }

    const domOrder = stops.map((s) => s.domIndex);
    expect(domOrder).toEqual([...domOrder].sort((a, b) => a - b));
    await expectMotionState(page, "reduced");
  });
});

test.describe("실데이터 모션 감소 전환 렌더 · 포커스 · ARIA", () => {
  test("실데이터에서 모션 감소로 전환해도 차트·범례·지표가 동일하게 렌더되고 포커스 링/ARIA 가 유효하다", async ({
    page,
  }, testInfo) => {
    await openLive(page, testInfo);
    // 실데이터는 서버 함수 응답 후 한 번 더 갱신되므로 값이 안정될 때까지 기다린다.
    const main = page.locator("main[data-source]");
    await expect
      .poll(async () => main.getAttribute("data-source"), { timeout: 15_000 })
      .not.toBe("loading");
    await page.waitForTimeout(500);
    const source = (await main.getAttribute("data-source")) ?? "fixture";
    const rowCount = Number((await main.getAttribute("data-row-count")) ?? "0");
    testInfo.annotations.push({ type: "data-source", description: source });
    if (rowCount > 0) expect(source).toBe("live");

    const host = page.getByTestId("period-comparison-host");
    await expect(host).toBeVisible();

    const snapshot = async () => ({
      shapes: await host.locator("svg rect, svg path").count(),
      options: await page.getByRole("option").count(),
      text: (await host.innerText()).replace(/\s+/g, " ").trim(),
    });

    const before = await snapshot();
    expect(before.shapes).toBeGreaterThan(0);
    expect(before.text).not.toMatch(/NaN|undefined|Infinity/);

    // 모션 감소로 전환 — 새로고침 없이 즉시 적용돼야 한다.
    await ensureReduced(page, testInfo);
    if (!isReducedProject(testInfo)) {
      // 앱 토글 경로에서는 html 속성으로 즉시 반영된다(OS 설정 경로는 미디어 쿼리).
      await expect(page.locator("html")).toHaveAttribute("data-reduce-motion", "true");
    }

    const after = await snapshot();
    // 데이터 소스와 렌더 결과가 전환 전후로 동일해야 한다.
    expect(await main.getAttribute("data-source")).toBe(source);
    // 모션 감소에서는 전환 전용 도형이 줄어들 수 있으므로 존재 여부만 검증한다.
    expect(after.shapes).toBeGreaterThan(0);
    expect(after.options).toBe(before.options);
    expect(after.text).toBe(before.text);
    expect(after.text).not.toMatch(/NaN|undefined|Infinity/);

    // 전환 토큰이 감소값(100ms)으로 교체되고 재생 중 애니메이션이 없다.
    expect((await styleOfFirst(page)).transitionDuration).toBeLessThanOrEqual(100);
    await expectIdleAnimations(page);

    // 범례 ARIA 정합성 + 포커스 링
    if (isMobileProject(testInfo)) {
      const toggle = page.getByTestId("legend-toggle");
      await expect(toggle).toHaveAttribute("aria-expanded", /^(true|false)$/);
      const legendId = await toggle.getAttribute("aria-controls");
      expect(legendId).toBeTruthy();
      const legend = page.locator(`[id="${legendId}"]`);
      await expect(legend).toHaveAttribute("role", "listbox");
      for (const opt of await page.getByRole("option").all()) {
        await expect(opt).toHaveAttribute("aria-selected", /^(true|false)$/);
      }
      // 포커스 링은 키보드 이동(:focus-visible)에서만 나타나므로 Tab 으로 도달한다.
      await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
      const testId = "legend-toggle";
      for (let i = 0; i < 40; i++) {
        await page.keyboard.press("Tab");
        const hit = await page.evaluate(
          (id) => document.activeElement?.getAttribute("data-testid") === id,
          testId,
        );
        if (hit) break;
      }
      await expect(toggle).toBeFocused();
      const ring = await toggle.evaluate((el) => {
        const s = getComputedStyle(el);
        return (
          (parseFloat(s.outlineWidth || "0") > 0 && s.outlineStyle !== "none") ||
          (s.boxShadow !== "none" && s.boxShadow !== "") ||
          el.matches(":focus-visible")
        );
      });
      expect(ring).toBe(true);

      // 닫고 열어도 포커스가 토글로 복귀하고 상태가 복원된다.
      await page.getByTestId("legend-close").click();
      await expect(toggle).toHaveAttribute("aria-expanded", "false");
      await expect(toggle).toBeFocused();
      await toggle.click();
      await expect(page.locator(`[id="${legendId}"]`)).toBeVisible();
    } else {
      const text = (await host.innerText()).replace(/\s+/g, " ");
      expect(text).toContain("최근 기간");
      expect(text).toContain("직전 기간");
    }

    await expectMotionState(page, "reduced");
  });
});
