import { createFileRoute, Link } from "@tanstack/react-router";
import { Radio, Sparkles, Calendar, Heart, Briefcase, ArrowRight, Moon, Sun } from "lucide-react";
import { SiteHeader } from "@/components/site-header";
import { SiteFooter } from "@/components/site-footer";
import { Button } from "@/components/ui/button";
import { TarotistDiscovery } from "@/components/tarotist-discovery";
import { HomeRelationshipEntry } from "@/components/home-relationship-entry";
import { HOME_RANKINGS_ANCHOR } from "@/lib/community-types";
import { restoreHomeRankingFocus } from "@/lib/home-ranking-focus";
import { CounselorLibrary } from "@/components/counselor-library";
import { ReviewHighlights } from "@/components/review-highlights";
import { TodayTarotCard } from "@/components/today-tarot-card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import heroImage from "@/assets/hero-tarot.webp";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "다온신타로 — 신비로운 타로 상담" },
      {
        name: "description",
        content: "AI 타로와 전문 타로 선생님의 실시간·예약 상담을 만나보세요.",
      },
      { property: "og:title", content: "다온신타로 — 신비로운 타로 상담" },
      {
        property: "og:description",
        content: "AI 타로와 전문 타로 선생님의 1:1 실시간·예약 상담 서비스",
      },
      { property: "og:type", content: "website" },
      { property: "og:url", content: "https://daon-tarot-guide.lovable.app/" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
    links: [{ rel: "canonical", href: "https://daon-tarot-guide.lovable.app/" }],
  }),
  component: () => <HomePage />,
});

const services = [
  {
    icon: Heart,
    title: "연애운",
    desc: "관계의 흐름과 인연의 방향을 읽습니다",
  },
  {
    icon: Briefcase,
    title: "직업운",
    desc: "커리어와 금전의 길을 안내합니다",
  },
  {
    icon: Sun,
    title: "AI 카드 해석",
    desc: "질문을 적고 세 장의 카드 메시지를 살펴보세요",
  },
  {
    icon: Moon,
    title: "심층 상담",
    desc: "전문 타로 선생님과 깊이있는 1:1 대화",
  },
];

const bookingSteps = [
  {
    name: "선생님 찾기",
    title: "궁금한 점은 선생님 소개에서 미리 문의할 수 있어요.",
    specialty: "1:1 문의",
  },
  {
    name: "상담 신청하기",
    title:
      "지금 만나려면 실시간 상담을 신청하세요. 원하는 날이 있다면 예약 상담에서 시간을 고르세요.",
    specialty: "실시간 · 예약",
  },
  {
    name: "상담방 입장하기",
    title:
      "입금 후 보고를 마치면 마이페이지에 상담방이 열려요. 예약 상담은 정해진 시간에 입장해 주세요.",
    specialty: "내 예약",
  },
];

