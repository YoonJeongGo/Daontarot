import { safeActionError } from "@/lib/action-error";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/lib/auth";
import { toast } from "@/lib/toast-dedupe";

import { addDays } from "date-fns";
import { Download } from "lucide-react";
import { formatYMD, type CalendarFilters, type BookingInfo } from "@/lib/teacher-calendar";
import { loadDayPreview, saveExportHistory } from "@/lib/teacher-schedule-data";
import {
  buildCalendarRows,
  filterCalendarRows,
  downloadCSV,
  openPDF,
  summarizeFilters,
  EXPORT_COLUMNS,
  type ExportColKey,
  type ExportRow,
  classifyExportError,
  EXPORT_HELP,
  type ExportFailKind,
  type ExportFailure,
} from "@/lib/teacher-schedule-export";
import { TeacherScheduleExportHelp } from "./teacher-schedule-export-help";

export function TeacherScheduleExport({
  tarotistId,
  selected,
  today,
  filters,
  bookingMap,
  onShowDate,
}: {
  tarotistId: string;
  selected: Date | undefined;
  today: Date;
  filters: CalendarFilters;
  bookingMap: Map<string, BookingInfo>;
  onShowDate: (date: Date | undefined) => void;
}) {
  const { user } = useAuth();
  const ownerId = user?.id;

  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const filterSummary = summarizeFilters(filters);
  const titleSuffix = filterSummary ? ` · ${filterSummary}` : "";
  const [exportCols, setExportCols] = useState<Set<ExportColKey>>(
    () => new Set(EXPORT_COLUMNS.map(({ key }) => key)),
  );
  const toggleExportCol = (k: ExportColKey) => {
    setExportCols((prev) => {
      const next = new Set(prev);
      if (next.has(k)) {
        if (next.size <= 1) return prev; // 최소 1개 유지
        next.delete(k);
      } else next.add(k);
      return next;
    });
  };
  // 주간(일~토) 시작일 계산
  const weekStart = useMemo(() => {
    const base = selected ?? today;
    const d = new Date(base);
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - d.getDay());
    return d;
  }, [selected, today]);

  const buildRowsForDate = async (date: Date): Promise<ExportRow[]> => {
    const slots = await loadDayPreview(tarotistId, formatYMD(date), bookingMap);
    if (!alive.current) throw new Error("화면이 변경되어 내보내기를 중단했습니다");

    return buildCalendarRows(date, slots, bookingMap);
  };

  const finishExport = (
    kind: "selected" | "week" | "range",
    format: "csv" | "pdf",
    title: string,
    name: string,
    rows: ExportRow[],
    orientation: "portrait" | "landscape",
    printWindow: Window | null,
  ) => {
    const filename = `${name}.${format}`;
    const content =
      format === "csv"
        ? downloadCSV(filename, rows, exportCols)
        : printWindow
          ? openPDF(title, rows, orientation, printWindow, exportCols)
          : null;
    if (!content) return false;
    void saveExportHistory(ownerId, () => alive.current, filters, {
      kind,
      format,
      title,
      filename,
      content,
      rowCount: rows.length,
    });
    return true;
  };

  const exportPeriod = async (kind: "selected" | "week", format: "csv" | "pdf") => {
    const start = kind === "selected" ? selected : weekStart;
    if (!start) {
      toast.error("날짜를 먼저 선택하세요");
      return;
    }
    const printWindow = format === "pdf" ? window.open("", "_blank") : null;
    if (format === "pdf" && !printWindow) {
      toast.error("팝업이 차단되어 PDF 창을 열 수 없습니다");
      return;
    }
    if (printWindow) printWindow.opener = null;

    const all: ExportRow[] = [];
    const days = kind === "week" ? 7 : 1;

    try {
      for (let i = 0; i < days; i++) {
        all.push(...(await buildRowsForDate(addDays(start, i))));
      }
    } catch {
      printWindow?.close();
      if (alive.current) toast.error("예약 가능 시간을 확인하지 못해 내보내기를 중단했습니다");
      return;
    }

    const ymd = formatYMD(start);
    const weekly = kind === "week";
    const title = weekly ? `주간 일정 (${ymd} ~ ${formatYMD(addDays(start, 6))})` : `${ymd} 일정`;
    finishExport(
      kind,
      format,
      title + titleSuffix,
      `schedule_${weekly ? "week_" : ""}${ymd}`,
      filterCalendarRows(all, filters),
      weekly ? "landscape" : "portrait",
      printWindow,
    );
  };
  // 사용자 지정 날짜 범위
  const [rangeFrom, setRangeFrom] = useState<string>(() => formatYMD(today));
  const [rangeTo, setRangeTo] = useState<string>(() => formatYMD(addDays(today, 6)));

  const [rangeExporting, setRangeExporting] = useState(false);
  const rangeCancelRef = useRef(false);
  const [rangeProgress, setRangeProgress] = useState<{ current: number; total: number }>({
    current: 0,
    total: 0,
  });
  const [orientationMode, setOrientationMode] = useState<"auto" | "portrait" | "landscape">("auto");
  const [autoLandscapeThreshold, setAutoLandscapeThreshold] = useState<number>(3);
  // 실패 토스트에서 열리는 상세 도움말 모달 상태
  const [exportHelp, setExportHelp] = useState<ExportFailure | null>(null);
  const resolveOrientation = (days: number): "portrait" | "landscape" => {
    if (orientationMode === "portrait") return "portrait";
    if (orientationMode === "landscape") return "landscape";
    return days >= autoLandscapeThreshold ? "landscape" : "portrait";
  };

  const exportRange = async (format: "csv" | "pdf") => {
    if (rangeExporting) return;
    if (!rangeFrom || !rangeTo) {
      toast.error("시작일과 종료일을 선택하세요");
      return;
    }
    const start = new Date(rangeFrom + "T00:00:00");
    const end = new Date(rangeTo + "T00:00:00");
    if (isNaN(start.getTime()) || isNaN(end.getTime())) {
      toast.error("유효한 날짜를 입력하세요");
      return;
    }
    if (end < start) {
      toast.error("종료일은 시작일 이후여야 합니다");
      return;
    }
    const days = Math.floor((end.getTime() - start.getTime()) / 86400000) + 1;
    if (days > 92) {
      toast.error("최대 92일까지 한 번에 내보낼 수 있습니다");
      return;
    }
    const printWindow = format === "pdf" ? window.open("", "_blank") : null;
    if (format === "pdf" && !printWindow) {
      toast.error("팝업이 차단되어 PDF 창을 열 수 없습니다");
      return;
    }
    if (printWindow) printWindow.opener = null;
    rangeCancelRef.current = false;
    setRangeExporting(true);
    setRangeProgress({ current: 0, total: days });
    const progressToastId = `range-export-${format}`;
    toast.loading(`기간 ${format.toUpperCase()} 생성 중... (0/${days}일)`, { id: progressToastId });
    const all: ExportRow[] = [];
    const failExport = (reason: string, opts?: { allowRetry?: boolean; kind?: ExportFailKind }) => {
      printWindow?.close();
      if (!alive.current) return;
      toast.dismiss(progressToastId);
      const kind = classifyExportError(reason, opts?.kind);
      const guide = EXPORT_HELP[kind];
      const allowRetry = opts?.allowRetry ?? guide.allowRetry;
      const failToastId = `${progressToastId}-fail`;
      toast.error(`기간 ${format.toUpperCase()} 내보내기 실패 · ${guide.title}`, {
        id: failToastId,
        description: (
          <div className="space-y-2">
            <p className="text-xs leading-relaxed text-muted-foreground">{guide.summary}</p>
            <p className="text-[11px] leading-relaxed text-muted-foreground/80">원인: {reason}</p>
            <button
              type="button"
              onClick={() => {
                setExportHelp({ kind, reason, format });
                toast.dismiss(failToastId);
              }}
              className="text-xs font-medium text-gold underline underline-offset-2 hover:text-gold/80"
            >
              자세한 도움말 보기 →
            </button>
          </div>
        ),
        duration: 14000,
        action: allowRetry
          ? {
              label: "재시도",
              onClick: () => {
                void exportRange(format);
              },
            }
          : undefined,
      });
    };
    try {
      for (let i = 0; i < days; i++) {
        if (rangeCancelRef.current || !alive.current) {
          printWindow?.close();
          toast.dismiss(progressToastId);
          toast.info(`기간 내보내기를 취소했습니다 (${i}/${days}일 처리)`);
          return;
        }
        const d = addDays(start, i);
        try {
          all.push(...(await buildRowsForDate(d)));
        } catch (err) {
          const msg = safeActionError(err, "일정을 내보내지 못했습니다.");
          failExport(`${formatYMD(d)} 처리 중 오류: ${msg}`, { kind: "daily" });
          return;
        }
        setRangeProgress({ current: i + 1, total: days });
        toast.loading(`기간 ${format.toUpperCase()} 생성 중... (${i + 1}/${days}일)`, {
          id: progressToastId,
        });
        // 한 프레임 양보하여 취소 버튼이 반응하도록 함
        if (i % 3 === 2) {
          await new Promise((r) => setTimeout(r, 0));
        }
      }
    } finally {
      if (alive.current) {
        setRangeExporting(false);
        setRangeProgress({ current: 0, total: 0 });
      }
    }
    if (rangeCancelRef.current) {
      printWindow?.close();
      toast.dismiss(progressToastId);
      setRangeExporting(false);
      setRangeProgress({ current: 0, total: 0 });
      return;
    }

    const filtered = filterCalendarRows(all, filters);
    if (filtered.length === 0) {
      failExport("해당 기간/필터 조건에 일치하는 일정이 없습니다.", {
        kind: "empty",
        allowRetry: false,
      });
      setRangeExporting(false);
      setRangeProgress({ current: 0, total: 0 });
      return;
    }
    const orientation: "portrait" | "landscape" = resolveOrientation(days);

    const title = `기간 일정 (${rangeFrom} ~ ${rangeTo} · ${days}일)${titleSuffix}`;
    try {
      if (
        finishExport(
          "range",
          format,
          title,
          `schedule_${rangeFrom}_to_${rangeTo}`,
          filtered,
          orientation,
          printWindow,
        )
      ) {
        toast.dismiss(progressToastId);
        toast.success(`기간 ${format.toUpperCase()} 생성 완료 (${days}일, ${filtered.length}건)`);
      } else {
        failExport("PDF 창을 열 수 없습니다.", { kind: "popup" });
      }
    } catch (err) {
      const msg = safeActionError(err, "일정을 내보내지 못했습니다.");
      failExport(msg || "알 수 없는 오류가 발생했습니다.");
    } finally {
      setRangeExporting(false);
      setRangeProgress({ current: 0, total: 0 });
    }
  };

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-gold/15 bg-background/40 p-3">
        <Download className="h-3.5 w-3.5 text-gold" />
        <span className="text-xs text-muted-foreground mr-1">
          내보내기{filterSummary ? ` (필터 적용: ${filterSummary})` : ""}:
        </span>
        <Button
          size="sm"
          variant="outline"
          className="h-7 text-xs"
          onClick={() => exportPeriod("selected", "csv")}
          disabled={!selected}
        >
          선택일 CSV
        </Button>
        <Button
          size="sm"
          variant="outline"
          className="h-7 text-xs"
          onClick={() => exportPeriod("selected", "pdf")}
          disabled={!selected}
        >
          선택일 PDF
        </Button>
        <Button
          size="sm"
          variant="outline"
          className="h-7 text-xs"
          onClick={() => exportPeriod("week", "csv")}
        >
          주간 CSV
        </Button>
        <Button
          size="sm"
          variant="outline"
          className="h-7 text-xs"
          onClick={() => exportPeriod("week", "pdf")}
        >
          주간 PDF
        </Button>
        <span className="text-[11px] text-muted-foreground ml-auto">
          주간: {formatYMD(weekStart)} ~ {formatYMD(addDays(weekStart, 6))}
        </span>
      </div>
      {/* 사용자 지정 기간 내보내기 */}
      <div className="mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-gold/15 bg-background/40 p-3">
        <Download className="h-3.5 w-3.5 text-gold" />
        <span className="text-xs text-muted-foreground mr-1">기간 내보내기:</span>
        <input
          type="date"
          aria-label="내보내기 시작일"
          value={rangeFrom}
          onChange={(e) => setRangeFrom(e.target.value)}
          className="min-h-11 min-w-0 max-w-full rounded-md border border-border/60 bg-background/60 px-2 text-base"
        />
        <span className="text-xs text-muted-foreground">~</span>
        <input
          type="date"
          aria-label="내보내기 종료일"
          value={rangeTo}
          onChange={(e) => setRangeTo(e.target.value)}
          className="min-h-11 min-w-0 max-w-full rounded-md border border-border/60 bg-background/60 px-2 text-base"
        />
        {[7, 14, 30].map((n) => (
          <button
            key={n}
            type="button"
            onClick={() => {
              const s = new Date(today);
              const e = new Date(today);
              e.setDate(s.getDate() + n - 1);
              setRangeFrom(formatYMD(s));
              setRangeTo(formatYMD(e));
            }}
            className="h-7 rounded-md border border-border/60 bg-background/40 px-2 text-[11px] text-muted-foreground hover:text-foreground hover:border-gold/40"
          >
            오늘부터 {n}일
          </button>
        ))}
        <Button
          size="sm"
          variant="outline"
          className="h-7 text-xs"
          onClick={() => exportRange("csv")}
          disabled={rangeExporting}
        >
          {rangeExporting ? "내보내는 중..." : "기간 CSV"}
        </Button>
        <Button
          size="sm"
          variant="outline"
          className="h-7 text-xs"
          onClick={() => exportRange("pdf")}
          disabled={rangeExporting}
        >
          {rangeExporting ? "내보내는 중..." : "기간 PDF"}
        </Button>
        {rangeExporting && (
          <Button
            size="sm"
            variant="destructive"
            className="h-7 text-xs"
            onClick={() => {
              rangeCancelRef.current = true;
            }}
          >
            취소
          </Button>
        )}
        {rangeExporting && rangeProgress.total > 0 && (
          <div className="flex w-full items-center gap-2 mt-1">
            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-background/60 border border-border/40">
              <div
                className="h-full bg-gold transition-all duration-150"
                style={{
                  width: `${Math.round((rangeProgress.current / rangeProgress.total) * 100)}%`,
                }}
              />
            </div>
            <span className="text-[11px] text-muted-foreground tabular-nums">
              {rangeProgress.current}/{rangeProgress.total}일 (
              {Math.round((rangeProgress.current / rangeProgress.total) * 100)}%)
            </span>
          </div>
        )}
        <div className="flex w-full flex-wrap items-center gap-2 mt-1">
          <span className="text-[11px] text-muted-foreground">PDF 방향:</span>
          {(
            [
              { v: "auto", label: "자동" },
              { v: "portrait", label: "세로" },
              { v: "landscape", label: "가로" },
            ] as const
          ).map((o) => (
            <button
              key={o.v}
              type="button"
              onClick={() => setOrientationMode(o.v)}
              disabled={rangeExporting}
              className={`h-7 rounded-md border px-2 text-[11px] transition-colors disabled:opacity-50 ${
                orientationMode === o.v
                  ? "border-gold/60 bg-gold/10 text-foreground"
                  : "border-border/60 bg-background/40 text-muted-foreground hover:text-foreground hover:border-gold/40"
              }`}
            >
              {o.label}
            </button>
          ))}
          {orientationMode === "auto" && (
            <label className="flex items-center gap-1 text-[11px] text-muted-foreground">
              가로 전환 기준:
              <input
                type="number"
                min={1}
                max={92}
                value={autoLandscapeThreshold}
                disabled={rangeExporting}
                onChange={(e) => {
                  const n = parseInt(e.target.value, 10);
                  if (!isNaN(n) && n >= 1 && n <= 92) setAutoLandscapeThreshold(n);
                }}
                className="h-7 w-14 rounded-md border border-border/60 bg-background/40 px-2 text-[11px] text-foreground"
              />
              일 이상
            </label>
          )}
          <span className="text-[11px] text-muted-foreground">
            {(() => {
              if (!rangeFrom || !rangeTo) return "";
              const s = new Date(rangeFrom + "T00:00:00");
              const e = new Date(rangeTo + "T00:00:00");
              if (isNaN(s.getTime()) || isNaN(e.getTime()) || e < s) return "";
              const d = Math.floor((e.getTime() - s.getTime()) / 86400000) + 1;
              const o = resolveOrientation(d);
              return `→ ${o === "landscape" ? "가로" : "세로"}로 출력`;
            })()}
          </span>
        </div>
        <span className="text-[11px] text-muted-foreground ml-auto">
          {(() => {
            if (!rangeFrom || !rangeTo) return "";
            const s = new Date(rangeFrom + "T00:00:00");
            const e = new Date(rangeTo + "T00:00:00");
            if (isNaN(s.getTime()) || isNaN(e.getTime()) || e < s) return "";
            const d = Math.floor((e.getTime() - s.getTime()) / 86400000) + 1;
            return `${d}일`;
          })()}
        </span>
      </div>
      {/* 내보내기 컬럼 선택 */}
      <div className="mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-gold/15 bg-background/40 p-3">
        <span className="text-xs text-muted-foreground mr-1">내보낼 항목:</span>
        {EXPORT_COLUMNS.map((c) => {
          const checked = exportCols.has(c.key);
          return (
            <label
              key={c.key}
              className={`flex items-center gap-1.5 cursor-pointer rounded-md border px-2 py-1 text-xs transition-colors ${
                checked
                  ? "border-gold/60 bg-gold/10 text-foreground"
                  : "border-border/60 bg-background/40 text-muted-foreground hover:text-foreground"
              }`}
            >
              <input
                type="checkbox"
                className="h-3 w-3 accent-[hsl(var(--gold,45_70%_55%))]"
                checked={checked}
                onChange={() => toggleExportCol(c.key)}
              />
              {c.label}
            </label>
          );
        })}
        <button
          type="button"
          onClick={() => setExportCols(new Set(EXPORT_COLUMNS.map((c) => c.key)))}
          className="ml-auto text-[11px] text-muted-foreground hover:text-foreground underline-offset-2 hover:underline"
        >
          전체 선택
        </button>
      </div>

      <TeacherScheduleExportHelp
        tarotistId={tarotistId}
        exportHelp={exportHelp}
        setExportHelp={setExportHelp}
        rangeFrom={rangeFrom}
        onShowDate={onShowDate}
        onRetry={exportRange}
      />
    </>
  );
}
