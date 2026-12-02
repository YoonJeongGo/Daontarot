import { Link, useNavigate } from "@tanstack/react-router";
import { Moon, LogOut, Home, Search, Sparkles, LifeBuoy, UserRound } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/lib/auth";
import { toast } from "@/lib/toast-dedupe";
import { NotificationsBell } from "@/components/notifications-bell";

import { DesktopSiteLinks, SiteMenu } from "./site-menu";

const mobileItems = [
  { to: "/", label: "홈", icon: Home },
  { to: "/counselors", label: "상담사", icon: Search },
  { to: "/tarot", label: "AI 타로", icon: Sparkles },
  { to: "/support", label: "고객센터", icon: LifeBuoy },
  { to: "/mypage", label: "마이", icon: UserRound },
] as const;

export function SiteHeader() {
  const { user, signOut, loading } = useAuth();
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
      <header
        data-testid="site-header"
        className="sticky top-0 z-50 border-b border-gold/15 bg-background/70 pt-[env(safe-area-inset-top,0px)] backdrop-blur-xl"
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

          <DesktopSiteLinks />

          <div className="hidden xl:flex items-center gap-2">
            {loading ? null : user ? (
              <>
                <span
                  className="text-xs text-muted-foreground hidden 2xl:inline max-w-40 truncate"
                  title={user.email}
                >
                  {user.email}
                </span>
                <Button variant="ghost" size="sm" onClick={handleSignOut} disabled={signingOut}>
                  <LogOut className="h-4 w-4" />
                  로그아웃
                </Button>
              </>
            ) : (
              <>
                <Button variant="ghost" size="sm" asChild>
                  <Link to="/login">로그인</Link>
                </Button>
                <Button variant="gold" size="sm" asChild>
                  <Link to="/login">시작하기</Link>
                </Button>
              </>
            )}
          </div>

          <div className="ml-auto flex shrink-0 items-center gap-1">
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
        {mobileItems.map(({ to, label, icon: Icon }) => (
          <Link
            key={to}
            to={to}
            activeOptions={{ exact: to === "/" }}
            activeProps={{ className: "text-gold bg-gold/10", "aria-current": "page" }}
            className="min-h-16 min-w-0 flex flex-col items-center justify-center gap-1 text-[11px] text-muted-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-gold"
          >
            <Icon className="h-5 w-5" aria-hidden="true" />
            <span>{label}</span>
          </Link>
        ))}
      </nav>
    </>
  );
}