export function HomePage() {
  return (
    <div className="min-h-screen flex flex-col">
      <a
        href="#home-main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[60] focus:rounded-md focus:bg-primary focus:px-4 focus:py-2 focus:font-medium focus:text-primary-foreground focus:outline-2 focus:outline-offset-2 focus:outline-gold"
      >
        본문 바로가기
      </a>
      <SiteHeader />

      <main id="home-main" tabIndex={-1} className="scroll-mt-20">
        {/* Hero */}
        <section className="relative starfield overflow-hidden">
          <div className="absolute inset-0 bg-cosmic" />
          <div className="absolute inset-0 bg-gradient-to-b from-transparent via-background/40 to-background" />

          <div className="container mx-auto px-4 py-8 md:py-14 relative">
            <div className="grid md:grid-cols-2 gap-6 md:gap-12 items-center">
              <div className="text-center md:text-left">
                <h1 className="font-display text-5xl md:text-6xl lg:text-7xl font-semibold leading-tight mb-6">
                  운명의 카드,
                  <br />
                  <span className="text-shimmer">다온신타로</span>
                </h1>

                <form
                  action="/counselors"
                  method="get"
                  role="search"
                  aria-label="상담사 검색"
                  className="mb-6 space-y-2 text-left"
                >
                  <Label htmlFor="home-counselor-search">상담사 이름·지역·고민 검색</Label>
                  <div className="flex gap-2">
                    <Input
                      id="home-counselor-search"
                      name="query"
                      type="search"
                      enterKeyHint="search"
                      maxLength={80}
                      placeholder="궁금한 고민이나 지역을 입력하세요"
                    />
                    <Button type="submit" variant="gold">
                      검색
                    </Button>
                  </div>
                </form>

                <div className="mx-auto grid max-w-md grid-cols-2 gap-3 md:mx-0">
                  <Button
                    variant="hero"
                    className="min-w-0 gap-1.5 px-2 text-sm sm:text-base"
                    size="xl"
                    asChild
                  >
                    <Link to="/instant">
                      <Radio />
                      실시간 상담
                    </Link>
                  </Button>
                  <Button
                    variant="outlineGold"
                    className="min-w-0 gap-1.5 px-2 text-sm sm:text-base"
                    size="xl"
                    asChild
                  >
                    <Link to="/consult">
                      <Calendar />
                      예약 상담
                    </Link>
                  </Button>
                </div>
                <Link
                  to="/tarot"
                  className="mr-5 mt-4 inline-flex min-h-11 items-center gap-2 text-sm text-gold"
                >
                  <Sparkles className="size-4" /> AI 타로 시작하기
                </Link>
                <Link
                  to="/play"
                  className="mt-4 inline-flex min-h-11 items-center gap-2 text-sm text-muted-foreground"
                >
                  다온 놀이터 <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </Link>
                <HomeRelationshipEntry />
              </div>

              <div className="relative animate-float-mystic">
                <div className="absolute inset-0 bg-gold/30 blur-3xl" />
                <img
                  src={heroImage}
                  fetchPriority="high"
                  alt="신비로운 타로 카드"
                  width={1080}
                  height={1920}
                  className="relative rounded-2xl shadow-mystic border border-gold/20 w-full h-44 object-cover object-center md:h-[28rem] max-w-md mx-auto"
                />
              </div>
            </div>
          </div>
        </section>

        <section aria-label="서비스 바로가기" className="container mx-auto px-4 py-8 space-y-5">
          <div className="flex flex-wrap justify-center gap-3">
            <Button variant="outlineGold" asChild>
              <Link to="/trial-deals">특가</Link>
            </Button>
            <Button variant="outlineGold" asChild>
              <Link to="/benefits" search={{ view: "passes" }}>
                상담권
              </Link>
            </Button>
            <Button variant="outlineGold" asChild>
              <Link to="/events">이벤트</Link>
            </Button>
            <Button variant="outlineGold" asChild>
              <Link to="/fortune" search={{ from: "home" }}>
                운세 기록
              </Link>
            </Button>
            <Button variant="outlineGold" asChild>
              <Link to="/counselors">전체 상담사</Link>
            </Button>
            <Button variant="outlineGold" asChild>
              <Link
                to="/"
                hash={HOME_RANKINGS_ANCHOR}
                onClick={(event) => {
                  if (
                    !event.defaultPrevented &&
                    event.button === 0 &&
                    !event.altKey &&
                    !event.ctrlKey &&
                    !event.metaKey &&
                    !event.shiftKey &&
                    event.currentTarget.href === window.location.href &&
                    restoreHomeRankingFocus(HOME_RANKINGS_ANCHOR)
                  )
                    event.preventDefault();
                }}
              >
                인기 선생님
              </Link>
            </Button>
            <Button variant="outlineGold" asChild>
              <Link to="/counselors" hash="discovery">
                고민별 추천
              </Link>
            </Button>
            <Button variant="outlineGold" asChild>
              <Link to="/counselors" search={{ discoveryMode: "nearby" }} hash="discovery">
                가까운 상담
              </Link>
            </Button>
            <Button variant="outlineGold" asChild>
              <Link to="/counselors" search={{ online: true }}>
                접속 중인 상담사
              </Link>
            </Button>
            <Button variant="outlineGold" asChild>
              <Link to="/counselors" search={{ today: true }}>
                오늘 예약 가능
              </Link>
            </Button>
            <Button variant="outlineGold" asChild>
              <Link to="/support">고객센터</Link>
            </Button>
            <Button variant="outlineGold" asChild>
              <Link to="/community">커뮤니티</Link>
            </Button>
            <Button variant="outlineGold" asChild>
              <Link to="/questions">고민 Q&A</Link>
            </Button>
            <Button variant="outlineGold" asChild>
              <Link to="/question-requests">질문 의뢰</Link>
            </Button>
            <Button variant="outlineGold" asChild>
              <Link to="/reviews">후기</Link>
            </Button>
          </div>
        </section>

        <TarotistDiscovery />

        <section aria-label="후기 모아보기" className="container mx-auto px-4 py-8">
          <ReviewHighlights />
        </section>

        <section className="container mx-auto px-4 py-8">
          <CounselorLibrary mode="recent" title="최근 본 상담사" />
        </section>

        {/* Services */}
        <section className="container mx-auto px-4 py-20">
          <div className="text-center mb-14">
            <p className="text-xs tracking-[0.3em] text-gold mb-3">SERVICES</p>
            <h2 className="font-display text-4xl md:text-5xl font-semibold">
              어떤 길을 묻고 싶으신가요?
            </h2>
          </div>

          <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-5">
            {services.map((s) => (
              <div
                key={s.title}
                className="group relative p-6 rounded-2xl border border-gold/15 bg-card/40 backdrop-blur-sm hover:border-gold/40 transition-all duration-500 hover:-translate-y-1 hover:shadow-mystic"
              >
                <div className="w-12 h-12 rounded-xl bg-gold/10 border border-gold/20 flex items-center justify-center mb-4 group-hover:bg-gold/20 transition-colors">
                  <s.icon className="h-6 w-6 text-gold" />
                </div>
                <h3 className="font-display text-xl font-semibold mb-2">{s.title}</h3>
                <p className="text-sm text-muted-foreground leading-relaxed">{s.desc}</p>
              </div>
            ))}
          </div>
        </section>

        {/* Tarotists */}
        <section className="container mx-auto px-4 py-20">
          <div className="flex items-end justify-between mb-10 flex-wrap gap-4">
            <div>
              <p className="text-xs tracking-[0.3em] text-gold mb-3">HOW IT WORKS</p>
              <h2 className="font-display text-4xl md:text-5xl font-semibold">
                선생님과 상담하는 방법
              </h2>
            </div>
            <Button variant="link" asChild>
              <Link to="/counselors">
                모든 타로 선생님 보기 <ArrowRight className="h-4 w-4" />
              </Link>
            </Button>
          </div>

          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-5">
            {bookingSteps.map((t, i) => (
              <div
                key={t.name}
                className="group relative overflow-hidden rounded-2xl border border-gold/15 bg-card/40 backdrop-blur-sm hover:border-gold/40 transition-all"
              >
                <div className="h-40 bg-mystic relative overflow-hidden">
                  <div className="absolute inset-0 starfield opacity-70" />
                  <div className="absolute inset-0 flex items-center justify-center">
                    <div className="w-20 h-20 rounded-full bg-gold-gradient flex items-center justify-center font-display text-3xl font-semibold text-gold-foreground shadow-glow">
                      {i + 1}
                    </div>
                  </div>
                </div>
                <div className="p-6">
                  <div className="flex items-center justify-between mb-2">
                    <h3 className="font-display text-xl font-semibold">{t.name}</h3>
                  </div>
                  <p className="text-sm text-muted-foreground mb-4">{t.title}</p>
                  <div className="flex items-center justify-between text-xs">
                    <span className="px-2 py-1 rounded-md bg-mystic/20 text-mystic-foreground border border-mystic/30">
                      {t.specialty}
                    </span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </section>

        <TodayTarotCard />
      </main>
      <SiteFooter />
    </div>
  );
}
