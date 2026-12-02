import { useEffect, useState } from "react";
import { intentElapsedLabel } from "@/lib/intent-time";

export function IntentTime({ value }: { value: string }) {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    const update = () => setNow(Date.now());
    update();
    const timer = window.setInterval(update, 60_000);
    document.addEventListener("visibilitychange", update);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", update);
    };
  }, []);
  if (!Number.isFinite(Date.parse(value))) return null;
  const exact = new Date(value).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" });
  return (
    <time dateTime={value} title={exact} data-testid="intent-elapsed">
      {now === null ? exact : intentElapsedLabel(value, now)}
    </time>
  );
}
