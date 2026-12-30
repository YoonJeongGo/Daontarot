import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { supabase } from "@/integrations/supabase/client";
import type { DatabaseResult } from "@/lib/booking-contracts";
import { readCredits, matchReceipt, transferReference, type Credit } from "@/lib/bank-statement";

async function request(name: string, parameters: Record<string, unknown>) {
  const api = supabase as unknown as {
    rpc: (
      name: string,
      parameters: Record<string, unknown>,
    ) => PromiseLike<DatabaseResult> & {
      abortSignal?: (s: AbortSignal) => PromiseLike<DatabaseResult>;
    };
  };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const builder = api.rpc(name, parameters);
    return await (builder.abortSignal?.(controller.signal) ?? builder);
  } finally {
    clearTimeout(timer);
  }
}

const row = z.object({
  note: z.string().nullish(),
  id: z.string().uuid(),
  teacher: z.string(),
  depositor: z.string().nullable(),
  instant: z.boolean(),
  reportedAt: z.string().nullable(),
  price: z.number().int().positive(),
  flagged: z.boolean(),
  slot: z.string(),
  claimedAt: z.string().nullable(),
  mine: z.boolean(),
  receiptHint: z.string().nullable(),
  payoutHint: z.string().nullable(),
  refundedAt: z.string().nullable(),
  step: z.enum(["verify", "return", "claim", "payout", "done", "reconcile"]),
});
type Case = z.infer<typeof row>;
type Task = Exclude<Case["step"], "done"> | "flag";
const label = {
  verify: "입금 대조 후 확정",
  reconcile: "이전 입금 대조",
  return: "입금 확인 후 전액 반환 대기",
  flag: "불일치 안내",
  claim: "환불 담당 지정",
  payout: "송금 완료 기록",
  done: "환불 완료",
};
const guide = {
  verify:
    "은행 수취 내역의 입금자, 금액, 거래번호를 대조했어요. 예약을 확정하고 상담방 입장을 허용합니다.",
  reconcile:
    "이전 예약의 실입금을 은행 내역에서 확인했어요. 기존 입금 시각을 보존하고 거래 근거를 연결합니다.",
  return:
    "취소 또는 시간이 지난 예약의 실입금을 확인했어요. 상담을 시작하지 않고 전액 환불 대기로 전환합니다.",
  flag: "수취 내역이 맞지 않아요. 재입금하지 말고 고객센터에 문의하도록 고객에게 알립니다.",
  claim:
    "원입금과 반환 대상, 기존 이체 여부를 확인했어요. 내가 송금을 담당합니다. 다른 관리자는 이 건을 중복 처리할 수 없어요.",
  payout: "은행에서 이 고객에게 전액 이체한 내역을 확인했어요. 실제 송금이 끝났음을 기록합니다.",
};
const warnings: Record<string, string> = {
  DUPLICATE_REFERENCE: "이미 사용한 거래번호예요. 예약 번호와 은행 내역을 다시 확인해 주세요.",
  ALREADY_CLAIMED: "이미 송금 담당자가 있어요. 추가 이체하지 말고 목록을 새로고침하세요.",
  SLOT_EXPIRED: "상담 시각이 지났거나 예약이 취소됐어요. 새로고침 후 반환 여부를 확인하세요.",
  AMOUNT_CHANGED: "예약 금액이나 상태가 바뀌었어요. 목록을 새로고침하세요.",
};
const date = (s: string) =>
  new Date(s).toLocaleString("ko-KR", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Asia/Seoul",
  });
