import { createFileRoute, Link, useSearch } from "@tanstack/react-router";
import { XCircle } from "lucide-react";
import { SiteHeader } from "@/components/site-header";
import { SiteFooter } from "@/components/site-footer";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";

/** 결제창 실패/취소 복귀 경로. */
export const Route = createFileRoute("/payments/fail")({
  ssr: false,
  validateSearch: (s: Record<string, unknown>) => ({
    message: typeof s["message"] === "string" ? s["message"] : "",
    code: typeof s["code"] === "string" ? s["code"] : "",
  }),
  component: PaymentFailPage,
  head: () => ({
    meta: [
      { title: "결제가 완료되지 않았어요 | 다온신타로" },
      {
        name: "description",
        content: "타로 상담 예약 결제가 중단되었습니다. 다시 시도할 수 있습니다.",
      },
      { property: "og:title", content: "결제가 완료되지 않았어요" },
      {
        property: "og:description",
        content: "결제가 중단된 이유를 확인하고 다시 결제할 수 있습니다.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
});

function PaymentFailPage() {
  const { message, code } = useSearch({ from: "/payments/fail" });
  return (
    <div className="min-h-screen bg-background">
      <SiteHeader />
      <main className="container mx-auto max-w-xl px-4 py-16" data-testid="payment-fail">
        <Card>
          <CardContent className="flex flex-col items-center gap-3 py-10 text-center">
            <XCircle className="h-8 w-8 text-destructive" />
            <p className="text-lg font-medium">결제가 완료되지 않았어요</p>
            <p className="text-sm text-muted-foreground">
              {message || "결제가 취소되었거나 중단되었습니다."}
              {code ? ` (${code})` : ""}
            </p>
            <Button asChild className="mt-2">
              <Link to="/reserve">예약 화면으로 돌아가기</Link>
            </Button>
          </CardContent>
        </Card>
      </main>
      <SiteFooter />
    </div>
  );
}
