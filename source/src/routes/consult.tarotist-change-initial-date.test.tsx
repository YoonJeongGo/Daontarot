import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { installRouteHarness, makeSupabaseClient } from "@/test/route-harness";

const tarotistFixture = {
  id: "t-1",
  slug: "daon",
  name: "다온",
  title: "타로 마스터",
  specialty: "연애",
  years: 10,
  rating: 4.9,
  reviews_count: 120,
  price_30min: 50000,
};

// 2026-06-03 = Wed.
const FIXED_NOW = new Date("2026-06-03T09:00:00+09:00");

describe("/consult initial mount with prop date + tarotist", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(FIXED_NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps initialSelectedDate when initialSelectedTarotistId is also injected, and leaves time inputs empty", async () => {
    installRouteHarness({
      reset: true,
      auth: { user: null },
      supabase: makeSupabaseClient({
        tarotists: { list: [tarotistFixture] },
        tarotist_availability: {
          list: [{ day_of_week: 3, start_time: "10:00", end_time: "18:00", slot_duration_min: 30 }],
        },
      }),
    });
    const mod = await import("./consult");
    render(
      <mod.ConsultPage
        initialSelectedDate="2026-06-03"
        initialSelectedTarotistId={tarotistFixture.id}
      />,
    );

    // prop 으로 주입된 날짜가 보존되었음을 슬롯 렌더로 확인.
    // (상담사 변경 동기화 이펙트가 마운트 시점에 selectedDate 를 null 로
    // 비우면 시간 입력/슬롯 영역 자체가 렌더되지 않는다.)
    await waitFor(() => {
      expect(screen.getByTestId("slot-10:00")).toBeInTheDocument();
    });

    // 시간 관련 값은 자동으로 비어 있어야 한다.
    const timeFrom = screen.getByTestId("consult-time-from") as HTMLInputElement;
    const timeTo = screen.getByTestId("consult-time-to") as HTMLInputElement;
    expect(timeFrom.value).toBe("");
    expect(timeTo.value).toBe("");
    expect(timeFrom.disabled).toBe(false);
    expect(timeTo.disabled).toBe(false);
    // 휴무 안내가 잘못 떠 있지 않아야 한다 (Wed 는 가용일).
    expect(screen.queryByTestId("consult-dayoff-notice")).not.toBeInTheDocument();
  });
});
