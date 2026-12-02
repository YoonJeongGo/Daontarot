export function supportDate(value: string | null) {
  if (!value) return "미게시";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "날짜 확인 필요"
    : date.toLocaleString("ko-KR", { timeZone: "Asia/Seoul" });
}
