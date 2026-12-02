/**
 * 운영시간 블록을 사용자에게 노출할 "요약 구간" 으로 정규화한다.
 *
 * - 입력은 admin 에서 등록된 tarotist_availability 행들 — 같은 요일에
 *   여러 블록이 등록될 수 있고, 겹치거나 맞붙거나 중복 등록될 수 있다.
 * - 출력은 시작시간 오름차순으로 정렬되고, 겹치거나 맞붙은 구간이
 *   하나의 구간으로 병합되며, 중복은 자연히 제거된 배열이다.
 *
 * /consult (예약 선택) 과 /checkout (결제 단계) 두 페이지가 모두 이
 * 함수를 통해 동일한 요약 값을 노출하므로, 한 곳에서 머지 로직이 바뀌면
 * 두 페이지의 요약이 함께 갱신된다 — 즉 "동기화" 의 단일 소스이다.
 */
export type RawAvailability = {
  day_of_week: number;
  start_time: string;
  end_time: string;
};

export type BusinessHourRange = { start: string; end: string };

function normTime(t: string): string {
  if (!t) return "";
  const hhmm = t.slice(0, 5);
  return hhmm.indexOf(":") === 1 ? `0${hhmm}` : hhmm;
}

export function mergeBusinessHoursForDate(
  availability: ReadonlyArray<RawAvailability>,
  selectedDate: string | null | undefined,
): BusinessHourRange[] {
  if (!selectedDate) return [];
  const dow = new Date(selectedDate + "T00:00:00").getDay();
  const ranges = availability
    .filter((a) => a.day_of_week === dow)
    .map((a) => ({ start: normTime(a.start_time), end: normTime(a.end_time) }))
    .filter((r) => r.start && r.end && r.start < r.end)
    .sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
  const merged: BusinessHourRange[] = [];
  for (const r of ranges) {
    const last = merged[merged.length - 1];
    if (last && r.start <= last.end) {
      if (r.end > last.end) last.end = r.end;
    } else {
      merged.push({ ...r });
    }
  }
  return merged;
}
