import { safeActionError } from "@/lib/action-error";
import { useEffect, useRef, useState } from "react";
import {
  Loader2,
  Download,
  FileText,
  FileSpreadsheet,
  Trash2,
  Printer,
  ArrowUpDown,
  Search,
  CalendarDays,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "@/lib/toast-dedupe";
import { openSafePrintPreview, sanitizeExportCsv } from "@/lib/export-safety";
import { exportHistoryBounds, recentExportRange } from "@/lib/export-history-range";

type ExportRecord = {
  id: string;
  kind: "selected" | "week" | "range" | string;
  format: "csv" | "pdf";
  title: string;
  filename: string;
  content: string;
  row_count: number;
  filters: {
    depositorSearch?: string | null;
    availableOnly?: boolean;
    statuses?: string[] | null;
  } | null;
  created_at: string;
};

const STATUS_LABEL: Record<string, string> = {
  pending_payment: "입금대기",
  confirmed: "확정",
  completed: "완료",
  cancelled: "취소",
  refunded: "환불",
};

const KIND_LABEL: Record<string, string> = {
  selected: "선택일",
  week: "주간",
  range: "기간",
};

export function ExportHistoryList({ userId }: { userId: string }) {
  return <ExportHistoryContent key={userId} userId={userId} />;
}

function ExportHistoryContent({ userId }: { userId: string }) {
  const [items, setItems] = useState<ExportRecord[]>([]);
  const [loading, setLoading] = useState(true);

  const [dateFrom, setDateFrom] = useState(() => recentExportRange(7).from);
  const [dateTo, setDateTo] = useState(() => recentExportRange(7).to);
  const [sortAsc, setSortAsc] = useState(false);
  const [error, setError] = useState("");
  const generation = useRef(0);

  useEffect(() => {
    const request = ++generation.current;
    setLoading(true);
    setItems([]);
    setError("");
    void (async () => {
      try {
        const bounds = exportHistoryBounds(dateFrom, dateTo);
        if (!userId) return;
        let q = supabase.from("export_history").select("*").eq("user_id", userId);
        if (bounds.from) q = q.gte("created_at", bounds.from);
        if (bounds.to) q = q.lte("created_at", bounds.to);
        const { data, error: loadError } = await q
          .order("created_at", { ascending: sortAsc })
          .limit(30);
        if (loadError) throw loadError;
        if (generation.current === request) setItems((data ?? []) as ExportRecord[]);
      } catch (cause) {
        if (generation.current === request)
          setError(safeActionError(cause, "내보내기 이력을 불러오지 못했습니다."));
      } finally {
        if (generation.current === request) setLoading(false);
      }
    })();
    return () => {
      generation.current += 1;
    };
  }, [userId, dateFrom, dateTo, sortAsc]);

  const setPreset = (days: 7 | 14 | 30) => {
    const range = recentExportRange(days);
    setDateFrom(range.from);
    setDateTo(range.to);
  };
  const isPreset = (days: 7 | 14 | 30) => {
    const range = recentExportRange(days);
    return dateFrom === range.from && dateTo === range.to;
  };

  const redownload = (item: ExportRecord) => {
    if (item.format === "csv") {
      let content: string;
      try {
        content = sanitizeExportCsv(item.content);
      } catch {
        toast.error("저장된 CSV 형식을 확인할 수 없어 다운로드하지 못했습니다");
        return;
      }
      const blob = new Blob([content], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = item.filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } else {
      const w = window.open("", "_blank");
      if (!w) {
        toast.error("팝업이 차단되어 PDF 창을 열 수 없습니다");
        return;
      }
      openSafePrintPreview(item.content, w);
    }
  };

  const remove = async (id: string) => {
    if (!confirm("이 내보내기 기록을 삭제할까요?")) return;
    const request = generation.current;
    const { error } = await supabase
      .from("export_history")
      .delete()
      .eq("id", id)
      .eq("user_id", userId);
    if (generation.current !== request) return;
    if (error) {
      toast.error(safeActionError(error, "내보내기 이력을 삭제하지 못했습니다."));
      return;
    }
    setItems((prev) => prev.filter((x) => x.id !== id));
    toast.success("삭제되었습니다");
  };

  const formatFilters = (f: ExportRecord["filters"]) => {
    if (!f) return "";
    const parts: string[] = [];
    if (f.depositorSearch) parts.push(`예약자: "${f.depositorSearch}"`);
    if (f.availableOnly) parts.push("가용만");
    else if (f.statuses && f.statuses.length)
      parts.push(`상태: ${f.statuses.map((s) => STATUS_LABEL[s] ?? s).join("/")}`);
    return parts.join(" · ");
  };

  const resultCount = items.length;

  return (
    <div className="space-y-4">
      {/* 필터 바 */}
      <div className="rounded-xl border border-gold/20 bg-card/40 backdrop-blur-sm p-4 space-y-3">
        <div className="flex flex-wrap items-end gap-3">
          <div className="flex items-center gap-2">
            <CalendarDays className="h-4 w-4 text-gold" />
            <span className="text-sm font-medium text-foreground">내보낸 날짜 (한국 시간)</span>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <Input
              type="date"
              aria-label="내보내기 이력 시작일"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="w-40 h-9 text-sm"
            />
            <span className="text-muted-foreground text-sm">~</span>
            <Input
              type="date"
              aria-label="내보내기 이력 종료일"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="w-40 h-9 text-sm"
            />
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <Button
              size="sm"
              variant={isPreset(7) ? "default" : "outline"}
              className="h-8 text-xs"
              onClick={() => setPreset(7)}
            >
              최근 7일
            </Button>
            <Button
              size="sm"
              variant={isPreset(14) ? "default" : "outline"}
              className="h-8 text-xs"
              onClick={() => setPreset(14)}
            >
              최근 14일
            </Button>
            <Button
              size="sm"
              variant={isPreset(30) ? "default" : "outline"}
              className="h-8 text-xs"
              onClick={() => setPreset(30)}
            >
              최근 30일
            </Button>
          </div>
          <Button
            size="sm"
            variant="outline"
            className="h-8 text-xs gap-1 ml-auto"
            onClick={() => setSortAsc((p) => !p)}
          >
            <ArrowUpDown className="h-3.5 w-3.5" />
            {sortAsc ? "오래된순" : "최신순"}
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          {loading ? (
            "내보내기 이력을 불러오는 중입니다."
          ) : error ? (
            "조회에 실패했습니다."
          ) : resultCount > 0 ? (
            <>
              <Search className="inline h-3 w-3 mr-1 -mt-0.5" />
              {resultCount}건의 내보내기 이력이 있습니다.
            </>
          ) : (
            "해당 기간에 내보내기 이력이 없습니다."
          )}
        </p>
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      {loading && (
        <div className="flex justify-center py-12">
          <Loader2 className="h-5 w-5 animate-spin text-gold" />
        </div>
      )}

      {!loading && !error && items.length === 0 && (
        <div className="rounded-2xl border border-dashed border-border bg-muted/10 p-10 text-center">
          <Download className="h-8 w-8 mx-auto text-muted-foreground mb-3" />
          <p className="text-sm text-muted-foreground">아직 저장된 내보내기 이력이 없습니다.</p>
          <p className="text-xs text-muted-foreground mt-1">
            가용시간 관리 페이지에서 CSV/PDF로 내보내면 여기에 자동으로 기록됩니다.
          </p>
        </div>
      )}

      {!loading && items.length > 0 && (
        <ul className="space-y-3">
          {items.map((item) => {
            const filterText = formatFilters(item.filters);
            const dt = new Date(item.created_at);
            return (
              <li
                key={item.id}
                className="rounded-xl border border-gold/20 bg-card/40 backdrop-blur-sm p-4 flex flex-wrap items-start gap-3"
              >
                <div className="shrink-0 mt-1">
                  {item.format === "csv" ? (
                    <FileSpreadsheet className="h-5 w-5 text-gold" />
                  ) : (
                    <FileText className="h-5 w-5 text-gold" />
                  )}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2 mb-1">
                    <span className="text-[10px] px-1.5 py-0.5 rounded border border-gold/30 bg-gold/10 text-gold font-medium uppercase">
                      {item.format}
                    </span>
                    <span className="text-[10px] px-1.5 py-0.5 rounded border border-border bg-muted/30 text-muted-foreground font-medium">
                      {KIND_LABEL[item.kind] ?? item.kind}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {dt.toLocaleString("ko-KR")} · {item.row_count}건
                    </span>
                  </div>
                  <p className="text-sm font-medium text-foreground truncate">{item.title}</p>
                  <p className="text-xs text-muted-foreground truncate font-mono">
                    {item.filename}
                  </p>
                  {filterText && (
                    <p className="text-[11px] text-muted-foreground mt-1">필터: {filterText}</p>
                  )}
                </div>
                <div className="flex items-center gap-2 ml-auto">
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-8 text-xs gap-1.5"
                    onClick={() => redownload(item)}
                  >
                    {item.format === "csv" ? (
                      <>
                        <Download className="h-3.5 w-3.5" />
                        다운로드
                      </>
                    ) : (
                      <>
                        <Printer className="h-3.5 w-3.5" />
                        인쇄/저장
                      </>
                    )}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-8 w-8 p-0 text-muted-foreground hover:text-destructive"
                    onClick={() => remove(item.id)}
                    title="삭제"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
