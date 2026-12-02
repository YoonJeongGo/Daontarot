import { useEffect, useRef, useState } from "react";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { Loader2, ShieldCheck } from "lucide-react";
import { SiteHeader } from "./site-header";
import { SiteFooter } from "./site-footer";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { useAuth } from "@/lib/auth";
import { supabase } from "@/integrations/supabase/client";
import { staffLoginDestinationFn } from "@/lib/staff-login.functions";
import { resolveLoginRedirect } from "@/lib/login-redirect";
import { toast } from "@/lib/toast-dedupe";
import { AuthConnectionRetry } from "./support-ui";

const STAFF_EMAIL_DOMAIN = "daon-tarot-guide.lovable.app";
const destinationError = "계정 권한을 확인하지 못했어요. 다시 시도해 주세요.";

export function StaffLoginPage() {
  const [id, setId] = useState(""),
    [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false),
    [error, setError] = useState("");
  const [retryDestination, setRetryDestination] = useState(false);
  const { signIn, user, loading, error: authError } = useAuth();
  const unavailable = submitting || loading || !!authError;
  const navigate = useNavigate(),
    router = useRouter(),
    busy = useRef(false),
    live = useRef(false);
  const errorRef = useRef<HTMLParagraphElement>(null);
  const [redirectTo] = useState(() => {
    if (typeof window === "undefined") return null;
    const requested = new URLSearchParams(window.location.search).get("redirectTo");
    return requested ? resolveLoginRedirect(requested) : null;
  });
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);

  async function destination() {
    const before = await supabase.auth.getUser();
    if (before.error || !before.data.user) throw new Error(destinationError);
    const result = await staffLoginDestinationFn({ data: { redirectTo } });
    const after = await supabase.auth.getUser();
    if (
      after.error ||
      after.data.user?.id !== before.data.user.id ||
      result.actorId !== before.data.user.id
    )
      throw new Error(destinationError);
    if (!live.current) return;
    const target = new URL(result.destination, window.location.origin);
    if (target.origin !== window.location.origin) throw new Error(destinationError);
    toast.success("로그인했습니다");
    await navigate({
      to: target.pathname,
      search: router.options.parseSearch(target.search),
      replace: true,
    });
  }
  async function submit(currentAccount = false) {
    if (busy.current || loading || authError) return;
    const trimmed = id.trim();
    if (!currentAccount && (!trimmed || !password)) {
      setError("아이디와 비밀번호를 입력해 주세요.");
      return;
    }
    busy.current = true;
    setSubmitting(true);
    setError("");
    setRetryDestination(false);
    let authenticated = currentAccount;
    try {
      if (!currentAccount) {
        const result = await signIn(
          trimmed.includes("@") ? trimmed : `${trimmed}@${STAFF_EMAIL_DOMAIN}`,
          password,
        );
        if (!live.current) return;
        setPassword("");
        if (result.error) {
          setError("아이디 또는 비밀번호를 확인해 주세요.");
          return;
        }
        authenticated = true;
      }
      await destination();
    } catch {
      if (live.current) {
        setError(authenticated ? destinationError : "로그인하지 못했어요. 다시 시도해 주세요.");
        setRetryDestination(authenticated);
      }
    } finally {
      busy.current = false;
      if (live.current) setSubmitting(false);
    }
  }
  return (
    <div className="flex min-h-screen flex-col">
      <SiteHeader />
      <main className="flex flex-1 items-center justify-center px-4 py-12">
        <div className="w-full max-w-sm space-y-5 rounded-2xl border bg-card p-6 shadow-sm sm:p-8">
          <div className="flex flex-col items-center text-center">
            <ShieldCheck className="mb-3 h-8 w-8 text-primary" aria-hidden="true" />
            <h1 className="text-xl font-semibold">상담사·운영자 로그인</h1>
            <p className="mt-1 text-sm text-muted-foreground">등록된 계정으로 로그인해 주세요.</p>
          </div>
          {authError && <AuthConnectionRetry message={authError} />}
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <div className="space-y-1.5">
              <Label htmlFor="staff-id">아이디</Label>
              <Input
                id="staff-id"
                autoComplete="username"
                value={id}
                disabled={unavailable}
                onChange={(event) => setId(event.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="staff-password">비밀번호</Label>
              <Input
                id="staff-password"
                type="password"
                autoComplete="current-password"
                value={password}
                disabled={unavailable}
                onChange={(event) => setPassword(event.target.value)}
              />
            </div>
            {error && (
              <p ref={errorRef} role="alert" tabIndex={-1} className="text-sm text-destructive">
                {error}
              </p>
            )}
            <Button type="submit" className="w-full" disabled={unavailable}>
              {submitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
              로그인
            </Button>
          </form>
          {(user || retryDestination) && (
            <Button
              variant="outlineGold"
              className="w-full"
              disabled={unavailable}
              onClick={() => void submit(true)}
            >
              {retryDestination ? "다시 확인" : "현재 계정으로 계속"}
            </Button>
          )}
          <nav
            className="flex flex-wrap justify-center gap-4 text-sm underline"
            aria-label="로그인 도움"
          >
            <a href="/login">회원 로그인</a>
            <a href="/help">로그인 도움</a>
            <a href="/support">고객센터</a>
          </nav>
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}