const won = (n: number) => n.toLocaleString("ko-KR") + "원";
const result = z.object({ actorId: z.string(), items: z.array(row) });
export function CashReview({
  actor,
  onChange,
  revision = 0,
}: {
  actor: string;
  onChange: () => void;
  revision?: number;
}) {
  const [items, setItems] = useState<Case[]>([]),
    [credits, setCredits] = useState<Credit[]>([]);
  const [loading, setLoading] = useState(true),
    [issue, setIssue] = useState(""),
    [info, setInfo] = useState("");
  const [selected, setSelected] = useState<{ b: Case; task: Task; candidate?: string } | null>(
    null,
  );
  const [focus, setFocus] = useState(""),
    [search, setSearch] = useState("");
  const [expanded, setExpanded] = useState(false);
  const generation = useRef<symbol | null>(null),
    box = useRef<HTMLElement>(null);
  const load = useCallback(async () => {
    const n = Symbol();
    generation.current = n;
    setLoading(true);
    setIssue("");
    try {
      const { data, error } = await request("cash_review_queue", { _actor: actor });
      if (error) throw error;
      const v = result.parse(data);
      if (v.actorId !== actor) throw Error();
      if (n === generation.current) setItems(v.items);
    } catch {
      if (n === generation.current) {
        setItems([]);
        setIssue("거래 대조 목록을 불러오지 못했어요. 권한과 연결을 확인한 뒤 새로고침하세요.");
      }
    } finally {
      if (n === generation.current) setLoading(false);
    }
  }, [actor]);
  useEffect(() => {
    const sync = () => {
      const hash = location.hash;
      setFocus(hash.startsWith("#cash-") ? hash.slice(6) : "");
      if (hash.startsWith("#cash")) {
        setSearch("");
        setExpanded(true);
        box.current?.scrollIntoView?.({ block: "start" });
      }
    };
    sync();
    window.addEventListener("hashchange", sync);
    void load();
    return () => {
      generation.current = null;
      window.removeEventListener("hashchange", sync);
    };
  }, [load, revision]);
  useEffect(() => {
    if (selected) return;
    const refresh = () => {
      if (document.visibilityState === "visible") void load();
    };
    const id = setInterval(refresh, 15000);
    window.addEventListener("focus", refresh);
    return () => {
      clearInterval(id);
      window.removeEventListener("focus", refresh);
    };
  }, [load, selected]);
  async function read(file: File) {
    setCredits([]);
    setInfo("");
    try {
      if (file.size > 512000) throw Error("500KB 이하 파일을 선택해 주세요.");
      const rows = readCredits(await file.text());
      setCredits(rows);
      setInfo("입금 내역 " + rows.length + "건 대조 중 · 자동 확정되지 않습니다.");
    } catch (e) {
      setInfo(e instanceof Error ? e.message : "파일을 읽지 못했어요.");
    }
  }
  const open = items.filter((b) => b.step !== "done"),
    receipts = open.filter((b) => !b.receiptHint);
  const refunds = open.filter((b) => b.step === "claim" || b.step === "payout").length;
  const visible = items.filter(
    (b) =>
      (!focus || b.id === focus) &&
      [b.id, b.teacher, b.depositor].join(" ").toLowerCase().includes(search.trim().toLowerCase()),
  );
  return (
    <section
      ref={box}
      id="cash"
      className="mb-6 scroll-mt-24 rounded-2xl border border-gold/30 bg-card/60 p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">입금 대조 · 환불 송금</h2>
        <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
          거래 새로고침
        </Button>
      </div>
      <p className="my-2 text-sm text-muted-foreground">
        고객 보고와 은행 내역을 대조해 주세요. 이 화면은 계좌에서 돈을 보내지 않습니다.
      </p>
      {issue && <p role="alert">{issue}</p>}
      <Button
        aria-expanded={expanded}
        variant="ghost"
        className="h-auto whitespace-normal px-0 text-gold"
        onClick={() => setExpanded(!expanded)}
      >
        {loading && !items.length
          ? "목록 확인 중"
          : issue
            ? "목록 확인 필요"
            : "입금 확인 " + (open.length - refunds) + "건 · 송금 대기 " + refunds + "건"}{" "}
        {expanded ? "접기" : "보기"}
      </Button>
      {info && (
        <p role="status" className="text-sm">
          {info}
        </p>
      )}
      {expanded && (
        <div className="space-y-3 pt-2">
          <details className="rounded-lg bg-muted/40 p-3 text-sm">
            <summary className="cursor-pointer font-semibold">
              은행 내역 파일로 대조하기 · 선택
            </summary>
            <p className="my-2">
              은행 거래내역에서 거래번호, 입금자명, 입금액 세 열만 남겨 UTF-8 CSV 또는 TSV로
              저장하세요. 금액은 숫자만 입력하세요. 파일은 이 화면에서만 읽고, 확정한 건의
              거래번호와 금액만 서버에 기록합니다.
            </p>
            <Input
              aria-label="입금 내역 파일"
              type="file"
              accept=".csv,.tsv"
              onChange={(e) => {
                const f = e.currentTarget.files?.[0];
                e.currentTarget.value = "";
                if (f) void read(f);
              }}
            />
            {!!credits.length && (
              <Button
                variant="outline"
                onClick={() => {
                  setCredits([]);
                  setInfo("");
                }}
              >
                파일 내역 비우기
              </Button>
            )}
          </details>
          <Input
            aria-label="대조할 예약 검색"
            placeholder="예약 번호, 선생님, 입금자명"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {focus && (
            <a className="block text-sm underline" href="#cash" onClick={() => setFocus("")}>
              전체 거래 보기
            </a>
          )}
          {!visible.length && !loading && !issue && (
            <p className="text-sm">
              해당 대조 건이 없어요. 입금 보고 전이라면 고객이 보고한 뒤 확인하세요.
            </p>
          )}
          {visible.map((b) => {
            const hint = matchReceipt(credits, receipts, b),
              task = b.step;
            return (
              <article
                key={b.id}
                className="space-y-2 rounded-xl border p-3 text-sm [overflow-wrap:anywhere]"
              >
                <div className="flex flex-wrap justify-between gap-2">
                  <b>
                    {b.instant ? "실시간" : "예약"} · {b.teacher} ·{" "}
                    {task === "verify" ? "확인 마감 " : ""}
                    {date(b.slot)}
                  </b>
                  <strong className="text-gold">{won(b.price)}</strong>
                </div>
                <p>
                  입금자 {b.depositor ?? "정보 없음"} ·{" "}
                  {b.reportedAt ? date(b.reportedAt) + " 보고" : "이전 기록"}
                  {b.receiptHint && " · 입금 거래 끝 " + b.receiptHint}
                </p>
                <p className="text-xs text-muted-foreground">예약 {b.id}</p>
                {b.note && <p>입금 메모 · {b.note}</p>}
                {b.flagged && <p>입금 불일치 안내를 보낸 건입니다. 고객과 먼저 확인해 주세요.</p>}
                {credits.length > 0 && !b.receiptHint && (
                  <p>
                    {!hint
                      ? "파일에 일치 내역 없음"
                      : hint === "ambiguous"
                        ? "같은 이름과 금액이 여러 건입니다. 거래를 개별 확인하세요."
                        : "이름·금액 일치 후보 · 거래 끝 " +
                          hint.reference.slice(-4) +
                          " · 시각과 예약도 대조하세요."}
                  </p>
                )}
                {task === "claim" && <p>환불 승인됨 · 담당 지정 전에는 이체하지 마세요.</p>}
                {task === "payout" && (
                  <p>
                    {b.mine
                      ? "내가 담당 중 · 은행에서 기존 이체 여부를 먼저 확인하세요. 이미 보냈다면 다시 보내지 마세요."
                      : "다른 관리자가 송금 담당 중입니다. 중복 송금하지 마세요."}{" "}
                    {b.claimedAt && date(b.claimedAt)}
                  </p>
                )}
                {task === "done" ? (
                  <p>
                    환불 완료 · {b.refundedAt && date(b.refundedAt)} · 출금 거래 끝 {b.payoutHint}
                  </p>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {(task !== "payout" || b.mine) && (
                      <Button
                        variant="gold"
                        disabled={loading}
                        onClick={() =>
                          setSelected({
                            b,
                            task,
                            candidate:
                              !b.receiptHint && hint && hint !== "ambiguous"
                                ? hint.reference
                                : undefined,
                          })
                        }
                      >
                        {label[task]}
                      </Button>
                    )}
                    {!b.flagged && (task === "verify" || task === "return") && (
                      <Button variant="outline" onClick={() => setSelected({ b, task: "flag" })}>
                        불일치 안내
                      </Button>
                    )}
                  </div>
                )}
              </article>
            );
          })}
          <p className="text-xs text-muted-foreground">
            한국 시간 기준 · 처리 중인 건과 최근 7일 이내의 환불 완료 기록을 표시합니다.
          </p>
        </div>
      )}
      {selected && (
        <ReviewDialog
          {...selected}
          actor={actor}
          close={(message) => {
            setSelected(null);
            if (message) {
              setInfo(message);
              onChange();
            } else void load();
          }}
        />
      )}
    </section>
  );
}
export function LateTransfer({
  actor,
  booking,
  onChange,
}: {
  actor: string;
  booking: {
    id: string;
    price: number;
    booking_date: string;
    booking_time: string;
    depositor_name: string | null;
    tarotists: { name: string } | null;
    is_instant: boolean;
  };
  onChange: () => void;
}) {
  const [open, setOpen] = useState(false);
  const b: Case = {
    id: booking.id,
    price: booking.price,
    teacher: booking.tarotists?.name ?? "선생님",
    slot: booking.booking_date + "T" + booking.booking_time + "+09:00",
    depositor: booking.depositor_name,
    instant: booking.is_instant,
    step: "return",
    reportedAt: null,
    flagged: false,
    claimedAt: null,
    mine: false,
    receiptHint: null,
    payoutHint: null,
    refundedAt: null,
  };
  return (
    <>
      <Button variant="outline" size="sm" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        취소 후 입금 확인
      </Button>
      {open && (
        <ReviewDialog
          actor={actor}
          b={b}
          task="return"
          close={(message) => {
            setOpen(false);
            if (message) window.location.hash = "cash-" + booking.id;
            onChange();
          }}
        />
      )}
    </>
  );
}
function ReviewDialog({
  candidate,
  actor,
  b,
  task,
  close,
}: {
  actor: string;
  b: Case;
  candidate?: string;
  task: Task;
  close: (message?: string) => void;
}) {
  const [amount, setAmount] = useState(""),
    [reference, setReference] = useState(""),
    [ack, setAck] = useState(false),
    [error, setError] = useState("");
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const proof = task !== "claim" && task !== "flag";
  const referenceMismatch = candidate && candidate !== reference.trim().toUpperCase();
  const valid =
    ack &&
    !referenceMismatch &&
    (!proof ||
      (transferReference.test(reference.trim().toUpperCase()) && amount === String(b.price)));
  async function submit() {
    if (!valid || lock.current || stale) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      const { data, error } = await request("review_cash_booking", {
        _actor: actor,
        _booking: b.id,
        _action: task,
        _amount: b.price,
        _reference: proof ? reference.trim() : "",
        _acknowledge: true,
      });
      if (error) throw error;
      const v = z
        .object({
          bookingId: z.literal(b.id),
          actorId: z.literal(actor),
          action: z.literal(task),
          duplicate: z.boolean(),
        })
        .parse(data);
      close(
        v.duplicate
          ? "이미 기록된 거래입니다. 다시 이체하지 마세요."
          : label[task] + " 처리됨 · " + won(b.price),
      );
    } catch (e) {
      const code = (e as { message?: string })?.message ?? "";
      if (code !== "DUPLICATE_REFERENCE" && code !== "CHECK_EVIDENCE") setStale(true);
      setError(
        warnings[code] ??
          "처리 결과를 확인할 수 없어요. 다시 이체하지 말고 창을 닫아 최신 목록과 은행 내역을 확인해 주세요.",
      );
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v && !lock.current) close();
      }}
    >
      <DialogContent className="max-h-[90dvh] overflow-auto">
        <DialogTitle>{label[task]}</DialogTitle>
        <DialogDescription className="[overflow-wrap:anywhere]">
          {b.teacher} · {date(b.slot)} · 입금자 {b.depositor ?? "정보 없음"} · {won(b.price)}
          <br />
          예약 {b.id}
        </DialogDescription>
        {proof && (
          <>
            <label className="space-y-1 text-sm">
              {task === "payout" ? "실제 송금액" : "실제 입금액"} (원)
              <Input
                type="text"
                inputMode="numeric"
                placeholder="숫자만 입력"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
              />
            </label>
            {amount && amount !== String(b.price) && (
              <p role="alert" className="text-sm">
                예약 전액과 일치해야 합니다. 차액은 별도 검토해 주세요.
              </p>
            )}
            <label className="space-y-1 text-sm">
              {task === "payout" ? "출금" : "입금"} 거래번호
              <Input
                autoComplete="off"
                value={reference}
                maxLength={64}
                placeholder="은행 거래번호 6~64자"
                onChange={(e) => setReference(e.target.value)}
              />
            </label>
            {referenceMismatch && reference && (
              <p role="alert" className="text-sm">
                파일의 일치 후보와 거래번호가 다릅니다. 은행 원본과 대조하고 다른 거래라면 파일
                내역을 비운 뒤 확인해 주세요.
              </p>
            )}
            <p className="text-sm text-muted-foreground">
              영문·숫자·하이픈·밑줄만 사용하세요. 계좌나 전화번호는 입력하지 마세요.
            </p>
          </>
        )}
        <label className="flex gap-2 text-sm">
          <input
            type="checkbox"
            checked={ack}
            onChange={(e) => setAck(e.target.checked)}
            className="mt-1 size-5 shrink-0"
          />
          {guide[task]}
        </label>
        {error && (
          <p role="alert" className="text-sm">
            {error}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" disabled={busy} onClick={() => close()}>
            {stale ? "닫고 새로고침" : "닫기"}
          </Button>
          <Button variant="gold" disabled={!valid || busy || stale} onClick={() => void submit()}>
            {busy ? "처리 중…" : label[task]}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
