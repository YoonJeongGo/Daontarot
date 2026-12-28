import { useId, useState } from "react";
import { Link } from "@tanstack/react-router";
import { ArrowRight } from "lucide-react";
import cardBack from "@/assets/tarot-card-thumb.webp";
import { Button } from "@/components/ui/button";
import { dailyTarotCard } from "@/lib/tarot-deck";

export function TodayTarotCard() {
  const headingId = useId();
  const resultId = useId();
  const [reading, setReading] = useState<ReturnType<typeof dailyTarotCard> | null>(null);

  return (
    <section aria-labelledby={headingId} className="container mx-auto px-4 py-16 md:py-20">
      <div className="starfield rounded-3xl border border-gold/30 bg-mystic px-5 py-10 sm:px-10 md:py-16">
        <div className="relative mx-auto grid max-w-2xl justify-items-center gap-6 text-center sm:grid-cols-[auto_minmax(0,1fr)] sm:items-center sm:justify-items-start sm:gap-9 sm:text-left">
          <img
            src={cardBack}
            alt=""
            loading="lazy"
            decoding="async"
            className="aspect-[2/3] w-20 rounded-xl border border-gold/40 object-cover shadow-glow sm:w-28"
          />
          <div className="min-w-0 space-y-4">
            <h2
              id={headingId}
              className="font-display text-3xl font-semibold break-keep md:text-4xl"
            >
              오늘의 카드 한 장
            </h2>
            <p className="text-muted-foreground break-keep">
              로그인 없이 오늘의 카드 메시지를 확인해 보세요.
            </p>
            <div className="flex flex-wrap items-center justify-center gap-3 sm:justify-start">
              <Button
                type="button"
                variant="gold"
                aria-controls={resultId}
                aria-expanded={reading !== null}
                onClick={() => setReading(reading ? null : dailyTarotCard())}
              >
                {reading ? "카드 메시지 닫기" : "오늘의 카드 뽑기"}
              </Button>
              <Button variant="outlineGold" asChild>
                <Link to="/counselors">
                  선생님 찾기 <ArrowRight aria-hidden="true" />
                </Link>
              </Button>
            </div>
            <div id={resultId} role="status" aria-atomic="true">
              {reading && (
                <div className="space-y-2 rounded-xl border border-gold/25 bg-background/60 p-4">
                  <time dateTime={reading.date} className="text-xs text-muted-foreground">
                    {reading.date} · 한국시간 기준
                  </time>
                  <h3 className="font-display text-xl font-semibold text-gold">
                    {reading.card.title} <span className="text-sm">{reading.card.name}</span>
                  </h3>
                  <p className="text-sm font-medium">{reading.card.meaning}</p>
                  <p className="text-sm leading-relaxed text-muted-foreground break-keep">
                    {reading.card.reflection}
                  </p>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
