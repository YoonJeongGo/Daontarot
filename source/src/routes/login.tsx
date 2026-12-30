import { createFileRoute, Link, useNavigate, useRouter } from "@tanstack/react-router";
import { useState, useEffect, useRef } from "react";
import { Moon, Loader2, AlertTriangle, Copy, Home } from "lucide-react";
import { SiteHeader } from "@/components/site-header";
import { SiteFooter } from "@/components/site-footer";
import { EmailLoginForm } from "@/components/email-login-form";

import { useAuth } from "@/lib/auth";
import { toast } from "@/lib/toast-dedupe";
import { resolveLoginRedirect } from "@/lib/login-redirect";
import { getPublicLinks } from "@/lib/public-links";

export const Route = createFileRoute("/login")({
  head: () => ({
    meta: [
      { title: "회원가입 · 로그인 — 다온신타로" },
      {
        name: "description",
        content: "카카오로 가입하거나 기존 이메일 계정으로 로그인하세요.",
      },
    ],
  }),
  component: LoginPage,
});

const KAKAO_ERROR_MESSAGES: Record<string, string> = {
  missing_code: "카카오 인증이 취소되었습니다.",
  missing_client_id: "카카오 로그인을 사용할 수 없어요. 고객센터에 문의해 주세요.",
  token_exchange_failed: "카카오 인증을 완료하지 못했어요. 잠시 후 다시 시도해 주세요.",
  no_access_token: "카카오 인증 응답이 올바르지 않습니다.",
  user_me_failed: "카카오 사용자 정보를 가져오지 못했어요.",
  create_user_failed: "회원 정보를 생성하지 못했어요.",
  profile_update_failed: "프로필 저장에 실패했어요.",
  magiclink_failed: "로그인을 완료하지 못했어요. 다시 시도해 주세요.",
  invalid_state: "로그인 요청 정보가 유효하지 않아 기본 화면으로 안내했어요. 다시 시도해주세요.",
  oauth_unavailable: "안전한 로그인 설정을 준비 중이에요. 관리자에게 문의해주세요.",
  oauth_request_failed: "로그인 연결을 완료하지 못했어요. 잠시 후 다시 시작해주세요.",
  invalid_provider_identity: "카카오 회원 정보를 확인하지 못했어요. 다시 로그인해주세요.",
  account_lookup_failed: "기존 계정을 확인하지 못했어요. 잠시 후 다시 시도해주세요.",
  account_link_review_required:
    "기존 계정의 안전한 연결 확인이 필요해요. 새 계정을 만들지 말고 관리자에게 문의해주세요.",
};

type KakaoErrorInfo = {
  code: string;
  message: string;
  /** 서버 로그와 대조할 수 있는 불투명 참조 ID (내부 상세 정보는 노출하지 않음) */
  reference: string | null;
};

