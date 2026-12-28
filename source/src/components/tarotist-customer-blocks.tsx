import { useCallback, useEffect, useRef, useState } from "react";
import { safeActionError } from "@/lib/action-error";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import {
  blockReasons,
  listCustomerBlocks,
  setCustomerBlock,
  type CustomerBlock,
  type CustomerRelationship,
  type AuditEntry,
} from "@/lib/availability-management";

export function TarotistCustomerBlocks({
  tarotistId,
  adminReview = false,
  onReviewCustomer,
}: {
  tarotistId: string;
  adminReview?: boolean;
  onReviewCustomer?: (customerId: string) => void;
}) {
  const [relationships, setRelationships] = useState<CustomerRelationship[]>([]),
    [blocks, setBlocks] = useState<CustomerBlock[]>([]),
    [history, setHistory] = useState<AuditEntry[]>([]);
  const [customer, setCustomer] = useState(""),
    [reasonCode, setReasonCode] = useState("safety"),
    [note, setNote] = useState("");
  const [confirmed, setConfirmed] = useState(false),
    [loading, setLoading] = useState(true),
    [saving, setSaving] = useState(false);
  const [error, setError] = useState(""),
    [message, setMessage] = useState("");
  const generation = useRef(0);
  const invalidate = useCallback(() => {
    generation.current += 1;
  }, []);
  const reload = useCallback(async () => {
    const request = ++generation.current;
    setLoading(true);
    setError("");
    try {
      const result = await listCustomerBlocks(supabase, tarotistId);
      if (request === generation.current) {
        setRelationships(result.relationships);
        setBlocks(result.blocks);
        setHistory(result.history);
      }
    } catch (cause) {
      if (request === generation.current)
        setError(safeActionError(cause, "고객 목록을 불러오지 못했습니다."));
    } finally {
      if (request === generation.current) setLoading(false);
    }
  }, [tarotistId]);
  useEffect(() => {
    setRelationships([]);
    setBlocks([]);
    setHistory([]);
    setCustomer("");
    setNote("");
    setConfirmed(false);
    setMessage("");
    void reload();
    return invalidate;
  }, [reload, invalidate]);
  const active = blocks.find((row) => row.customer_id === customer);
  const submit = async (blocked: boolean) => {
    if (saving || !confirmed || !customer) return;
    setSaving(true);
    setError("");
    const request = generation.current;
    try {
      await setCustomerBlock(supabase, {
        tarotistId,
        customerId: customer,
        blocked,
        reasonCode,
        internalNote: note,
        expectedRevision: active?.revision,
      });
      if (request !== generation.current) return;
      setMessage(
        blocked
          ? "이 상담사의 신규 예약을 제한했습니다. 기존 예약과 후기 권리는 유지됩니다."
          : "차단을 해제했습니다.",
      );
      setConfirmed(false);
      await reload();
    } catch (cause) {
      if (request === generation.current)
        setError(safeActionError(cause, "고객 제한 설정을 저장하지 못했습니다."));
    } finally {
      setSaving(false);
    }
  };
  return (
    <section
      aria-labelledby={`customer-block-title-${tarotistId}`}
      className="space-y-4 rounded-xl border border-border bg-card p-5"
    >
      <h2 id={`customer-block-title-${tarotistId}`} className="font-serif text-xl text-gold">
        {adminReview ? "고객 차단 검토·해제" : "내 상담 고객의 신규 예약 제한"}
      </h2>
      <p className="text-sm text-muted-foreground">
        실제 예약 관계가 있는 고객만 관리합니다. 이 상담사의 향후 신규 예약만 제한하며, 다른 상담사
        예약·로그인·기존 예약의 입금·변경·취소·완료 상담 후기 작성과 수정 권리는 유지합니다.
      </p>
      <p className="text-sm">
        낮은 별점이나 환불 요청은 차단·후기 숨김의 근거가 아닙니다. 사유와 메모는 고객에게 공개되지
        않으며 관리 감사 이력에 남습니다.
      </p>
      {loading ? (
        <p role="status">고객 목록을 불러오는 중…</p>
      ) : (
        <fieldset disabled={saving} className="space-y-3">
          <label className="block text-sm">
            예약 관계가 있는 고객
            <select
              className="mt-1 h-10 w-full rounded-md border bg-background px-3"
              value={customer}
              onChange={(e) => {
                setCustomer(e.target.value);
                setReasonCode(
                  blocks.find((b) => b.customer_id === e.target.value)?.reason_code ?? "safety",
                );
                setConfirmed(false);
                setNote("");
              }}
            >
              <option value="">고객 선택</option>
              {relationships
                .filter(
                  (row) =>
                    !adminReview || blocks.some((block) => block.customer_id === row.customer_id),
                )
                .map((row) => (
                  <option value={row.customer_id} key={row.customer_id}>
                    {row.display_label} · 최근 예약 {row.last_booking_date}
                  </option>
                ))}
            </select>
          </label>
          <label className="block text-sm">
            사유
            <select
              className="mt-1 h-10 w-full rounded-md border bg-background px-3"
              value={reasonCode}
              onChange={(e) => setReasonCode(e.target.value)}
            >
              {Object.entries(blockReasons).map(([value, label]) => (
                <option value={value} key={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-sm">
            내부 메모·해제 사유
            <textarea
              className="mt-1 min-h-20 w-full rounded-md border bg-background p-3"
              maxLength={500}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input
              className="mt-1"
              type="checkbox"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
            />
            대상 고객과 영향을 확인했습니다. 기존 예약·후기 권리는 유지됩니다.
          </label>
          <div className="flex flex-wrap gap-2">
            {!adminReview && (
              <Button disabled={!customer || !confirmed} onClick={() => void submit(true)}>
                {saving ? "저장 중…" : active?.is_active ? "차단 사유 수정" : "신규 예약 차단"}
              </Button>
            )}
            <Button
              variant="outline"
              disabled={!active?.is_active || !confirmed}
              onClick={() => void submit(false)}
            >
              차단 해제
            </Button>
          </div>
        </fieldset>
      )}
      {error && (
        <div role="alert" className="text-sm text-destructive">
          {error}{" "}
          <Button size="sm" variant="outline" disabled={saving} onClick={() => void reload()}>
            다시 불러오기
          </Button>
        </div>
      )}
      {message && (
        <p role="status" className="text-sm">
          {message}
        </p>
      )}
      {!loading && (
        <div>
          <h3 className="mb-2 text-sm font-semibold">차단 목록·해제 기록</h3>
          <ul className="space-y-2">
            {blocks.length === 0 && (
              <li className="text-sm text-muted-foreground">차단 기록이 없습니다.</li>
            )}
            {blocks.map((row) => (
              <li className="rounded border p-3 text-sm" key={row.customer_id}>
                <p>
                  고객 · {row.customer_id.slice(-6)} · {row.is_active ? "차단 중" : "해제됨"}
                </p>
                <p className="break-words text-muted-foreground">
                  {blockReasons[row.reason_code as keyof typeof blockReasons]}: {row.internal_note}
                </p>
                <Button
                  className="mt-2"
                  size="sm"
                  variant="outline"
                  disabled={saving}
                  onClick={() => {
                    setCustomer(row.customer_id);
                    setReasonCode(row.reason_code);
                    setNote("");
                    setConfirmed(false);
                  }}
                >
                  이 고객 선택
                </Button>
                {adminReview && onReviewCustomer && row.is_active && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="mt-2"
                    disabled={saving}
                    onClick={() => onReviewCustomer(row.customer_id)}
                  >
                    고객 차단 사유·제재 검토
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      <details className="text-sm">
        <summary>감사 이력 ({history.length}, 최근 100건)</summary>
        <ul className="space-y-2">
          {history.map((entry) => (
            <li key={entry.id}>
              {new Date(entry.occurred_at).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" })} ·{" "}
              {entry.action} · 수행자 …{entry.actor_id.slice(-6)}
              <p className="break-words text-muted-foreground">{entry.internal_note}</p>
            </li>
          ))}
        </ul>
      </details>
    </section>
  );
}
