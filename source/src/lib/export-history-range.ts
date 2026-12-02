import { isValidDateKey, kstParts } from "./booking-slots";

/** Historical export creation dates, inclusive of today in the service timezone. */
export function recentExportRange(days: 7 | 14 | 30, now = new Date()) {
  const to = kstParts(now).dateKey;
  const start = new Date(`${to}T00:00:00Z`);
  start.setUTCDate(start.getUTCDate() - days + 1);
  return { from: start.toISOString().slice(0, 10), to };
}

export function exportHistoryBounds(from: string, to: string) {
  if ((from && !isValidDateKey(from)) || (to && !isValidDateKey(to)))
    throw new Error("유효한 조회 날짜를 입력해주세요");
  if (from && to && from > to) throw new Error("종료일은 시작일 이후여야 합니다");
  return {
    from: from ? new Date(`${from}T00:00:00+09:00`).toISOString() : null,
    to: to ? new Date(`${to}T23:59:59.999+09:00`).toISOString() : null,
  };
}
