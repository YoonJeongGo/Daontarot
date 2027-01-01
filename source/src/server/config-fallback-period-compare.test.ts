import { describe, it, expect } from "vitest";
import { comparePeriods, previousPeriod, summarizePeriod } from "@/lib/config-fallback-sla";
import {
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
  { ...base, id: "1", created_at: "2026-02-10T00:00:00Z" }, // 최근 기간
  { ...base, id: "2", created_at: "2026-02-11T00:00:00Z" }, // 최근 기간
  { ...base, id: "3", created_at: "2026-01-19T23:00:00Z" }, // 직전 기간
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

const hist = [
  h("h1", "1", "u1", "2026-02-10T02:00:00Z"), // 2h 준수
  h("h2", "2", "u2", "2026-02-13T00:00:00Z"), // 48h 위반
  h("h3", "3", "u1", "2026-01-20T00:00:00Z"), // 1h 준수 (직전)
];

const NOW = Date.parse("2026-02-15T00:00:00Z");

describe("기간 비교", () => {
  it("직전 동일 길이 기간을 계산한다", () => {
    const p = previousPeriod({ from: "2026-02-01T00:00:00.000Z", to: null }, NOW);
    expect(p!.current.to).toBe("2026-02-15T00:00:00.000Z");
    expect(p!.previous.from).toBe("2026-01-18T00:00:00.000Z");
    expect(p!.previous.to).toBe("2026-01-31T23:59:59.999Z");
  });

  it("from이 없으면 비교할 수 없다", () => {
    expect(previousPeriod({}, NOW)).toBeNull();
    expect(comparePeriods(rows, hist, 24, {}, NOW)).toBeNull();
  });

  it("기간 내 해결 건만 집계한다", () => {
    const m = summarizePeriod(rows, hist, 24, {
      from: "2026-02-01T00:00:00Z",
      to: "2026-02-15T00:00:00Z",
    });
    expect(m.resolved).toBe(2);
    expect(m.slaMet).toBe(1);
    expect(m.slaRate).toBe(0.5);
  });

  it("최근 기간과 직전 기간의 델타를 계산한다", () => {
    const c = comparePeriods(rows, hist, 24, { from: "2026-02-01T00:00:00Z" }, NOW)!;
    expect(c.current.resolved).toBe(2);
    expect(c.previous.resolved).toBe(1);
    expect(c.delta.resolved).toBe(1);
    expect(c.delta.slaRate).toBeCloseTo(-0.5);
    expect(c.delta.avgLeadMs).toBeGreaterThan(0);
  });

  it("데이터가 없는 기간은 0 지표를 돌려준다", () => {
    const m = summarizePeriod(rows, hist, 24, {
      from: "2025-01-01T00:00:00Z",
      to: "2025-02-01T00:00:00Z",
    });
    expect(m).toEqual({
      resolved: 0,
      avgLeadMs: 0,
      medianLeadMs: 0,
      slaMet: 0,
      slaRate: 0,
    });
  });
});
