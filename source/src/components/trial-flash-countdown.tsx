import { useEffect, useState } from "react";
import { trialFlashTimeLabel, type TrialFlashPublicSale } from "@/lib/trial-flash";

export function TrialFlashCountdown({
  sale,
  serverTime,
}: {
  sale: Pick<TrialFlashPublicSale, "phase" | "startsAt" | "endsAt">;
  serverTime: string;
}) {
  const [started] = useState(() => performance.now()),
    [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setElapsed(performance.now() - started), 1000);
    return () => window.clearInterval(timer);
  }, [started]);
  return <span>{trialFlashTimeLabel(sale, Date.parse(serverTime) + elapsed)}</span>;
}
