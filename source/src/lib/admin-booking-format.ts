export const formatDate = (d: string) => {
  const dt = new Date(d);
  const days = ["일", "월", "화", "수", "목", "금", "토"];
  return `${dt.getMonth() + 1}월 ${dt.getDate()}일 (${days[dt.getDay()]})`;
};

export const formatDateTime = (s: string) => {
  const dt = new Date(s);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())} ${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
};

export const statusLabel = (s: string) => {
  switch (s) {
    case "pending_payment":
      return {
        label: "입금 대기",
        className: "bg-amber-500/15 text-amber-400 border-amber-500/30",
      };
    case "confirmed":
      return {
        label: "확정",
        className: "bg-emerald-500/15 text-emerald-400 border-emerald-500/30",
      };
    case "completed":
      return { label: "완료", className: "bg-muted/40 text-muted-foreground border-border" };
    case "cancelled":
      return {
        label: "취소",
        className: "bg-destructive/15 text-destructive border-destructive/30",
      };
    default:
      return { label: s, className: "bg-muted/40 text-muted-foreground border-border" };
  }
};
