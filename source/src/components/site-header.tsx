import { Link, useNavigate } from "@tanstack/react-router";
import {
  Moon,
  LogOut,
  Home,
  Radio,
  CalendarDays,
  MessagesSquare,
  UserRound,
  CalendarCheck,
  LayoutDashboard,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/lib/auth";
import { toast } from "@/lib/toast-dedupe";
import { NotificationsBell } from "@/components/notifications-bell";

import { DesktopSiteLinks, SiteMenu } from "./site-menu";

const mobileItems = [
  { to: "/", label: "홈", icon: Home },
  { to: "/instant", label: "실시간", icon: Radio },
  { to: "/consult", label: "예약 상담", icon: CalendarDays },
  { to: "/messages", label: "문의 채팅", icon: MessagesSquare },
  { to: "/mypage", label: "내 예약", icon: CalendarCheck },
] as const;

const teacherItems = [
  { to: "/counselor-dashboard", label: "상담실", icon: LayoutDashboard },
  { to: "/counselor-bookings", label: "담당 예약", icon: CalendarCheck },
  { to: "/tarotist-availability", label: "일정 관리", icon: CalendarDays },
  { to: "/messages", label: "고객 문의", icon: MessagesSquare },
  { to: "/mypage", label: "마이", icon: UserRound },
] as const;

// Navigation context is local to a staff page. Authorization is checked by each destination.
export function SiteHeader({ teacherPage = false }: { teacherPage?: boolean } = {}) {
  const { user, signOut, loading } = useAuth();
  const workspace = teacherPage && !!user;
  const [signingOut, setSigningOut] = useState(false);
  const navigate = useNavigate();
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  useEffect(() => {
    let restingHeight = window.visualViewport?.height ?? window.innerHeight;
    const update = () => {
      const height = window.visualViewport?.height ?? window.innerHeight;
      const editing = document.activeElement?.matches("input, textarea, [contenteditable=true]");
      if (!editing) restingHeight = Math.max(restingHeight, height);
      setKeyboardOpen(Boolean(editing && restingHeight - height > 120));
    };
    window.visualViewport?.addEventListener("resize", update);
    window.addEventListener("resize", update);
    document.addEventListener("focusin", update);
    document.addEventListener("focusout", update);
    return () => {
      window.visualViewport?.removeEventListener("resize", update);
      window.removeEventListener("resize", update);
      document.removeEventListener("focusin", update);
      document.removeEventListener("focusout", update);
    };
  }, []);

  const handleSignOut = async () => {
    if (signingOut) return false;
    setSigningOut(true);
    try {
      await signOut();
    } catch {
      toast.error("로그아웃을 확인하지 못했어요. 연결을 확인하고 다시 시도해 주세요.");
      return false;
    } finally {
      setSigningOut(false);
    }
    toast.success("로그아웃되었습니다");
    void navigate({ to: "/" });
    return true;
  };

  return (
    <>
      <a
        href="#site-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[60] focus:rounded-md focus:bg-primary focus:px-4 focus:py-2 focus:font-medium focus:text-primary-foreground"
        onClick={(event) => {
          const main = document.querySelector("main");
          if (!main) return;
          event.preventDefault();
          if (!main.hasAttribute("tabindex")) main.tabIndex = -1;
          main.focus({ preventScroll: true });
          main.scrollIntoView({ block: "start" });
        }}
      >
        본문 바로가기
      </a>
      <header
        data-testid="site-header"
        className="sticky top-0 z-50 border-b border-gold/15 bg-background/95 pt-[env(safe-area-inset-top,0px)] backdrop-blur-xl"
      >
        <div className="container mx-auto flex min-h-16 flex-wrap items-center justify-between gap-x-3 gap-y-1 px-4 py-2">
          <Link to="/" className="group flex shrink-0 items-center gap-2 whitespace-nowrap">
            <div className="relative">
              <Moon className="h-6 w-6 text-gold transition-transform group-hover:rotate-12" />
              <div className="absolute inset-0 blur-md bg-gold/40 -z-10" />
            </div>
            <span className="font-display text-xl font-semibold tracking-wide text-shimmer">
              다온신타로
            </span>
          </Link>

          <DesktopSiteLinks workspace={workspace} />

          {!loading && user && (
            <div className="hidden items-center gap-2 xl:flex">
              <span
                className="hidden max-w-40 truncate text-xs text-muted-foreground 2xl:inline"
                title={user.email}
              >
                {user.email}
              </span>
              <Button variant="ghost" size="sm" onClick={handleSignOut} disabled={signingOut}>
                <LogOut className="h-4 w-4" />
                로그아웃
              </Button>
            </div>
          )}

          <div className="ml-auto flex shrink-0 items-center gap-1">
            {!loading && !user && (
              <Button variant="gold" size="sm" className="min-h-11 px-2 md:px-3" asChild>
                <Link to="/login" aria-label="회원가입 · 로그인">
                  <span>
                    <span className="hidden md:inline">회원가입 · </span>로그인
                  </span>
                </Link>
              </Button>
            )}
            <NotificationsBell />
            <SiteMenu signedIn={Boolean(user)} signingOut={signingOut} onSignOut={handleSignOut} />
          </div>
        </div>
      </header>
      <nav
        aria-label="하단 빠른 이동"
        className={`${keyboardOpen ? "hidden" : "grid"} fixed bottom-0 inset-x-0 z-40 grid-cols-5 border-t border-gold/20 bg-background md:hidden`}
        style={{
          paddingBottom: "env(safe-area-inset-bottom, 0px)",
          paddingLeft: "env(safe-area-inset-left, 0px)",
          paddingRight: "env(safe-area-inset-right, 0px)",
        }}
      >
        {(workspace ? teacherItems : mobileItems).map(({ to, label, icon: Icon }) => (
          <Link
            key={to}
            to={to}
            activeOptions={{ exact: to === "/", includeSearch: false }}
            activeProps={{
              className: "text-gold bg-gold/10 font-semibold border-t-2 border-gold",
              "aria-current": "page",
            }}
            className="min-h-16 min-w-0 flex flex-col items-center justify-center gap-1 text-xs text-muted-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-gold"
          >
            <Icon className="h-5 w-5" aria-hidden="true" />
            <span>{label}</span>
          </Link>
        ))}
      </nav>
      <span id="site-content" aria-hidden="true" />
    </>
  );
}
