import { describe, it, expect } from "vitest";
import { summarizeLeadTimes } from "@/lib/config-fallback-sla";
import { formatLeadTime } from "@/lib/alert-period-metrics";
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
  { ...base, id: "1", created_at: "2026-01-01T00:00:00Z" },
  { ...base, id: "2", created_at: "2026-01-01T00:00:00Z" },
  { ...base, id: "3", created_at: "2026-01-01T00:00:00Z" },
  { ...base, id: "4", created_at: "2026-01-01T00:00:00Z" },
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

describe("담당자별 리드타임/SLA 요약", () => {
  const hist = [
    h("h1", "1", "u1", "2026-01-01T02:00:00Z"), // 2h
    h("h2", "2", "u1", "2026-01-02T00:00:00Z"), // 24h
    h("h3", "3", "u2", "2026-01-03T00:00:00Z"), // 48h
    h("h4", "4", null, "2026-01-01T01:00:00Z"), // 1h, 담당자 미상
    h("h5", "1", "u1", "2026-01-01T01:00:00Z", "in_progress"), // 해결 아님
  ];

  it("담당자별 평균/중앙값 리드타임을 계산한다", () => {
    const s = summarizeLeadTimes(rows, hist, 24);
    const u1 = s.find((x) => x.handlerId === "u1")!;
    expect(u1.resolvedCount).toBe(2);
    expect(u1.avgLeadMs).toBe(13 * 3600_000);
    expect(u1.medianLeadMs).toBe(13 * 3600_000);
  });

  it("SLA 기준 시간 내 해결 비율을 계산한다", () => {
    const s = summarizeLeadTimes(rows, hist, 24);
    expect(s.find((x) => x.handlerId === "u1")!.slaRate).toBe(1);
    expect(s.find((x) => x.handlerId === "u2")!.slaRate).toBe(0);
  });

  it("SLA 기준을 바꾸면 준수율이 달라진다", () => {
    const s = summarizeLeadTimes(rows, hist, 4);
    expect(s.find((x) => x.handlerId === "u1")!.slaMet).toBe(1);
  });

  it("담당자 미상 해결 이력을 별도 집계한다", () => {
    const s = summarizeLeadTimes(rows, hist, 24);
    expect(s.find((x) => x.handlerId === UNASSIGNED)!.resolvedCount).toBe(1);
  });

  it("동일 알림은 최신 해결 이력만 사용한다", () => {
    const s = summarizeLeadTimes(rows, [...hist, h("h6", "1", "u1", "2026-01-01T04:00:00Z")], 24);
    const u1 = s.find((x) => x.handlerId === "u1")!;
    expect(u1.resolvedCount).toBe(2);
    expect(u1.avgLeadMs).toBe(14 * 3600_000);
  });

  it("해결 이력이 없으면 빈 배열을 반환한다", () => {
    expect(summarizeLeadTimes(rows, [], 24)).toEqual([]);
  });

  it("해결 건수 내림차순으로 정렬한다", () => {
    expect(summarizeLeadTimes(rows, hist, 24)[0]!.handlerId).toBe("u1");
  });

  it("리드타임을 사람이 읽는 형식으로 표시한다", () => {
    expect(formatLeadTime(90 * 60_000)).toBe("1시간 30분");
    expect(formatLeadTime(30 * 60_000)).toBe("30분");
    expect(formatLeadTime(26 * 3600_000)).toBe("1일 2시간");
  });
});
