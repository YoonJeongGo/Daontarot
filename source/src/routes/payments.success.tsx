import { createFileRoute, Link, useSearch } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { CheckCircle2, Loader2, XCircle } from "lucide-react";
import { SiteHeader } from "@/components/site-header";
import { SiteFooter } from "@/components/site-footer";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { confirmTossPaymentFn } from "@/lib/toss-payment.functions";

/** 결제창 성공 복귀 경로 — 서버에서 승인(실제 입금 확정)을 검증한다. */
export const Route = createFileRoute("/payments/success")({
  ssr: false,
  validateSearch: (s: Record<string, unknown>) => ({
    paymentKey: typeof s["paymentKey"] === "string" ? s["paymentKey"] : "",
    orderId: typeof s["orderId"] === "string" ? s["orderId"] : "",
    amount: Number(s["amount"] ?? 0),
  }),
  component: PaymentSuccessPage,
  head: () => ({
    meta: [
      { title: "결제 확인 중 — 타로 상담 예약 | 다온신타로" },
      { name: "description", content: "타로 상담 예약 결제가 정상적으로 완료됐는지 확인합니다." },
      { property: "og:title", content: "결제 확인 중 — 타로 상담 예약" },
      {
        property: "og:description",
        content: "결제 승인 결과와 예약 확정 여부를 확인할 수 있습니다.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
});

function PaymentSuccessPage() {
  const { paymentKey, orderId, amount } = useSearch({ from: "/payments/success" });
  const confirm = useServerFn(confirmTossPaymentFn);
  const [state, setState] = useState<"loading" | "done" | "pending" | "error">("loading");
  const [message, setMessage] = useState("");
  const [receipt, setReceipt] = useState<string | null>(null);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void (async () => {
      try {
        const res = await confirm({ data: { paymentKey, orderId, amount } });
        setReceipt(res.receiptUrl);
        // 가상계좌 등은 발급만 된 상태 — 실제 입금 후 확정된다고 안내한다.
        if (res.paid) {
          setMessage(`${res.amount.toLocaleString()}원 결제가 완료됐어요.`);
          setState("done");
        } else {
          setMessage(
            `${res.amount.toLocaleString()}원 입금 대기 중이에요. 안내된 계좌로 이체하면 예약이 확정됩니다.`,
          );
          setState("pending");
        }
      } catch (e) {
        setMessage(e instanceof Error ? e.message : "결제 승인에 실패했어요");
        setState("error");
      }
    })();
  }, [confirm, paymentKey, orderId, amount]);

  return (
    <div className="min-h-screen bg-background">
      <SiteHeader />
      <main className="container mx-auto max-w-xl px-4 py-16" data-testid="payment-success">
        <Card>
          <CardContent className="flex flex-col items-center gap-3 py-10 text-center">
            {state === "loading" && (
              <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
            )}
            {state === "done" && <CheckCircle2 className="h-8 w-8 text-primary" />}
            {state === "pending" && <Loader2 className="h-8 w-8 text-amber-500" aria-hidden />}
            {state === "error" && <XCircle className="h-8 w-8 text-destructive" />}
            <p className="text-lg font-medium">
              {state === "loading" ? "결제를 확인하는 중이에요…" : message}
            </p>
            {receipt && (
              <a href={receipt} target="_blank" rel="noreferrer" className="text-sm underline">
                영수증 보기
              </a>
            )}
            <Button asChild className="mt-2">
              <Link to="/reserve">내 예약으로 돌아가기</Link>
            </Button>
          </CardContent>
        </Card>
      </main>
      <SiteFooter />
    </div>
  );
}
