import { Link } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { Menu, Search, X } from "lucide-react";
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
            activeProps={{
              className: "text-gold font-semibold underline underline-offset-8",
              "aria-current": "page",
            }}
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
            activeProps={{
              className: "text-gold font-semibold underline underline-offset-8",
              "aria-current": "page",
            }}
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
      { to: "/help", label: "자주 묻는 질문" },
      { to: "/notices", label: "서비스 공지" },
    ],
  },
  {
    title: "선생님 · 운영자",
    links: [
      { to: "/counselor-apply", label: "상담사 입점 신청" },
      { to: "/staff-login", label: "상담사·운영자 로그인" },
      { to: "/counselor-dashboard", label: "선생님 상담실" },
    ],
  },
] as const;

function normalizeMenuText(value: string) {
  return value.toLowerCase().replace(/[\s·]/g, "");
}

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
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const menu = useRef<HTMLElement>(null);
  const needle = normalizeMenuText(query);
  const groups = sections
    .map(({ title, links }) => ({
      title,
      links: links.filter(
        (item) =>
          normalizeMenuText(item.label).includes(needle) ||
          normalizeMenuText(title).includes(needle),
      ),
    }))
    .filter(({ links }) => links.length > 0);
  const count = groups.reduce((sum, group) => sum + group.links.length, 0);
  function changeOpen(next: boolean) {
    setOpen(next);
    if (!next) setQuery("");
  }
  return (
    <Sheet open={open} onOpenChange={changeOpen}>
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
        className="z-[60] flex h-dvh w-full max-w-sm flex-col gap-3 overflow-hidden px-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-[max(1.25rem,env(safe-area-inset-top))]"
      >
        <SheetTitle className="pr-11 text-left font-display text-2xl">전체 메뉴</SheetTitle>
        <div className="flex min-h-11 shrink-0 items-center gap-2 rounded-lg border border-gold/40 bg-card pl-3 focus-within:ring-2 focus-within:ring-ring">
          <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <input
            type="search"
            ref={search}
            aria-label="메뉴 검색"
            placeholder="메뉴 검색"
            value={query}
            className="min-w-0 flex-1 bg-transparent py-2 text-base outline-none [&::-webkit-search-cancel-button]:hidden"
            onChange={(event) => {
              setQuery(event.target.value);
              if (menu.current) menu.current.scrollTop = 0;
            }}
          />
          {query && (
            <button
              type="button"
              aria-label="메뉴 검색 초기화"
              className="grid size-11 place-items-center rounded-lg"
              onClick={() => {
                setQuery("");
                search.current?.focus();
              }}
            >
              <X className="size-4" aria-hidden="true" />
            </button>
          )}
        </div>
        <p role="status" className={needle && !count ? "text-sm text-muted-foreground" : "sr-only"}>
          {needle &&
            (count ? `메뉴 ${count}개` : "일치하는 메뉴가 없어요. 다른 단어로 검색해 보세요.")}
        </p>
        <nav
          aria-label="펼친 메뉴"
          ref={menu}
          className="-mx-1 min-h-0 space-y-5 overflow-y-auto overscroll-contain p-1"
        >
          {groups.map((group) => (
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
                    onClick={() => changeOpen(false)}
                    activeOptions={{ exact: true, includeSearch: true }}
                    className="flex min-h-11 items-center rounded-md px-2 text-sm hover:bg-accent"
                    activeProps={{
                      className: "text-gold font-semibold underline underline-offset-8",
                      "aria-current": "page",
                    }}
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
                if (await onSignOut()) changeOpen(false);
              }}
            >
              로그아웃
            </Button>
          ) : (
            <Button variant="gold" asChild>
              <Link to="/login" onClick={() => changeOpen(false)}>
                로그인
              </Link>
            </Button>
          )}
        </nav>
      </SheetContent>
    </Sheet>
  );
}
