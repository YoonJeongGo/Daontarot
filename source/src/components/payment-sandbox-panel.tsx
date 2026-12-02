import { useCallback, useEffect, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import {
  sandboxStatusFn,
  sandboxCreateOrderFn,
  sandboxReconcileFn,
  sandboxSimulateFn,
  sandboxCancelFn,
  type SandboxStatus,
  type SandboxScenario,
} from "@/lib/payment-sandbox.functions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
const scenarios: { value: SandboxScenario; label: string }[] = [
  { value: "deposit", label: "정상 입금" },
  { value: "partial_cancel", label: "부분 취소" },
  { value: "cancel", label: "전액 취소" },
  { value: "deposit_error", label: "입금 오류 / 대기 복귀" },
  { value: "provider_failure", label: "결제사 조회 실패" },
  { value: "db_failure", label: "DB 저장 실패" },
  { value: "missing_webhook", label: "입금 알림 누락" },
  { value: "clear_faults", label: "오류 주입 해제" },
];
const time = (v: string | null) =>
  v ? new Date(v).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" }) : "기록 없음";
export function PaymentSandboxPanel({
  bookingId: initialBookingId = "",
  admin = false,
  onOrderCreated,
}: {
  bookingId?: string;
  admin?: boolean;
  onOrderCreated?: () => void;
}) {
  const status = useServerFn(sandboxStatusFn),
    create = useServerFn(sandboxCreateOrderFn);
  const reconcile = useServerFn(sandboxReconcileFn),
    simulate = useServerFn(sandboxSimulateFn);
  const cancel = useServerFn(sandboxCancelFn);
  const inFlight = useRef(false);
  const cancelRequests = useRef<Record<string, { requestId: string; amount: number }>>({});
  const [cancelAmounts, setCancelAmounts] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState("");
  const [state, setState] = useState<SandboxStatus | null>(null),
    [error, setError] = useState("");
  const [bookingId, setBookingId] = useState(initialBookingId),
    [busy, setBusy] = useState(false);
  const [scenario, setScenario] = useState<SandboxScenario>("deposit"),
    [amount, setAmount] = useState("10000");
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let active = true;
    setState(null);
    void status()
      .then((s) => {
        if (active) setState(s);
      })
      .catch(() => {
        if (active) setError("테스트 현황을 불러오지 못했습니다. 다시 조회해주세요.");
      });
    return () => {
      active = false;
    };
  }, [status, version]);
  const execute = useCallback(async (action: () => Promise<unknown>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action();
      setVersion((v) => v + 1);
    } catch {
      setError("처리를 완료하지 못했습니다. 거래를 새로 만들기 전에 기존 주문을 재조회하세요.");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }, []);
  const orders =
    state?.orders.filter((o) => !initialBookingId || o.booking_id === initialBookingId) ?? [];
  return (
    <section
      className="rounded-2xl border border-gold/30 bg-card p-5 space-y-4"
      aria-label="결제 테스트 현황"
    >
      <h2 className="text-xl font-display text-gold">테스트 환경 / 실제 결제 아님</h2>
      <p className="text-sm text-muted-foreground">
        실제 계좌 송금·주계좌 정산을 수행하지 않습니다. 로컬 모의 결과와 토스 테스트 결과를
        구분합니다.
      </p>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      <Button variant="outline" disabled={busy} onClick={() => setVersion((v) => v + 1)}>
        현황 다시 조회
      </Button>
      {!state && !error && <p role="status">테스트 환경 확인 중…</p>}
      {state && !state.enabled && (
        <p role="status">테스트 결제를 사용할 수 없어요. 테스트 환경 설정을 확인해 주세요.</p>
      )}
      {state?.enabled && (
        <>
          <p>
            {state.mode === "simulation"
              ? "로컬 모의 · 결제사 인증은 모의입니다"
              : "토스 테스트 · 실제 테스트 API 결과를 사용합니다"}
          </p>
          <div className="space-y-2">
            <Label htmlFor="sandbox-booking">합성 고객의 테스트 예약 ID</Label>
            <Input
              id="sandbox-booking"
              value={bookingId}
              onChange={(e) => setBookingId(e.target.value)}
              readOnly={!!initialBookingId}
              autoComplete="off"
            />
            <Button
              disabled={busy || !bookingId}
              onClick={() =>
                void execute(async () => {
                  const result = await create({ data: { bookingId } });
                  onOrderCreated?.();
                  return result;
                })
              }
            >
              테스트 계좌 발급 / 기존 주문 복구
            </Button>
          </div>
          <p className="text-sm">
            계좌 발급만으로 예약은 확정되지 않습니다. 기존 주문이 있으면 같은 주문을
            조회·복구합니다.
          </p>
          {state.mode === "provider_test" && (
            <p className="text-sm">
              발급 후{" "}
              <a
                className="text-gold underline"
                href="https://developers.tosspayments.com/"
                target="_blank"
                rel="noopener noreferrer"
              >
                토스 개발자센터
              </a>
              의 같은 테스트 상점 → 테스트 결제내역 → 해당 주문의 ‘입금처리’를 실행하세요. 앱의 조회
              버튼은 입금을 발생시키지 않습니다.
            </p>
          )}
          {state.mode === "simulation" && admin && (
            <div className="flex flex-wrap items-end gap-3">
              <div>
                <Label htmlFor="sandbox-scenario">로컬 오류 주입 시나리오</Label>
                <select
                  className="block bg-background border p-2 rounded"
                  id="sandbox-scenario"
                  value={scenario}
                  onChange={(e) => setScenario(e.target.value as SandboxScenario)}
                >
                  {scenarios.map((s) => (
                    <option key={s.value} value={s.value}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </div>
              {scenario === "partial_cancel" && (
                <div>
                  <Label htmlFor="sandbox-amount">모의 취소 금액 (원)</Label>
                  <Input
                    id="sandbox-amount"
                    type="number"
                    min="1"
                    step="1"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                  />
                </div>
              )}
            </div>
          )}
          {orders.length === 0 && <p>아직 표시할 테스트 주문이 없습니다.</p>}
          {orders.map((o) => (
            <article
              key={o.order_id}
              className="border border-border rounded-xl p-4 space-y-3 break-words"
            >
              <h3 className="font-semibold">
                {o.environment === "simulation" ? "로컬 모의" : "토스 테스트"} 주문
              </h3>
              <dl className="grid sm:grid-cols-2 gap-2 text-sm">
                <div>
                  <dt>테스트 주문 / 예약</dt>
                  <dd>
                    {o.order_id}
                    <br />
                    {o.booking_id}
                  </dd>
                </div>
                <div>
                  <dt>서버 주문 금액</dt>
                  <dd>
                    {o.expected_amount.toLocaleString("ko-KR")} {o.currency}
                  </dd>
                </div>
                <div>
                  <dt>계좌 발급</dt>
                  <dd>
                    {o.issue_state} · {o.account_label ?? "미발급"}
                  </dd>
                </div>
                <div>
                  <dt>결제사 조회 상태</dt>
                  <dd>{o.provider_status ?? "미조회"}</dd>
                </div>
                <div>
                  <dt>
                    {o.environment === "simulation"
                      ? "로컬 모의 미취소 결제액"
                      : "결제사 조회 미취소 결제액"}
                  </dt>
                  <dd>{o.balance_amount?.toLocaleString("ko-KR") ?? "미확인"}원</dd>
                  {o.provider_status === "WAITING_FOR_DEPOSIT" && (
                    <p className="text-muted-foreground">
                      입금 대기: 위 금액은 입금 사실이나 은행 잔액을 증명하지 않습니다.
                    </p>
                  )}
                </div>
                <div>
                  <dt>결제사 환불 처리 상태</dt>
                  <dd>{o.refund_status ?? "미확인"}</dd>
                  <p className="text-muted-foreground">
                    결제 취소와 환불 처리는 별도입니다. 테스트 상태는 실제 환불 송금의 증거가
                    아닙니다.
                  </p>
                </div>
                <div>
                  <dt>내부 결제 / 예약 / 확정 근거</dt>
                  <dd>
                    {o.payment_status} / {o.booking_status} / {o.confirmation_basis}
                  </dd>
                </div>
                <div>
                  <dt>마지막 알림 수신 / 검증 / 처리</dt>
                  <dd>
                    {time(o.last_received_at)} / {time(o.last_verified_at)} /{" "}
                    {time(o.last_processed_at)}
                  </dd>
                </div>
                <div>
                  <dt>마지막 대조</dt>
                  <dd>
                    {time(o.last_checked_at)} · {o.last_error_code ?? "오류 기록 없음"}
                  </dd>
                </div>
              </dl>
              {o.exception_code && (
                <p role="alert">
                  검토 필요: {o.exception_code}. 결제 관측과 상담 제공 여부를 별도로 확인하세요.
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                <Button
                  disabled={busy}
                  variant="outline"
                  onClick={() => void execute(() => reconcile({ data: { orderId: o.order_id } }))}
                >
                  이 주문 재조회·대조
                </Button>
                {admin && o.environment === "simulation" && (
                  <Button
                    disabled={busy}
                    onClick={() =>
                      void execute(() =>
                        simulate({
                          data: {
                            orderId: o.order_id,
                            scenario,
                            ...(scenario === "partial_cancel" ? { amount: Number(amount) } : {}),
                          },
                        }),
                      )
                    }
                  >
                    선택한 모의 이벤트 실행
                  </Button>
                )}
              </div>
              {admin && o.environment === "provider_test" && (
                <div className="border-t border-border pt-3 space-y-2">
                  <Label htmlFor={`cancel-${o.order_id}`}>테스트 취소 금액 (원)</Label>
                  <Input
                    id={`cancel-${o.order_id}`}
                    type="number"
                    min="1"
                    step="1"
                    max={o.balance_amount ?? undefined}
                    disabled={
                      busy || !!o.pending_cancellation || !!cancelRequests.current[o.order_id]
                    }
                    value={
                      o.pending_cancellation?.amount ??
                      cancelRequests.current[o.order_id]?.amount ??
                      cancelAmounts[o.order_id] ??
                      o.balance_amount ??
                      ""
                    }
                    onChange={(e) =>
                      setCancelAmounts((v) => ({ ...v, [o.order_id]: e.target.value }))
                    }
                  />
                  <p className="text-sm">
                    관리자 전용 테스트 취소입니다. 입금 전에는 전액 취소만 가능하며, 검증된 합성
                    환불 계좌 설정이 없으면 취소를 요청할 수 없어요.
                  </p>
                  {o.pending_cancellation && (
                    <p role="status">
                      미확정 취소 요청: {o.pending_cancellation.request_id} ·{" "}
                      {o.pending_cancellation.state}. 같은 요청으로 조회·재시도합니다.
                    </p>
                  )}
                  <Button
                    disabled={busy || (!o.pending_cancellation && !(Number(o.balance_amount) > 0))}
                    onClick={() =>
                      void execute(async () => {
                        const existing = o.pending_cancellation;
                        const pending = existing
                          ? { requestId: existing.request_id, amount: existing.amount }
                          : (cancelRequests.current[o.order_id] ?? {
                              requestId: crypto.randomUUID(),
                              amount: Number(cancelAmounts[o.order_id] ?? o.balance_amount),
                            });
                        if (
                          !Number.isSafeInteger(pending.amount) ||
                          pending.amount <= 0 ||
                          (!existing && pending.amount > Number(o.balance_amount))
                        ) {
                          setError("테스트 취소 금액을 확인해주세요.");
                          return;
                        }
                        cancelRequests.current[o.order_id] = pending;
                        const result = await cancel({ data: { orderId: o.order_id, ...pending } });
                        if (result.state === "blocked") {
                          setError(
                            "테스트 환불 계좌가 설정되지 않았어요. 관리자에게 테스트 환경 설정을 요청해 주세요.",
                          );
                        } else if (result.state === "uncertain") {
                          setError(
                            "취소 결과 미확정: 새 취소 요청을 만들지 않습니다. 기존 요청을 재조회·재시도하세요.",
                          );
                        } else {
                          delete cancelRequests.current[o.order_id];
                          setNotice(
                            "테스트 취소 응답을 확인했습니다. 결제사 환불 처리 상태를 별도로 확인하세요.",
                          );
                        }
                      })
                    }
                  >
                    {o.pending_cancellation || cancelRequests.current[o.order_id]
                      ? "같은 테스트 취소 요청 재시도"
                      : "이 테스트 결제 취소"}
                  </Button>
                </div>
              )}
              <details>
                <summary>처리 이력 {o.history.length}건</summary>
                <ol className="text-sm space-y-1 mt-2">
                  {o.history.map((h, i) => (
                    <li key={`${h.created_at}-${i}`}>
                      {time(h.created_at)} · {h.action}
                    </li>
                  ))}
                </ol>
              </details>
            </article>
          ))}
        </>
      )}
    </section>
  );
}
