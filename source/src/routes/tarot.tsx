import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { Sparkles, RefreshCw, Loader2, LogIn } from "lucide-react";
import ReactMarkdown from "react-markdown";
import { toast } from "@/lib/toast-dedupe";
import { SiteHeader } from "@/components/site-header";
import { SiteFooter } from "@/components/site-footer";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/lib/auth";
import { supabase } from "@/integrations/supabase/client";
import { generateTarotReading } from "@/lib/tarot-reading.functions";
import cardBack from "@/assets/tarot-card.png";

export const Route = createFileRoute("/tarot")({
  head: () => ({
    meta: [
      { title: "AI 타로 — 다온신타로" },
      {
        name: "description",
        content: "질문을 입력하고 AI가 뽑아주는 타로 카드 3장의 메시지를 받아보세요.",
      },
      { property: "og:title", content: "AI 타로 — 질문 한 줄로 카드 3장 해석" },
      {
        property: "og:description",
        content: "다온신타로의 AI 타로가 과거·현재·미래 카드 3장을 즉시 뽑아 해석해 드립니다.",
      },
      { property: "og:type", content: "website" },
      { property: "og:url", content: "https://daon-tarot-guide.lovable.app/tarot" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
    links: [{ rel: "canonical", href: "https://daon-tarot-guide.lovable.app/tarot" }],
    scripts: [
      {
        type: "application/ld+json",
        children: JSON.stringify({
          "@context": "https://schema.org",
          "@type": "Service",
          name: "AI 타로",
          serviceType: "타로 카드 해석",
          description:
            "질문을 입력하면 과거·현재·미래 카드 3장을 뽑아 즉시 해석해 주는 AI 타로 서비스",
          provider: { "@type": "Organization", name: "다온신타로" },
          areaServed: "KR",
          url: "https://daon-tarot-guide.lovable.app/tarot",
        }),
      },
    ],
  }),
  component: TarotPage,
});

const positions = ["과거", "현재", "미래"] as const;

const tarotDeck = [
  { name: "The Fool", meaning: "새로운 시작과 순수한 도약" },
  { name: "The Magician", meaning: "의지와 창조적 실행력" },
  { name: "The High Priestess", meaning: "직관과 숨겨진 진실" },
  { name: "The Empress", meaning: "풍요와 사랑의 결실" },
  { name: "The Emperor", meaning: "안정과 책임의 구조" },
  { name: "The Lovers", meaning: "선택과 깊은 인연" },
  { name: "The Chariot", meaning: "결단력과 추진력" },
  { name: "Strength", meaning: "내면의 용기와 부드러운 힘" },
  { name: "The Hermit", meaning: "성찰과 고요한 지혜" },
  { name: "Wheel of Fortune", meaning: "운명의 전환점" },
  { name: "The Star", meaning: "희망과 새로운 영감" },
  { name: "The Moon", meaning: "직감을 따르되 환상에 주의" },
  { name: "The Sun", meaning: "밝은 결실과 기쁨" },
  { name: "Judgement", meaning: "각성과 재평가" },
  { name: "The World", meaning: "완성과 통합" },
];

type DrawnCard = { position: string; name: string; meaning: string };

function drawThree(): DrawnCard[] {
  const shuffled = [...tarotDeck].sort(() => Math.random() - 0.5);
  return positions.map((pos, i) => ({
    position: pos,
    name: shuffled[i].name,
    meaning: shuffled[i].meaning,
  }));
}

function TarotPage() {
  const { user, loading: authLoading, error: authError, retryConnection } = useAuth();
  const [question, setQuestion] = useState("");
  const [stage, setStage] = useState<"input" | "shuffle" | "reveal">("input");
  const [revealed, setRevealed] = useState<boolean[]>([false, false, false]);
  const [cards, setCards] = useState<DrawnCard[]>([]);
  const [interpretation, setInterpretation] = useState<string>("");
  const [aiLoading, setAiLoading] = useState(false);
  const [readingError, setReadingError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const request = useRef<{ requestId: string; question: string; cards: DrawnCard[] } | null>(null);
  const revealTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const currentUser = useRef(user?.id);
  currentUser.current = user?.id;
  useEffect(
    () => () => {
      if (revealTimer.current) clearTimeout(revealTimer.current);
      request.current = null;
    },
    [],
  );
  useEffect(() => {
    if (revealTimer.current) clearTimeout(revealTimer.current);
    request.current = null;
    inFlight.current = false;
    setAiLoading(false);
    setQuestion("");
    setCards([]);
    setInterpretation("");
    setReadingError(null);
    setRevealed([false, false, false]);
    setStage("input");
  }, [user?.id]);

  const startReading = async (retry = false) => {
    if (inFlight.current || question.trim().length < 2 || authError) return;
    if (!user) {
      toast.error("로그인 후 이용할 수 있어요.");
      return;
    }

    inFlight.current = true;
    const userId = user.id;
    const drawn = retry && request.current ? request.current.cards : drawThree();
    if (!retry || !request.current)
      request.current = { requestId: crypto.randomUUID(), question: question.trim(), cards: drawn };
    const attempt = request.current;
    const isCurrent = () => currentUser.current === userId && request.current === attempt;
    setCards(drawn);
    if (!retry) setRevealed([false, false, false]);
    setInterpretation("");
    setReadingError(null);
    setStage(retry ? "reveal" : "shuffle");

    if (!retry) revealTimer.current = setTimeout(() => setStage("reveal"), 1600);

    setAiLoading(true);
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      if (!isCurrent()) return;
      const token = sessionData.session?.access_token;
      if (!token) {
        throw new Error("세션이 만료되었습니다. 다시 로그인해주세요.");
      }
      if (sessionData.session?.user.id !== userId) {
        throw new Error("로그인 계정이 변경되었습니다. 새 계정에서 다시 시작해주세요.");
      }

      const result = await generateTarotReading({
        data: attempt,
        headers: { Authorization: `Bearer ${token}` },
      });
      if (isCurrent()) setInterpretation(result.interpretation);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "해석 생성에 실패했습니다.";
      if (isCurrent()) {
        setReadingError(msg);
        toast.error(msg);
      }
    } finally {
      if (isCurrent()) {
        setAiLoading(false);
        inFlight.current = false;
      }
    }
  };

  const flipCard = (i: number) => {
    setRevealed((prev) => prev.map((v, idx) => (idx === i ? true : v)));
  };

  const reset = () => {
    if (inFlight.current) return;
    setStage("input");
    setQuestion("");
    setRevealed([false, false, false]);
    setCards([]);
    setInterpretation("");
    setReadingError(null);
    request.current = null;
  };

  return (
    <div className="min-h-screen flex flex-col">
      <SiteHeader />

      <main className="flex-1 container mx-auto px-4 py-12">
        <div className="max-w-3xl mx-auto text-center mb-10">
          <p className="text-xs tracking-[0.3em] text-gold mb-3">AI TAROT</p>
          <h1 className="font-display text-4xl md:text-5xl font-semibold mb-4">
            카드에게 묻고 싶은 것
          </h1>
          <p className="text-muted-foreground">
            마음 속 질문을 명확히 떠올리고, 카드 3장을 받아보세요.
          </p>
        </div>

        {stage === "input" && (
          <div className="max-w-2xl mx-auto">
            <div className="p-8 rounded-3xl border border-gold/20 bg-card/40 backdrop-blur-sm shadow-mystic">
              {!authLoading && !authError && !user && (
                <div className="mb-5 p-4 rounded-xl border border-gold/30 bg-gold/5 flex items-center justify-between gap-3">
                  <p className="text-sm text-muted-foreground">
                    AI 타로 해석은 로그인 후 이용할 수 있어요.
                  </p>
                  <Button asChild size="sm" variant="gold">
                    <Link to="/login" search={{ redirectTo: "/tarot" }}>
                      <LogIn className="h-4 w-4" />
                      로그인
                    </Link>
                  </Button>
                </div>
              )}
              <label htmlFor="tarot-question" className="block text-sm font-medium text-gold mb-3">
                당신의 질문
              </label>
              <Textarea
                id="tarot-question"
                disabled={authLoading || !user || Boolean(authError)}
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                placeholder="예) 지금 만나는 사람과의 인연은 어떻게 흘러갈까요?"
                rows={5}
                maxLength={1000}
                className="bg-input/50 border-gold/20 focus-visible:ring-gold/40 resize-none text-base"
              />
              <Button
                onClick={() => void startReading()}
                variant="hero"
                size="xl"
                className="w-full mt-6"
                disabled={
                  question.trim().length < 2 ||
                  authLoading ||
                  !user ||
                  aiLoading ||
                  Boolean(authError)
                }
              >
                <Sparkles className="h-5 w-5" />
                카드 뽑기
              </Button>
              {authError && (
                <div role="alert" className="mt-3 space-y-2 text-sm">
                  <p>{authError}</p>
                  <Button variant="outlineGold" onClick={retryConnection}>
                    연결 다시 시도
                  </Button>
                </div>
              )}
            </div>
          </div>
        )}

        {stage === "shuffle" && (
          <div className="flex flex-col items-center justify-center py-20">
            <div className="relative">
              {[0, 1, 2].map((i) => (
                <img
                  key={i}
                  src={cardBack}
                  alt="셔플"
                  className="absolute top-0 left-0 w-32 h-48 rounded-lg border border-gold/30 shadow-glow"
                  style={{
                    animation: `float-mystic ${1.5 + i * 0.2}s ease-in-out infinite`,
                    transform: `translateX(${(i - 1) * 20}px) rotate(${(i - 1) * 8}deg)`,
                  }}
                />
              ))}
              <div className="w-32 h-48" />
            </div>
            <p className="mt-12 font-display text-xl text-gold animate-pulse">
              카드를 섞고 있습니다...
            </p>
          </div>
        )}

        {stage === "reveal" && (
          <div className="max-w-4xl mx-auto">
            <div className="text-center mb-8">
              <p className="break-words text-sm text-muted-foreground italic">"{question}"</p>
            </div>

            <div className="grid grid-cols-3 gap-3 md:gap-6 mb-8">
              {positions.map((pos, i) => (
                <div key={pos} className="flex flex-col items-center">
                  <p className="text-xs tracking-[0.2em] text-gold mb-3">{pos.toUpperCase()}</p>
                  <button
                    onClick={() => flipCard(i)}
                    aria-label={
                      revealed[i] ? `${pos} 카드 · ${cards[i]?.name}` : `${pos} 카드 뒤집기`
                    }
                    aria-pressed={revealed[i]}
                    className="relative w-full aspect-[2/3] perspective"
                    style={{ perspective: "1000px" }}
                  >
                    <div
                      aria-hidden="true"
                      className="relative w-full h-full transition-transform duration-700 motion-reduce:transition-none"
                      style={{
                        transformStyle: "preserve-3d",
                        transform: revealed[i] ? "rotateY(180deg)" : "none",
                      }}
                    >
                      <div
                        className="absolute inset-0 rounded-xl overflow-hidden border border-gold/40 shadow-glow"
                        style={{ backfaceVisibility: "hidden" }}
                      >
                        <img
                          src={cardBack}
                          alt="카드 뒷면"
                          className="w-full h-full object-cover"
                        />
                      </div>
                      <div
                        className="absolute inset-0 rounded-xl overflow-hidden border border-gold/60 bg-mystic flex flex-col items-center justify-center p-3 text-center shadow-glow"
                        style={{
                          backfaceVisibility: "hidden",
                          transform: "rotateY(180deg)",
                        }}
                      >
                        <Sparkles className="h-8 w-8 text-gold mb-2" />
                        <h3 className="font-display text-sm md:text-lg font-semibold text-gold">
                          {cards[i]?.name}
                        </h3>
                      </div>
                    </div>
                  </button>
                  {revealed[i] && (
                    <p className="mt-4 text-xs md:text-sm text-muted-foreground text-center leading-relaxed">
                      {cards[i]?.meaning}
                    </p>
                  )}
                </div>
              ))}
            </div>

            {revealed.every(Boolean) && (
              <div className="p-6 md:p-8 rounded-2xl border border-gold/30 bg-card/40 backdrop-blur-sm">
                <h3 className="font-display text-xl font-semibold text-gold mb-4 flex items-center gap-2">
                  <Sparkles className="h-5 w-5" />
                  AI 해석
                </h3>
                {aiLoading ? (
                  <div className="flex items-center gap-3 text-muted-foreground py-4">
                    <Loader2 className="h-5 w-5 animate-spin text-gold" />
                    AI가 카드의 메시지를 읽고 있어요...
                  </div>
                ) : interpretation ? (
                  <div className="prose prose-sm md:prose-base max-w-none text-foreground/90 prose-headings:text-gold prose-headings:font-display prose-headings:font-semibold prose-strong:text-gold">
                    <ReactMarkdown>{interpretation}</ReactMarkdown>
                  </div>
                ) : (
                  <p className="text-sm text-muted-foreground">
                    해석을 불러오지 못했어요. 다시 시도해주세요.
                  </p>
                )}
              </div>
            )}

            {readingError && (
              <div
                role="alert"
                className="mt-6 rounded-xl border border-destructive/40 p-4 text-sm"
              >
                <p>{readingError}</p>
                <Button
                  variant="outlineGold"
                  disabled={aiLoading}
                  onClick={() => void startReading(true)}
                  className="mt-3"
                >
                  같은 요청 결과 확인
                </Button>
                <p className="mt-2 text-muted-foreground">
                  결과 확인은 같은 요청 번호를 사용합니다. 새로 뽑기는 별도의 AI 요청을 시작합니다.
                </p>
              </div>
            )}

            <div className="flex justify-center gap-3 mt-8">
              <Button variant="outlineGold" onClick={reset} disabled={aiLoading}>
                <RefreshCw className="h-4 w-4" />
                다시 뽑기
              </Button>
              <Button variant="gold" asChild>
                <Link to="/consult">전문 타로 선생님과 더 깊이</Link>
              </Button>
            </div>
          </div>
        )}
      </main>

      <SiteFooter />
    </div>
  );
}
