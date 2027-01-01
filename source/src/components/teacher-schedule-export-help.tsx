import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/utils";
import { toast } from "@/lib/toast-dedupe";

import {
  EXPORT_HELP,
  type ExportFailKind,
  type ExportFailure,
} from "@/lib/teacher-schedule-export";

export function TeacherScheduleExportHelp({
  tarotistId,
  exportHelp,
  setExportHelp,
  rangeFrom,
  onShowDate,
  onRetry,
}: {
  tarotistId: string;
  exportHelp: ExportFailure | null;
  setExportHelp: (help: ExportFailure | null) => void;
  rangeFrom: string;
  onShowDate: (date: Date | undefined) => void;
  onRetry: (format: "csv" | "pdf") => void;
}) {
  // 도움말 모달의 체크리스트 완료 상태 (kind별로 보관)
  // localStorage에 영속화해 페이지 전환/리렌더/새로고침에도 진행률을 유지한다.
  // 키: tarotist.id 별로 분리하여 다른 타로이스트와 섞이지 않게 함.
  const HELP_STORAGE_KEY = `tarotist-availability:export-help-checked:${tarotistId}`;
  // 저장 포맷: { [kind]: { checked: boolean[], updatedAt: number } }
  // 여러 탭에서 동시에 같은 키를 갱신할 때 충돌이 나면 kind별 updatedAt이
  // 더 큰 쪽(=최신)이 이긴다. 쓰기 직전 항상 스토리지를 다시 읽어 병합하므로
  // 마지막 쓰기 한쪽이 다른 탭의 변경을 통째로 덮어쓰는 일이 없다.
  type HelpEntry = { checked: boolean[]; updatedAt: number };
  type HelpStored = Record<ExportFailKind, HelpEntry>;
  const emptyHelpStored = (): HelpStored => ({
    popup: { checked: [], updatedAt: 0 },
    daily: { checked: [], updatedAt: 0 },
    network: { checked: [], updatedAt: 0 },
    empty: { checked: [], updatedAt: 0 },
    unknown: { checked: [], updatedAt: 0 },
  });
  const readHelpStored = (): HelpStored => {
    const empty = emptyHelpStored();
    if (typeof window === "undefined") return empty;
    try {
      const raw = window.localStorage.getItem(HELP_STORAGE_KEY);
      if (!raw) return empty;
      const parsed = JSON.parse(raw) as Partial<Record<ExportFailKind, unknown>>;
      const out = empty;
      (Object.keys(empty) as ExportFailKind[]).forEach((k) => {
        const total = EXPORT_HELP[k].steps.length;
        const entry = parsed?.[k] as
          | { checked?: unknown; updatedAt?: unknown }
          | boolean[]
          | undefined;
        // 구버전 포맷(boolean[])도 호환
        if (Array.isArray(entry) && entry.length === total) {
          out[k] = { checked: entry.map((v) => v === true), updatedAt: 0 };
          return;
        }
        if (
          entry &&
          typeof entry === "object" &&
          Array.isArray((entry as { checked?: unknown }).checked)
        ) {
          const arr = (entry as { checked: unknown[] }).checked;
          if (arr.length === total) {
            const ts = Number((entry as { updatedAt?: unknown }).updatedAt);
            out[k] = {
              checked: arr.map((v) => v === true),
              updatedAt: Number.isFinite(ts) ? ts : 0,
            };
          }
        }
      });
      return out;
    } catch {
      return empty;
    }
  };
  // kind별로 updatedAt이 더 큰 쪽을 채택해 두 상태를 병합한다.
  const mergeHelpStored = (a: HelpStored, b: HelpStored): HelpStored => {
    const out = emptyHelpStored();
    (Object.keys(out) as ExportFailKind[]).forEach((k) => {
      out[k] = a[k].updatedAt >= b[k].updatedAt ? a[k] : b[k];
    });
    return out;
  };
  const [exportHelpStored, setExportHelpStored] = useState<HelpStored>(() => readHelpStored());
  // 컴포넌트가 노출하는 단순한 형태 (kind -> boolean[])
  const exportHelpChecked = useMemo(() => {
    const out: Record<ExportFailKind, boolean[]> = {
      popup: exportHelpStored.popup.checked,
      daily: exportHelpStored.daily.checked,
      network: exportHelpStored.network.checked,
      empty: exportHelpStored.empty.checked,
      unknown: exportHelpStored.unknown.checked,
    };
    return out;
  }, [exportHelpStored]);
  // 변경 시 localStorage에 저장 — 쓰기 직전 스토리지를 다시 읽어 병합한다.
  // 다른 탭이 더 최신으로 갱신한 kind는 그대로 보존된다.
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const onDisk = readHelpStored();
      const merged = mergeHelpStored(exportHelpStored, onDisk);
      window.localStorage.setItem(HELP_STORAGE_KEY, JSON.stringify(merged));
      // 디스크에 더 최신 항목이 있었다면 메모리에도 반영
      const changed = (Object.keys(merged) as ExportFailKind[]).some(
        (k) => merged[k] !== exportHelpStored[k],
      );
      if (changed) setExportHelpStored(merged);
    } catch {
      /* quota / private mode 무시 */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exportHelpStored, HELP_STORAGE_KEY]);
  // 다른 탭에서 변경되면 병합(최신 우선)으로 동기화
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onStorage = (e: StorageEvent) => {
      if (e.key !== HELP_STORAGE_KEY) return;
      const incoming = readHelpStored();
      setExportHelpStored((prev) => mergeHelpStored(prev, incoming));
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [HELP_STORAGE_KEY]);
  const toggleHelpStep = (kind: ExportFailKind, idx: number) => {
    setExportHelpStored((prev) => {
      const total = EXPORT_HELP[kind].steps.length;
      const cur =
        prev[kind].checked.length === total
          ? [...prev[kind].checked]
          : Array<boolean>(total).fill(false);
      cur[idx] = !cur[idx];
      return { ...prev, [kind]: { checked: cur, updatedAt: Date.now() } };
    });
  };
  const resetHelpSteps = (kind: ExportFailKind) => {
    setExportHelpStored((prev) => ({
      ...prev,
      [kind]: {
        checked: Array<boolean>(EXPORT_HELP[kind].steps.length).fill(false),
        updatedAt: Date.now(),
      },
    }));
  };

  // 도움말 모달에서 "해당 기간 캘린더로 이동" 클릭 시 호출.
  // - daily 오류: reason 내 YYYY-MM-DD를 추출해 해당 날짜로 선택
  // - 그 외: 내보내기 시작일(rangeFrom)로 선택
  // 선택 후 모달을 닫고 캘린더로 부드럽게 스크롤한다.
  // 체크리스트 완료 상태(exportHelpChecked)는 kind별로 보관되어 있으므로
  // 이 함수에서 절대 초기화하지 않는다. 모달을 닫아도 다음에 동일 kind로
  // 다시 열리면 진행률이 그대로 유지된다. 사용자가 즉시 다시 확인할 수
  // 있도록 토스트의 "도움말 다시 열기" 액션으로 보존된 상태를 재오픈한다.
  const jumpToCalendarFromHelp = () => {
    if (!exportHelp) return;
    // 모달을 닫기 전에 재오픈에 필요한 정보를 캡처 (체크 상태는 건드리지 않음)
    const snapshot = exportHelp;
    let targetYmd: string | null = null;
    const m = /(\d{4}-\d{2}-\d{2})/.exec(exportHelp.reason);
    if (m) targetYmd = m[1];
    else if (rangeFrom) targetYmd = rangeFrom;

    const target = targetYmd ? new Date(targetYmd + "T00:00:00") : undefined;
    onShowDate(target && !isNaN(target.getTime()) ? target : undefined);
    setExportHelp(null);
    // 체크리스트 진행률은 보존되므로, 사용자가 원하면 즉시 다시 열 수 있도록 안내
    toast.message("캘린더로 이동했습니다", {
      description: "해결 가이드 체크리스트의 완료 상태는 그대로 유지됩니다.",
      duration: 6000,
      action: {
        label: "도움말 다시 열기",
        onClick: () => setExportHelp(snapshot),
      },
    });
  };

  return (
    <Dialog
      open={!!exportHelp}
      onOpenChange={(o) => {
        if (!o) setExportHelp(null);
      }}
    >
      <DialogContent className="max-w-md">
        {exportHelp &&
          (() => {
            const kind = exportHelp.kind;
            const help = EXPORT_HELP[kind];
            const checks =
              exportHelpChecked[kind].length === help.steps.length
                ? exportHelpChecked[kind]
                : Array(help.steps.length).fill(false);
            const doneCount = checks.filter(Boolean).length;
            const allDone = doneCount === help.steps.length;
            return (
              <>
                <DialogHeader>
                  <DialogTitle className="text-base">{help.title}</DialogTitle>
                  <DialogDescription className="text-xs leading-relaxed">
                    {help.summary}
                  </DialogDescription>
                </DialogHeader>
                <div className="space-y-3 text-sm">
                  <div>
                    <div className="mb-1.5 flex items-center justify-between">
                      <p className="text-xs font-medium text-foreground">해결 단계 체크리스트</p>
                      <div className="flex items-center gap-2">
                        <span
                          className={cn(
                            "text-[11px] font-medium tabular-nums",
                            allDone ? "text-primary" : "text-muted-foreground",
                          )}
                          aria-live="polite"
                        >
                          {doneCount}/{help.steps.length}
                          {allDone ? " · 완료" : ""}
                        </span>
                        <button
                          type="button"
                          onClick={() => resetHelpSteps(kind)}
                          className="text-[11px] text-muted-foreground underline-offset-2 hover:underline disabled:opacity-50"
                          disabled={doneCount === 0}
                        >
                          초기화
                        </button>
                      </div>
                    </div>
                    <ul className="space-y-1.5">
                      {help.steps.map((s, i) => {
                        const checked = checks[i];
                        const id = `help-step-${kind}-${i}`;
                        return (
                          <li
                            key={i}
                            className={cn(
                              "flex items-start gap-2 rounded-md border border-border/60 p-2 transition-colors",
                              checked && "bg-muted/40 border-border",
                            )}
                          >
                            <Checkbox
                              id={id}
                              checked={checked}
                              onCheckedChange={() => toggleHelpStep(kind, i)}
                              className="mt-0.5"
                            />
                            <label
                              htmlFor={id}
                              className={cn(
                                "flex-1 cursor-pointer text-xs leading-relaxed",
                                checked ? "text-muted-foreground line-through" : "text-foreground",
                              )}
                            >
                              <span className="mr-1 text-muted-foreground">{i + 1}.</span>
                              {s}
                            </label>
                          </li>
                        );
                      })}
                    </ul>
                    {allDone && (
                      <p className="mt-2 text-[11px] text-primary">
                        모든 단계를 완료했습니다. 다시 시도해 보세요.
                      </p>
                    )}
                  </div>
                  <div className="rounded-md border border-border bg-muted/30 p-2.5">
                    <p className="text-[11px] font-medium text-muted-foreground mb-0.5">
                      원인 메시지
                    </p>
                    <p className="text-[11px] font-mono break-all text-foreground/80">
                      {exportHelp.reason}
                    </p>
                  </div>
                </div>
                <DialogFooter className="gap-2 sm:gap-2">
                  <Button variant="outline" size="sm" onClick={() => setExportHelp(null)}>
                    닫기
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={jumpToCalendarFromHelp}
                    title={
                      /(\d{4}-\d{2}-\d{2})/.test(exportHelp.reason)
                        ? "오류가 발생한 날짜로 이동"
                        : "내보내기 시작일로 이동"
                    }
                  >
                    해당 날짜 캘린더로 이동
                  </Button>
                  {help.allowRetry && (
                    <Button
                      size="sm"
                      onClick={() => {
                        const fmt = exportHelp.format;
                        setExportHelp(null);
                        onRetry(fmt);
                      }}
                    >
                      다시 시도
                    </Button>
                  )}
                </DialogFooter>
              </>
            );
          })()}
      </DialogContent>
    </Dialog>
  );
}
