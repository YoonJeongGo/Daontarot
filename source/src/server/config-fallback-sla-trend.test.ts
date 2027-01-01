import { describe, it, expect } from "vitest";
import {
  summarizeSlaTrend,
  isoWeekKey,
  monthKey,
  resolveTrendRange,
} from "@/lib/config-fallback-sla";
import {
  UNASSIGNED,
  type AlertStatusHistoryRow,
  type ConfigFallbackAlertRow,
} from "@/lib/config-fallback-alerts";

const base = {
  correlation_id: "c",
  scope: "s",
  env_key: "K",
  raw_value: "",
  reason: "r",
  fallback_value: "f",
  detail: {},
  channels_sent: [],
  notify_skipped: null,
  notify_errors: [],
};

const rows: ConfigFallbackAlertRow[] = [
  { ...base, id: "1", created_at: "2026-01-05T00:00:00Z" },
  { ...base, id: "2", created_at: "2026-01-06T00:00:00Z" },
  { ...base, id: "3", created_at: "2026-02-02T00:00:00Z" },
];

const h = (
  id: string,
  alert_id: string,
  changed_by: string | null,
  changed_at: string,
  to_status = "resolved",
): AlertStatusHistoryRow => ({
  id,
  alert_id,
  from_status: "in_progress",
  to_status,
  note: null,
  changed_by,
  changed_at,
});

describe("SLA 준수율 추세 집계", () => {
  const hist = [
    h("h1", "1", "u1", "2026-01-05T02:00:00Z"), // 2h → 준수
    h("h2", "2", "u2", "2026-01-08T00:00:00Z"), // 48h → 위반, 같은 주
    h("h3", "3", "u1", "2026-02-02T01:00:00Z"), // 1h → 준수, 다른 달
  ];

  it("주간 구간별 전체 준수율을 계산한다", () => {
    const t = summarizeSlaTrend(rows, hist, 24, "week");
    expect(t).toHaveLength(2);
    expect(t[0]!.bucket).toBe(isoWeekKey("2026-01-05T00:00:00Z"));
    expect(t[0]!.total).toBe(2);
    expect(t[0]!.rate).toBe(0.5);
  });

  it("월간 구간으로도 집계한다", () => {
    const t = summarizeSlaTrend(rows, hist, 24, "month");
    expect(t.map((p) => p.bucket)).toEqual(["2026-01", "2026-02"]);
    expect(t[1]!.rate).toBe(1);
  });

  it("담당자별 준수율을 구간에 함께 담는다", () => {
    const t = summarizeSlaTrend(rows, hist, 24, "month");
    expect(t[0]!.byHandler["u1"]).toEqual({ total: 1, met: 1, rate: 1 });
    expect(t[0]!.byHandler["u2"]!.rate).toBe(0);
  });

  it("담당자 미상 해결도 집계한다", () => {
    const t = summarizeSlaTrend(rows, [h("x", "1", null, "2026-01-05T01:00:00Z")], 24, "month");
    expect(t[0]!.byHandler[UNASSIGNED]!.total).toBe(1);
  });

  it("해결 이력이 없으면 빈 배열을 반환한다", () => {
    expect(
      summarizeSlaTrend(
        rows,
        [h("y", "1", "u1", "2026-01-05T01:00:00Z", "in_progress")],
        24,
        "week",
      ),
    ).toEqual([]);
  });

  it("SLA 기준을 좁히면 준수율이 낮아진다", () => {
    const t = summarizeSlaTrend(rows, hist, 1, "month");
    expect(t[0]!.rate).toBe(0);
  });

  it("구간 키를 오름차순으로 정렬한다", () => {
    const t = summarizeSlaTrend(rows, hist, 24, "month");
    expect(t[0]!.bucket < t[1]!.bucket).toBe(true);
    expect(monthKey("2026-02-02T01:00:00Z")).toBe("2026-02");
  });
});

describe("커스텀 기간 집계", () => {
  const hist = [
    h("h1", "1", "u1", "2026-01-05T02:00:00Z"),
    h("h3", "3", "u1", "2026-02-02T01:00:00Z"),
  ];

  it("from 이전 해결 이력을 제외한다", () => {
    const t = summarizeSlaTrend(rows, hist, 24, "month", { from: "2026-02-01T00:00:00Z" });
    expect(t.map((p) => p.bucket)).toEqual(["2026-02"]);
  });

  it("to 이후 해결 이력을 제외한다", () => {
    const t = summarizeSlaTrend(rows, hist, 24, "month", { to: "2026-01-31T23:59:59Z" });
    expect(t.map((p) => p.bucket)).toEqual(["2026-01"]);
  });

  it("프리셋을 기간으로 변환한다", () => {
    const now = Date.parse("2026-03-01T00:00:00Z");
    expect(resolveTrendRange("all", "", "", now)).toEqual({});
    expect(resolveTrendRange(90, "", "", now).from).toBe("2025-12-01T00:00:00.000Z");
    expect(resolveTrendRange("custom", "2026-01-01", "2026-01-31", now)).toEqual({
      from: "2026-01-01T00:00:00.000Z",
      to: "2026-01-31T23:59:59.999Z",
    });
  });
});
