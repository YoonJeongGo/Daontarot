export function intentElapsedLabel(value: string, now: number): string | null {
  const started = Date.parse(value);
  if (!Number.isFinite(started) || !Number.isFinite(now)) return null;
  const minutes = Math.floor(Math.max(0, now - started) / 60_000);
  if (minutes < 1) return "방금";
  if (minutes < 60) return `${minutes}분 경과`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}시간 경과`;
  const days = Math.floor(hours / 24),
    remaining = hours % 24;
  return `${days}일${remaining ? ` ${remaining}시간` : ""} 경과`;
}
