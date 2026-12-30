import { createFileRoute, Link } from "@tanstack/react-router";
import { Calendar, Radio } from "lucide-react";
import { SiteHeader } from "@/components/site-header";
import { SiteFooter } from "@/components/site-footer";
import { Button } from "@/components/ui/button";

export const Route = createFileRoute("/pricing")({
  head: () => ({
    meta: [
      { title: "이용 안내 — 다온신타로" },
      { name: "description", content: "상담사별 예약 요금과 서비스 이용 방법을 확인하세요." },
    ],
  }),
  component: PricingPage,
});

function PricingPage() {
  return (
    <div className="min-h-screen flex flex-col">
      <SiteHeader />
      <main className="flex-1 container mx-auto px-4 py-12">
        <div className="text-center mb-12">
          <p className="text-xs tracking-[0.3em] text-gold mb-3">SERVICE GUIDE</p>
          <h1 className="font-display text-4xl md:text-5xl font-semibold mb-3">서비스 이용 안내</h1>
          <p className="text-muted-foreground">상담 내용과 예약 조건을 확인한 뒤 이용해주세요.</p>
        </div>
        <div className="grid md:grid-cols-2 gap-6 max-w-4xl mx-auto">
          <section className="rounded-3xl border border-gold/30 bg-card/50 p-8 shadow-mystic">
            <Calendar className="h-7 w-7 text-gold mb-4" />
            <h2 className="font-display text-2xl mb-3">예약 상담</h2>
            <p className="text-muted-foreground leading-relaxed mb-6">
              상담사, 인원, 상담 시간에 따라 예약 금액이 달라집니다. 예약 화면에서 총액을 확인할 수
              있어요. 예약 후 계좌 안내에 따라 입금하고 입금 보고를 제출해주세요.
            </p>
            <Button asChild variant="hero" className="w-full">
              <Link to="/consult">상담사와 예약 요금 확인</Link>
            </Button>
          </section>
          <section className="rounded-3xl border border-gold/15 bg-card/30 p-8">
            <Radio className="h-7 w-7 text-gold mb-4" />
            <h2 className="font-display text-2xl mb-3">실시간 상담</h2>
            <p className="text-muted-foreground leading-relaxed mb-6">
              접수 중인 선생님을 선택하고 요금을 확인한 뒤 요청하세요. 선생님이 수락하면 5분 안에
              입금과 입금 보고를 마쳐 주세요.
            </p>
            <Button asChild variant="outlineGold" className="w-full">
              <Link to="/instant">실시간 상담 요청하기</Link>
            </Button>
          </section>
        </div>
        <p className="text-center text-sm text-muted-foreground mt-8">
          <span className="block mb-2">구독 요금제 준비 중</span>입금 보고 후 운영자가 실제 입금
          내역을 확인하면 예약이 확정됩니다. 확인 중에는 다시 이체하지 마세요.
        </p>
      </main>
      <SiteFooter />
    </div>
  );
}
