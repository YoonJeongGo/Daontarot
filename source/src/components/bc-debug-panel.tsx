import { useState } from "react";
import { Button } from "@/components/ui/button";
import { useBcDebugLog, clearBcDebugLog, sendPing } from "@/lib/bc-debug";

export function BcDebugPanel() {
  const { entries, tabId } = useBcDebugLog();
  const [open, setOpen] = useState(true);
  const [pingging, setPinging] = useState(false);
  const [pingResult, setPingResult] = useState<{
    tabIds: string[];
    elapsed: number;
  } | null>(null);

  const handlePing = async () => {
    setPinging(true);
    setPingResult(null);
    const res = await sendPing("notifications-sync");
    setPingResult(res);
    setPinging(false);
  };
  return (
    <div className="fixed bottom-4 right-4 z-50 w-80 rounded-md border border-border/60 bg-background/95 shadow-lg backdrop-blur">
      <div className="flex items-center justify-between gap-2 border-b border-border/40 px-3 py-2">
        <div className="text-xs font-medium">
          BC 디버그 <span className="text-muted-foreground">· tab {tabId}</span>
        </div>
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="sm"
            className="h-6 px-2 text-[11px]"
            disabled={pingging}
            onClick={handlePing}
          >
            {pingging ? "Ping 전송 중…" : "Ping 보내기"}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="h-6 px-2 text-[11px]"
            onClick={clearBcDebugLog}
          >
            지우기
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="h-6 px-2 text-[11px]"
            onClick={() => setOpen((o) => !o)}
          >
            {open ? "접기" : "펴기"}
          </Button>
        </div>
      </div>
      {open && (
        <div className="max-h-64 overflow-auto px-2 py-2">
          {pingResult && (
            <div
              className={
                "mb-2 rounded border px-2 py-1 text-[11px] font-mono " +
                (pingResult.tabIds.length > 0
                  ? "border-emerald-500/50 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                  : "border-destructive/60 bg-destructive/10 text-destructive")
              }
            >
              <div className="flex items-center justify-between">
                <span>
                  {pingResult.tabIds.length > 0
                    ? `PONG ✓ (${pingResult.tabIds.length}개 탭)`
                    : "PONG ✗ (응답 없음)"}
                </span>
                <span className="text-muted-foreground">{pingResult.elapsed}ms</span>
              </div>
              {pingResult.tabIds.length > 0 && (
                <div className="mt-0.5 text-muted-foreground">
                  응답 탭: {pingResult.tabIds.join(", ")}
                </div>
              )}
            </div>
          )}
          {entries.length === 0 ? (
            <p className="px-2 py-4 text-center text-[11px] text-muted-foreground">
              아직 메시지가 없습니다
            </p>
          ) : (
            <ul className="space-y-1">
              {entries.map((e) => (
                <li
                  key={e.id}
                  className="rounded border border-border/40 px-2 py-1 text-[11px] font-mono"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={
                        e.direction === "send"
                          ? "text-primary"
                          : "text-emerald-600 dark:text-emerald-400"
                      }
                    >
                      {e.direction === "send" ? "▶ SEND" : "◀ RECV"}
                    </span>
                    <span className="text-muted-foreground">
                      tab {e.tabId} · {e.source}
                    </span>
                    <span className="text-muted-foreground">
                      {new Date(e.ts).toLocaleTimeString("ko-KR")}
                    </span>
                  </div>
                  <div className="mt-0.5 truncate text-muted-foreground">
                    [{e.channel}] {JSON.stringify(e.payload)}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
