import { createFileRoute, useNavigate, Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { KeyRound, Loader2, Sparkles, AlertTriangle, Mail } from "lucide-react";
import { SiteHeader } from "@/components/site-header";
import { SiteFooter } from "@/components/site-footer";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "@/lib/toast-dedupe";
import { usePasswordSession } from "@/lib/use-password-session";
import { RecoveryCompletion, RecoveryRequest } from "@/components/recovery-request";
import { z } from "zod";

function statusFromErrorCode(errorCode: string | null | undefined): "expired" | "used" | "invalid" {
  if (errorCode === "otp_expired") return "expired";
  // These codes do not prove that a link was already consumed.
  if (errorCode === "access_denied" || errorCode === "otp_disabled") return "invalid";
  return "invalid";
}

// 모듈 평가 시점에 hash에 Supabase 에러가 있다면 즉시 query로 변환하여 reload.
// 이렇게 하면 SSR이 search param을 보고 첫 렌더부터 정확한 상태를 표시한다.
function maybeConvertHashToQuery(): boolean {
  if (typeof window === "undefined" || !window.location.hash) return false;
  const hash = new URLSearchParams(window.location.hash.replace(/^#/, ""));
  const error = hash.get("error");
  if (!error) return false;
  const errorCode = hash.get("error_code") ?? "";
  const url = new URL(window.location.href);
  url.hash = "";
  url.searchParams.set("err", statusFromErrorCode(errorCode));
  url.searchParams.delete("desc");
  window.location.replace(url.toString());
  return true;
}

export const Route = createFileRoute("/reset-password")({
  validateSearch: (
    search: Record<string, unknown>,
  ): {
    err?: "expired" | "used" | "invalid";
    desc?: string;
    recovery?: string;
  } => ({
    err:
      search.err === "expired" || search.err === "used" || search.err === "invalid"
        ? (search.err as "expired" | "used" | "invalid")
        : undefined,
    desc: typeof search.desc === "string" ? search.desc : undefined,
    recovery: z.string().uuid().safeParse(search.recovery).success
      ? String(search.recovery)
      : undefined,
  }),
  head: () => ({
    meta: [
      { title: "비밀번호 재설정 — 다온신타로" },
      { name: "description", content: "새 비밀번호를 설정합니다." },
    ],
  }),
  component: ResetPasswordPage,
});

function ResetPasswordPage() {
  const navigate = useNavigate();
  const search = Route.useSearch();
  // 첫 렌더 시 한 번만: hash 기반 에러를 query로 변환하여 리로드.
  // useState lazy initializer는 마운트 시 1회 호출되므로 reload 트리거에 적합.
  const [hashRedirected] = useState(() => maybeConvertHashToQuery());
  const session = usePasswordSession(search.err, hashRedirected);
  const { status } = session;
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const writing = useRef(false),
    active = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  useEffect(() => {
    setPassword("");
    setConfirm("");
  }, [session.ownerId]);

  // hash → query reload 진행 중이면 빈 로더만 노출
  if (hashRedirected) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-gold" />
      </div>
    );
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (
      status !== "ready" ||
      !session.ownerId ||
      !session.isCurrent(session.ownerId) ||
      writing.current
    )
      return;
    if (password.length < 6) {
      toast.error("비밀번호는 6자 이상이어야 합니다");
      return;
    }
    if (password !== confirm) {
      toast.error("비밀번호가 일치하지 않습니다");
      return;
    }
    const owner = session.ownerId;
    writing.current = true;
    setSubmitting(true);
    try {
      const verified = await supabase.auth.getUser();
      if (!active.current) return;
      if (verified.error || verified.data.user?.id !== owner || !session.isCurrent(owner)) {
        session.invalidate("invalid");
        return;
      }
      const { error } = await supabase.auth.updateUser({ password });
      if (!active.current || !session.isCurrent(owner)) return;
      if (error) {
        if (error.status === 401 || error.status === 403) session.invalidate("expired");
        else
          toast.error(
            error.code === "same_password"
              ? "기존 비밀번호와 다른 비밀번호를 입력해 주세요."
              : error.code === "weak_password"
                ? "더 안전한 비밀번호를 입력해 주세요."
                : "비밀번호를 변경하지 못했어요. 잠시 후 다시 시도해 주세요.",
          );
        return;
      }
      setPassword("");
      setConfirm("");
      toast.success("비밀번호가 변경되었습니다");
      navigate({ to: "/mypage" });
    } catch {
      if (active.current) toast.error("비밀번호를 변경하지 못했어요. 잠시 후 다시 시도해 주세요.");
    } finally {
      writing.current = false;
      if (active.current) setSubmitting(false);
    }
  };

  const renderErrorState = (title: string, description: string, helper?: string) => (
    <div className="text-center py-4">
      <div className="inline-flex w-14 h-14 rounded-full bg-destructive/10 items-center justify-center mb-4">
        <AlertTriangle className="h-7 w-7 text-destructive" />
      </div>
      <h2 className="font-display text-lg font-semibold mb-2">{title}</h2>
      <p className="text-sm text-muted-foreground leading-relaxed mb-2">{description}</p>
      {helper && <p className="text-xs text-muted-foreground/80 mb-6">{helper}</p>}
      {!helper && <div className="mb-6" />}
      <div className="flex flex-col gap-2">
        <Button variant="hero" size="lg" className="w-full" asChild>
          <Link to="/login">
            <Mail className="h-4 w-4" />
            회원 로그인
          </Link>
        </Button>
        <Link to="/help" className="text-sm underline">
          로그인 도움
        </Link>
        <Link to="/support" className="text-sm underline">
          고객센터
        </Link>
        <Link to="/reset-password" className="text-sm underline">
          복구 다시 요청
        </Link>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen flex flex-col">
      <SiteHeader />
      <main className="flex-1 flex items-center justify-center px-4 py-16">
        <div className="w-full max-w-md">
          <div className="text-center mb-8">
            <div className="inline-flex w-16 h-16 rounded-full bg-gold-gradient items-center justify-center shadow-glow mb-4">
              <KeyRound className="h-8 w-8 text-gold-foreground" />
            </div>
            <h1 className="font-display text-3xl font-semibold mb-2">비밀번호 재설정</h1>
            <p className="text-sm text-muted-foreground">
              {status === "ready"
                ? "새로 사용하실 비밀번호를 입력해주세요"
                : status === "checking"
                  ? "로그인 상태를 확인하고 있어요."
                  : "이메일 복구와 로그인 도움말을 확인해 주세요."}
            </p>
          </div>

          <div className="rounded-3xl border border-gold/20 bg-card/40 backdrop-blur-sm p-7 shadow-mystic">
            {status === "checking" && (
              <div className="text-center py-8">
                <Loader2 className="h-6 w-6 animate-spin text-gold mx-auto mb-4" />
                <p className="text-sm text-muted-foreground mb-2">
                  재설정 링크를 확인하고 있어요...
                </p>
                <p className="text-xs text-muted-foreground">잠시만 기다려 주세요.</p>
                <Link to="/login" className="inline-block mt-6 text-xs text-gold hover:underline">
                  ← 로그인으로 돌아가기
                </Link>
              </div>
            )}

            {status === "expired" &&
              !search.recovery &&
              renderErrorState(
                "재설정 링크가 만료되었어요",
                "보안을 위해 비밀번호 재설정 링크는 일정 시간이 지나면 만료됩니다.",
                "로그인하거나 고객센터에서 도움을 받아 주세요.",
              )}

            {status === "used" &&
              !search.recovery &&
              renderErrorState(
                "이미 사용된 링크예요",
                "이 재설정 링크는 이미 한 번 사용되었습니다. 보안을 위해 링크는 한 번만 사용할 수 있어요.",
                "로그인하거나 고객센터에서 도움을 받아 주세요.",
              )}

            {status === "invalid" &&
              search.err &&
              !search.recovery &&
              renderErrorState(
                "유효하지 않은 링크예요",
                "비밀번호를 변경할 수 있는 로그인 상태가 아니에요.",
                "회원 로그인 또는 고객센터를 이용해 주세요.",
              )}

            {status === "invalid" && !search.err && !search.recovery && <RecoveryRequest />}
            {search.recovery && status !== "checking" && (
              <RecoveryCompletion
                requestId={search.recovery}
                accountPresent={status === "ready" || status === "unavailable"}
              />
            )}

            {status === "unavailable" && !search.recovery && (
              <div className="space-y-4">
                <p role="alert">로그인 상태를 확인하지 못했어요. 다시 시도해 주세요.</p>
                <Button onClick={session.retry}>다시 확인</Button>
                <p>
                  <Link to="/login" className="underline">
                    회원 로그인
                  </Link>{" "}
                  ·{" "}
                  <Link to="/help" className="underline">
                    로그인 도움
                  </Link>
                </p>
              </div>
            )}
            {status === "ready" && !search.recovery && (
              <form className="space-y-4" onSubmit={handleSubmit}>
                <p className="text-sm">
                  {session.recovery
                    ? "재설정 링크로 확인한 계정의 비밀번호를 변경해요."
                    : "현재 로그인한 내 계정의 비밀번호를 변경해요."}
                </p>
                <div>
                  <label htmlFor="new-password" className="block text-sm text-gold mb-2">
                    새 비밀번호 (6자 이상)
                  </label>
                  <Input
                    type="password"
                    id="new-password"
                    disabled={submitting}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                    className="bg-input/50 border-gold/20"
                    autoComplete="new-password"
                  />
                </div>
                <div>
                  <label htmlFor="confirm-password" className="block text-sm text-gold mb-2">
                    새 비밀번호 확인
                  </label>
                  <Input
                    type="password"
                    id="confirm-password"
                    disabled={submitting}
                    value={confirm}
                    onChange={(e) => setConfirm(e.target.value)}
                    placeholder="••••••••"
                    className="bg-input/50 border-gold/20"
                    autoComplete="new-password"
                  />
                </div>
                <Button
                  variant="hero"
                  size="lg"
                  className="w-full"
                  type="submit"
                  disabled={submitting}
                >
                  {submitting ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Sparkles className="h-4 w-4" />
                  )}
                  비밀번호 변경하기
                </Button>
              </form>
            )}
          </div>
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}