function LoginPage() {
  const publicLinks = getPublicLinks();
  const [submitting, setSubmitting] = useState(false);
  const [emailOpen, setEmailOpen] = useState(false);
  const [emailPending, setEmailPending] = useState(false);
  const emailButtonRef = useRef<HTMLButtonElement>(null);
  const [errorInfo, setErrorInfo] = useState<KakaoErrorInfo | null>(null);
  const { user, loading, error: authError, retryConnection } = useAuth();
  const navigate = useNavigate();
  const parseSearch = useRouter().options.parseSearch;
  const [reauthenticate] = useState(() => {
    if (typeof window === "undefined") return false;
    const values = new URLSearchParams(window.location.search).getAll("reauth");
    return values.length === 1 && values[0] === "1";
  });
  const [confirmedUserId, setConfirmedUserId] = useState<string | null>(null);
  const [redirectTo] = useState(() => {
    if (typeof window === "undefined") return "/mypage";
    const params = new URLSearchParams(window.location.search);
    return resolveLoginRedirect(params.get("redirectTo")) ?? "/mypage";
  });
  const errorAlertRef = useRef<HTMLDivElement>(null);

  // 이미 로그인되어 있으면 원래 가려던 페이지(또는 마이페이지)로
  useEffect(() => {
    if (!loading && !authError && user && (!reauthenticate || confirmedUserId === user.id)) {
      const { pathname, search, hash } = new URL(redirectTo, window.location.origin);
      void navigate({
        to: pathname,
        search: parseSearch(search),
        hash,
        replace: true,
      });
    }
  }, [
    user,
    loading,
    authError,
    navigate,
    parseSearch,
    redirectTo,
    reauthenticate,
    confirmedUserId,
  ]);

  // 오류 안내가 표시되면 즉시 포커스를 옮겨 스크린리더가 안내하도록 함
  useEffect(() => {
    if (errorInfo?.code === "invalid_state") {
      errorAlertRef.current?.focus();
    }
  }, [errorInfo]);

  // 카카오 콜백 오류 표시
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const err = params.get("kakao_error");
    if (!err) return;
    const reference = params.get("kakao_ref");
    const message =
      KAKAO_ERROR_MESSAGES[err] ?? "카카오 로그인을 완료하지 못했어요. 다시 시도해주세요.";
    toast.error(message);
    setErrorInfo({
      code: err,
      message,
      reference: reference && /^[a-zA-Z0-9-]{1,80}$/.test(reference) ? reference : null,
    });
    // URL 정리 (redirectTo는 유지)
    const cleanParams = new URLSearchParams();
    const redirectToValue = resolveLoginRedirect(params.get("redirectTo"));
    if (redirectToValue) cleanParams.set("redirectTo", redirectToValue);
    if (reauthenticate) cleanParams.set("reauth", "1");
    window.history.replaceState(
      {},
      "",
      cleanParams.toString()
        ? `${window.location.pathname}?${cleanParams.toString()}`
        : window.location.pathname,
    );
  }, [reauthenticate]);

  const startKakaoLogin = (flow?: "qr") => {
    setSubmitting(true);
    setErrorInfo(null);
    const startUrl = new URL("/api/public/auth/kakao/start", window.location.origin);
    if (flow === "qr") startUrl.searchParams.set("flow", "qr");
    if (redirectTo && redirectTo !== "/mypage") {
      startUrl.searchParams.set("redirectTo", redirectTo);
    }
    window.location.href = startUrl.toString();
  };

  const copyReference = () => {
    if (!errorInfo?.reference) return;
    navigator.clipboard?.writeText(errorInfo.reference).then(
      () => toast.success("문의 번호를 복사했어요."),
      () => toast.error("복사에 실패했어요."),
    );
  };

  return (
    <div className="min-h-screen flex flex-col">
      <SiteHeader />
      <main className="flex-1 flex items-center justify-center px-5 py-16 sm:px-6 sm:py-20 lg:px-8">
        <div className="w-full max-w-lg">
          <div className="text-center mb-8 sm:mb-10">
            <div className="inline-flex w-16 h-16 sm:w-20 sm:h-20 rounded-full bg-gold-gradient items-center justify-center shadow-glow mb-4 sm:mb-5">
              <Moon className="h-7 w-7 sm:h-9 sm:w-9 text-gold-foreground" />
            </div>
            <h1 className="font-display text-2xl leading-tight sm:text-4xl font-semibold mb-2 sm:mb-3 text-balance [word-break:keep-all]">
              회원가입 · 로그인
            </h1>
            <p className="text-sm sm:text-base text-muted-foreground">
              처음이라면 카카오 계정으로 시작하세요.
            </p>
          </div>

          <div className="rounded-3xl border border-gold/20 bg-card/60 backdrop-blur-xl p-4 sm:p-8 lg:p-10 shadow-mystic">
            <button
              type="button"
              onClick={() => startKakaoLogin()}
              disabled={submitting || emailPending || Boolean(authError)}
              className="w-full min-h-12 px-3 py-3 inline-flex items-center justify-center gap-2.5 sm:gap-3 rounded-2xl bg-kakao text-kakao-foreground font-semibold text-base sm:text-lg transition-colors hover:bg-kakao/95 active:bg-kakao/90 disabled:opacity-60 disabled:cursor-not-allowed"
              aria-label="카카오로 시작하기"
            >
              {submitting ? (
                <Loader2 className="h-5 w-5 sm:h-6 sm:w-6 animate-spin" />
              ) : (
                <KakaoSymbol />
              )}
              <span>카카오로 시작하기</span>
            </button>
            <button
              type="button"
              disabled={submitting || emailPending || Boolean(authError)}
              onClick={() => startKakaoLogin("qr")}
              className="hidden sm:block w-full mt-3 rounded-xl border border-gold/30 px-4 py-3 text-sm disabled:opacity-60"
            >
              PC에서 카카오 QR 로그인
            </button>
            <p className="hidden sm:block mt-2 text-xs text-muted-foreground">
              카카오 공식 화면의 QR을 휴대폰으로 스캔하고, 이 PC에서 로그인 완료를 확인하세요.
            </p>

            {authError && (
              <div className="mt-4 space-y-2">
                <p role="alert" className="text-sm text-destructive">
                  {authError}
                </p>
                <button type="button" className="min-h-11 underline" onClick={retryConnection}>
                  로그인 연결 다시 시도
                </button>
              </div>
            )}

            <p className="text-center text-xs sm:text-sm text-muted-foreground mt-5 sm:mt-6 leading-relaxed">
              회원가입과 로그인이 카카오 계정 하나로 끝나요.
              <br />
              닉네임과 프로필 이미지를 자동으로 가져옵니다.
            </p>
            <button
              ref={emailButtonRef}
              type="button"
              className="mt-5 min-h-11 w-full text-sm underline"
              aria-expanded={emailOpen}
              disabled={submitting || emailPending || Boolean(authError)}
              onClick={() => setEmailOpen((open) => !open)}
            >
              이메일로 로그인
            </button>
            {emailOpen && (
              <EmailLoginForm
                onAuthenticated={reauthenticate ? setConfirmedUserId : undefined}
                onPendingChange={setEmailPending}
                onCancel={() => {
                  setEmailOpen(false);
                  requestAnimationFrame(() => emailButtonRef.current?.focus());
                }}
              />
            )}
          </div>

          {!emailOpen && !submitting && (
            <p className="mt-4 text-center text-sm text-muted-foreground">
              현재 회원가입만으로 지급되는 포인트나 쿠폰은 없어요.{" "}
              <Link to="/events" className="inline-flex min-h-11 items-center underline">
                공개 이벤트 보기
              </Link>
            </p>
          )}

          {!emailOpen && !submitting && (
            <nav
              aria-label="로그인 지원"
              className="mt-4 flex flex-wrap justify-center gap-x-5 text-sm"
            >
              <Link to="/counselor-apply" className="inline-flex min-h-11 items-center underline">
                상담사 입점 안내
              </Link>
              <Link
                to="/support"
                search={{ topic: "onboarding" }}
                className="inline-flex min-h-11 items-center underline"
              >
                입점 문의
              </Link>
              {publicLinks.supportPhone && (
                <a
                  href={publicLinks.supportPhone}
                  className="inline-flex min-h-11 items-center underline"
                >
                  고객센터 전화하기
                </a>
              )}
            </nav>
          )}
          {errorInfo && (
            <div
              ref={errorAlertRef}
              role="alert"
              aria-live="polite"
              tabIndex={-1}
              className="mt-6 sm:mt-8 rounded-2xl border border-destructive/40 bg-destructive/5 p-5 sm:p-6 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-destructive/50"
            >
              <div className="flex items-start gap-3">
                <AlertTriangle
                  className="h-5 w-5 text-destructive shrink-0 mt-0.5"
                  aria-hidden="true"
                />
                <div className="flex-1 min-w-0">
                  <p className="font-semibold text-destructive">{errorInfo.message}</p>
                  {errorInfo.code === "invalid_state" && (
                    <div className="mt-3 rounded-xl bg-background/80 p-4 sm:p-5 border border-gold/20">
                      <p
                        id="invalid-state-guidance"
                        className="text-sm text-foreground leading-relaxed"
                      >
                        인증 요청 정보가 만료되거나 안전하지 않아 로그인을 완료할 수 없어요. 아래
                        버튼을 눌러 홈으로 이동한 뒤 다시 로그인해주세요.
                      </p>
                      <Link
                        to="/"
                        aria-describedby="invalid-state-guidance"
                        aria-label="기본 홈으로 이동"
                        className="mt-4 inline-flex items-center justify-center gap-2 w-full min-h-[44px] rounded-lg bg-primary text-primary-foreground px-4 py-3 text-sm font-semibold hover:bg-primary/90 transition-colors"
                      >
                        <Home className="h-4 w-4" aria-hidden="true" />
                        기본 홈으로 이동
                      </Link>
                    </div>
                  )}
                  {errorInfo.reference && (
                    <p className="mt-3 text-xs text-muted-foreground">
                      문의 시 아래 참조 번호를 알려주세요.
                      <span className="ml-1 font-mono break-all">{errorInfo.reference}</span>
                    </p>
                  )}
                  {errorInfo.reference && (
                    <button
                      type="button"
                      onClick={copyReference}
                      className="mt-3 inline-flex min-h-11 items-center gap-1.5 text-sm text-foreground hover:text-foreground/80"
                    >
                      <Copy className="h-3.5 w-3.5" />
                      문의 번호 복사
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          <p className="text-center text-xs text-muted-foreground mt-6 sm:mt-8">
            {publicLinks.terms ? (
              <a href={publicLinks.terms} className="inline-flex min-h-11 items-center underline">
                이용약관 확인
              </a>
            ) : (
              "이용약관 준비 중"
            )}
            {" · "}
            {publicLinks.privacy ? (
              <a href={publicLinks.privacy} className="inline-flex min-h-11 items-center underline">
                개인정보처리방침 확인
              </a>
            ) : (
              "개인정보처리방침 준비 중"
            )}
          </p>
          <p className="text-center text-xs text-muted-foreground mt-2">
            <Link
              to="/"
              className="inline-flex min-h-11 items-center hover:text-gold transition-colors"
            >
              ← 홈으로 돌아가기
            </Link>
          </p>
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}

function KakaoSymbol() {
  return (
    <svg
      className="h-5 w-5 sm:h-6 sm:w-6 shrink-0 fill-kakao-foreground"
      viewBox="0 0 20 20"
      aria-hidden="true"
    >
      <path d="M10 3C5.58 3 2 5.86 2 9.39c0 2.28 1.5 4.28 3.78 5.42-.17.59-.61 2.13-.7 2.46-.1.41.15.4.32.29.13-.09 2.06-1.4 2.9-1.97.55.08 1.12.12 1.7.12 4.42 0 8-2.86 8-6.39C18 5.86 14.42 3 10 3Z" />
    </svg>
  );
}
