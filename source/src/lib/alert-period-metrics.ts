/** 기간 비교용 지표. */
export type PeriodMetrics = {
  resolved: number;
  avgLeadMs: number;
  medianLeadMs: number;
  slaMet: number;
  slaRate: number;
};

export type PeriodComparison = {
  current: PeriodMetrics;
  previous: PeriodMetrics;
  currentRange: { from: string; to: string };
  previousRange: { from: string; to: string };
  delta: { resolved: number; avgLeadMs: number; slaRate: number };
};

/** 밀리초 리드타임을 사람이 읽는 형식으로 변환합니다. */
export function formatLeadTime(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "-";
  const m = Math.round(ms / 60000);
  if (m < 60) return `${m}분`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}시간 ${m % 60}분`;
  return `${Math.floor(h / 24)}일 ${h % 24}시간`;
}
