import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { Menu } from "lucide-react";
import { Button } from "./ui/button";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "./ui/sheet";

const mainLinks = {
  counselors: { to: "/counselors", label: "상담사 찾기" },
  instant: { to: "/instant", label: "실시간 상담" },
  consult: { to: "/consult", label: "예약 상담" },
  messages: { to: "/messages", label: "문의 채팅" },
  community: { to: "/community", label: "커뮤니티" },
  questions: { to: "/questions", label: "고민 Q&A" },
  mypage: { to: "/mypage", label: "내 예약 · 마이" },
  support: { to: "/support", label: "고객센터" },
} as const;

const workspaceLinks = [
  { to: "/counselor-dashboard", label: "선생님 상담실" },
  { to: "/counselor-bookings", label: "담당 예약" },
  { to: "/tarotist-availability", label: "일정 관리" },
  { to: "/messages", label: "고객 문의" },
  { to: "/counselor-profile", label: "소개 관리" },
  mainLinks.mypage,
  mainLinks.support,
] as const;

export function DesktopSiteLinks({ workspace = false }: { workspace?: boolean }) {
  const items = workspace ? workspaceLinks : Object.values(mainLinks);
  const compact = workspace
    ? workspaceLinks.slice(0, 4)
    : [mainLinks.instant, mainLinks.consult, mainLinks.messages, mainLinks.mypage];
  return (
    <>
      <nav aria-label="빠른 메뉴" className="hidden md:flex xl:hidden items-center">
        {compact.map((item) => (
          <Link
            key={item.to}
            to={item.to}
            activeOptions={{ includeSearch: false }}
            className="inline-flex min-h-11 items-center px-2 text-sm whitespace-nowrap text-muted-foreground hover:text-gold"
            activeProps={{ className: "text-gold" }}
          >
            {item.label}
          </Link>
        ))}
      </nav>
      <nav aria-label="주 메뉴" className="hidden xl:flex items-center gap-1">
        {items.map((item) => (
          <Link
            key={item.to}
            to={item.to}
            activeOptions={{ includeSearch: false }}
            className="inline-flex min-h-11 items-center px-2 text-sm text-muted-foreground hover:text-gold whitespace-nowrap"
            activeProps={{ className: "text-gold" }}
          >
            {item.label}
          </Link>
        ))}
      </nav>
    </>
  );
}

const sections = [
  {
    title: "상담과 예약",
    links: [
      mainLinks.counselors,
      mainLinks.instant,
      mainLinks.consult,
      mainLinks.messages,
      { to: "/audio-notes", label: "음성 노트" },
      { to: "/reviews", label: "후기" },
      { to: "/news", label: "소식" },
    ],
  },
  {
    title: "둘러보기",
    links: [
      { to: "/search", label: "통합검색" },
      mainLinks.community,
      mainLinks.questions,
      { to: "/play", label: "다온 놀이터" },
      { to: "/videos", label: "영상" },
    ],
  },
  {
    title: "내 메뉴와 혜택",
    links: [
      mainLinks.mypage,
      { to: "/benefits", label: "출석·혜택" },
      { to: "/benefits", search: { view: "coupons" }, label: "쿠폰함" },
      { to: "/trial-deals", label: "특가" },
      { to: "/events", label: "이벤트" },
    ],
  },
  {
    title: "이용 안내",
    links: [
      mainLinks.support,
      { to: "/pricing", label: "상담 요금 안내" },
      { to: "/counselor-apply", label: "상담사 입점 신청" },
      { to: "/staff-login", label: "상담사·운영자 로그인" },
      { to: "/counselor-dashboard", label: "선생님 상담실" },
    ],
  },
] as const;

export function SiteMenu({
  signedIn,
  signingOut,
  onSignOut,
}: {
  signedIn: boolean;
  signingOut: boolean;
  onSignOut: () => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <button
          className="grid size-11 place-items-center rounded-lg text-foreground hover:bg-accent"
          aria-label="전체 메뉴"
        >
          <Menu aria-hidden="true" />
        </button>
      </SheetTrigger>
      <SheetContent
        side="right"
        closeLabel="전체 메뉴 닫기"
        aria-describedby={undefined}
        className="z-[60] h-dvh w-full max-w-sm overflow-y-auto overscroll-contain px-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-[max(1.25rem,env(safe-area-inset-top))]"
      >
        <SheetTitle className="mb-4 text-left font-display text-2xl">전체 메뉴</SheetTitle>
        <nav aria-label="펼친 메뉴" className="space-y-5">
          {sections.map((group) => (
            <section key={group.title}>
              <h3 className="mb-1 border-b border-border pb-2 text-sm font-semibold text-gold">
                {group.title}
              </h3>
              <div className="grid grid-cols-2 gap-x-2">
                {group.links.map((item) => (
                  <Link
                    key={item.label}
                    to={item.to}
                    search={"search" in item ? item.search : undefined}
                    onClick={() => setOpen(false)}
                    className="flex min-h-11 items-center rounded-md px-2 text-sm hover:bg-accent"
                    activeProps={{ className: "text-gold" }}
                  >
                    {item.label}
                  </Link>
                ))}
              </div>
            </section>
          ))}
          {signedIn ? (
            <Button
              variant="outline"
              disabled={signingOut}
              onClick={async () => {
                if (await onSignOut()) setOpen(false);
              }}
            >
              로그아웃
            </Button>
          ) : (
            <Button variant="gold" asChild>
              <Link to="/login" onClick={() => setOpen(false)}>
                로그인
              </Link>
            </Button>
          )}
        </nav>
      </SheetContent>
    </Sheet>
  );
}
