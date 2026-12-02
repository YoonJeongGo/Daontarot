import { useEffect, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { Loader2, ScrollText, Sparkles, Calendar } from "lucide-react";
import ReactMarkdown from "react-markdown";
import { Link } from "@tanstack/react-router";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { toast } from "@/lib/toast-dedupe";
import {
  listTarotHistoryFn,
  deleteTarotHistoryFn,
  type HistoryReading,
  type HistoryCursor,
} from "@/lib/tarot-history.functions";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
} from "@/components/ui/alert-dialog";

export function TarotHistory({ userId }: { userId: string }) {
  // Account changes discard page, selection, errors and pending responses.
  return <HistorySession key={userId} />;
}
function HistorySession() {
  const list = useServerFn(listTarotHistoryFn);
  const remove = useServerFn(deleteTarotHistoryFn);
  const [readings, setReadings] = useState<HistoryReading[]>([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<HistoryReading | null>(null);
  const [error, setError] = useState("");
  const [total, setTotal] = useState(0);
  const [pages, setPages] = useState<(HistoryCursor | null)[]>([null]);
  const [snapshot, setSnapshot] = useState<string | null>(null);
  const [next, setNext] = useState<HistoryCursor | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [deleting, setDeleting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const cursor = pages.at(-1) ?? null;

  useEffect(() => {
    let current = true;
    setLoading(true);
    setError("");
    const load = async () => {
      try {
        const result = await list({ data: { cursor, snapshot } });
        if (!current) return;
        if (!result.items.length && cursor) {
          setPages((p) => p.slice(0, -1));
          return;
        }
        setReadings(result.items);
        setTotal(result.total);
        setNext(result.next);
        if (!snapshot) setSnapshot(result.snapshot);
      } catch {
        if (current) setError("타로 기록을 불러오지 못했어요. 다시 시도해주세요.");
      } finally {
        if (current) setLoading(false);
      }
    };
    void load();
    return () => {
      current = false;
    };
  }, [list, cursor, snapshot, refresh]);

  const deleteSelected = async () => {
    if (!selected || deleting) return;
    setDeleting(true);
    try {
      await remove({ data: { id: selected.id } });
      if (!alive.current) return;
      setSelected(null);
      setConfirmDelete(false);
      setRefresh((v) => v + 1);
      toast.success("타로 기록을 삭제했습니다.");
    } catch {
      if (alive.current) toast.error("기록을 삭제하지 못했어요. 다시 시도해주세요.");
    } finally {
      if (alive.current) setDeleting(false);
    }
  };

  const formatDateTime = (iso: string) => {
    const d = new Date(iso);
    const month = d.getMonth() + 1;
    const day = d.getDate();
    const h = String(d.getHours()).padStart(2, "0");
    const m = String(d.getMinutes()).padStart(2, "0");
    return `${d.getFullYear()}.${month}.${day} ${h}:${m}`;
  };

  if (loading) {
    return (
      <div role="status" aria-label="타로 기록 불러오는 중" className="flex justify-center py-10">
        <Loader2 className="h-6 w-6 animate-spin text-gold" />
      </div>
    );
  }

  if (error)
    return (
      <div role="alert" className="py-8 text-center">
        <p>{error}</p>
        <Button onClick={() => setRefresh((v) => v + 1)}>다시 시도</Button>
      </div>
    );

  if (readings.length === 0) {
    return (
      <div className="rounded-2xl border border-dashed border-gold/30 p-10 text-center">
        <ScrollText className="h-10 w-10 text-gold/60 mx-auto mb-3" />
        <p className="text-muted-foreground mb-4">아직 저장된 타로 기록이 없습니다.</p>
        <Button variant="gold" asChild>
          <Link to="/tarot">AI 타로 보러가기</Link>
        </Button>
      </div>
    );
  }

  return (
    <>
      <div className="flex items-center justify-between gap-3 mb-3">
        <p aria-live="polite">저장된 기록 {total}개</p>
        <Button
          variant="outline"
          onClick={() => {
            setPages([null]);
            setSnapshot(null);
            setRefresh((v) => v + 1);
          }}
        >
          새로고침
        </Button>
      </div>
      <div className="space-y-3">
        {readings.map((r) => (
          <button
            key={r.id}
            onClick={() => setSelected(r)}
            className="w-full text-left rounded-2xl border border-gold/20 bg-card/40 backdrop-blur-sm p-5 hover:border-gold/50 transition-colors"
          >
            <div className="flex items-start justify-between gap-3 mb-3 flex-wrap">
              <p className="text-xs text-muted-foreground flex items-center gap-1.5">
                <Calendar className="h-3.5 w-3.5 text-gold" />
                {formatDateTime(r.created_at)}
              </p>
              <span className="text-xs px-2 py-0.5 rounded-md bg-gold/15 text-gold border border-gold/30 flex items-center gap-1">
                <Sparkles className="h-3 w-3" />
                AI 해석
              </span>
            </div>
            <p className="font-display text-base font-medium mb-3 line-clamp-2">{r.question}</p>
            <div className="flex gap-2 flex-wrap">
              {r.cards.map((c, i) => (
                <span
                  key={i}
                  className="text-xs px-2 py-1 rounded-md border border-border bg-secondary/30"
                >
                  <span className="text-gold mr-1">{c.position}</span>
                  {c.name}
                </span>
              ))}
            </div>
          </button>
        ))}
      </div>

      <nav aria-label="타로 기록 페이지" className="flex items-center justify-center gap-4 mt-5">
        <Button
          variant="outline"
          disabled={pages.length === 1}
          onClick={() => setPages((p) => p.slice(0, -1))}
        >
          이전
        </Button>
        <span>{pages.length}페이지</span>
        <Button
          variant="outline"
          disabled={!next}
          onClick={() => next && setPages((p) => [...p, next])}
        >
          다음
        </Button>
      </nav>

      <Dialog open={!!selected} onOpenChange={(o) => !o && setSelected(null)}>
        <DialogContent className="bg-card border-gold/30 max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="font-display text-xl pr-6">{selected?.question}</DialogTitle>
            <DialogDescription>선택한 AI 타로 기록의 카드와 해석입니다.</DialogDescription>
            {selected && (
              <p className="text-xs text-muted-foreground">{formatDateTime(selected.created_at)}</p>
            )}
          </DialogHeader>

          {selected && (
            <div className="space-y-5">
              <div className="grid grid-cols-3 gap-2">
                {selected.cards.map((c, i) => (
                  <div
                    key={i}
                    className="rounded-xl border border-gold/30 bg-gradient-to-br from-mystic/20 to-card p-3 text-center"
                  >
                    <p className="text-xs text-gold mb-1">{c.position}</p>
                    <p className="text-sm font-medium leading-tight mb-1">{c.name}</p>
                    <p className="text-[10px] text-muted-foreground leading-tight">{c.meaning}</p>
                  </div>
                ))}
              </div>

              <div className="rounded-xl border border-gold/20 bg-background/50 p-5">
                <div className="prose prose-invert prose-sm max-w-none prose-headings:font-display prose-headings:text-gold prose-headings:mt-4 prose-headings:mb-2 prose-p:text-foreground/90 prose-p:leading-relaxed">
                  <ReactMarkdown>
                    {selected.interpretation ?? "해석 내용이 없습니다."}
                  </ReactMarkdown>
                </div>
              </div>
              <Button variant="destructive" onClick={() => setConfirmDelete(true)}>
                이 기록 삭제
              </Button>
            </div>
          )}
        </DialogContent>
      </Dialog>
      <AlertDialog
        open={confirmDelete}
        onOpenChange={(open) => !deleting && setConfirmDelete(open)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>타로 기록을 삭제할까요?</AlertDialogTitle>
            <AlertDialogDescription>
              저장된 질문·카드·해석을 삭제하며 되돌릴 수 없습니다. 같은 요청의 AI 재호출을 막기 위한
              최소 요청 식별 기록은 남습니다.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>유지하기</AlertDialogCancel>
            <Button variant="destructive" disabled={deleting} onClick={() => void deleteSelected()}>
              {deleting ? "삭제 중…" : "삭제 확인"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
