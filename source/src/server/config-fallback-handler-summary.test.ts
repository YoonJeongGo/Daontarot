import { describe, it, expect } from "vitest";
import {
  filterByHandler,
  summarizeHandlers,
  UNASSIGNED,
  type AlertStatusHistoryRow,
  type ConfigFallbackAlertRow,
} from "@/routes/admin.config-fallback-alerts";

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
  created_at: "2026-01-01T00:00:00Z",
};
const rows: ConfigFallbackAlertRow[] = [
  { ...base, id: "1", updated_by: "u1" },
  { ...base, id: "2", updated_by: "u2" },
  { ...base, id: "3", updated_by: null },
];

const hist: AlertStatusHistoryRow[] = [
  {
    id: "h1",
    alert_id: "1",
    from_status: "open",
    to_status: "in_progress",
    note: null,
    changed_by: "u1",
    changed_at: "2026-01-02T00:00:00Z",
  },
  {
    id: "h2",
    alert_id: "1",
    from_status: "in_progress",
    to_status: "resolved",
    note: null,
    changed_by: "u1",
    changed_at: "2026-01-03T00:00:00Z",
  },
  {
    id: "h3",
    alert_id: "2",
    from_status: "resolved",
    to_status: "open",
    note: null,
    changed_by: "u2",
    changed_at: "2026-01-04T00:00:00Z",
  },
  {
    id: "h4",
    alert_id: "2",
    from_status: "open",
    to_status: "resolved",
    note: null,
    changed_by: null,
    changed_at: "2026-01-05T00:00:00Z",
  },
];

describe("담당자 필터", () => {
  it("담당자 ID로 필터링한다", () => {
    expect(filterByHandler(rows, "u1").map((r) => r.id)).toEqual(["1"]);
  });
  it("담당자 없음을 필터링한다", () => {
    expect(filterByHandler(rows, UNASSIGNED).map((r) => r.id)).toEqual(["3"]);
  });
  it("all이면 모두 통과한다", () => {
    expect(filterByHandler(rows, "all")).toHaveLength(3);
  });
});

describe("담당자별 처리 현황 요약", () => {
  const sums = summarizeHandlers(hist);
  it("담당자별 변경 건수를 집계한다", () => {
    expect(sums.find((s) => s.handlerId === "u1")!.changes).toBe(2);
    expect(sums.find((s) => s.handlerId === "u2")!.changes).toBe(1);
  });
  it("상태 전이 유형별로 나눈다", () => {
    const u1 = sums.find((s) => s.handlerId === "u1")!;
    expect(u1.inProgress).toBe(1);
    expect(u1.resolved).toBe(1);
    const u2 = sums.find((s) => s.handlerId === "u2")!;
    expect(u2.reopened).toBe(1);
  });
  it("담당자 미상 이력을 별도 집계한다", () => {
    expect(sums.find((s) => s.handlerId === UNASSIGNED)!.resolved).toBe(1);
  });
  it("최근 변경 시각을 기록한다", () => {
    expect(sums.find((s) => s.handlerId === "u1")!.lastChangedAt).toBe("2026-01-03T00:00:00Z");
  });
  it("변경 건수 내림차순으로 정렬한다", () => {
    expect(sums[0]!.handlerId).toBe("u1");
  });
});
