import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { SiteHeader } from "@/components/site-header";
import { SiteFooter } from "@/components/site-footer";
import { useAuth } from "@/lib/auth";
export const supportInput =
  "w-full min-w-0 rounded-md border bg-background px-3 py-2 text-base disabled:opacity-60";
export const supportPanel = "rounded-xl border bg-card p-4 sm:p-6 space-y-4";
export function SupportFrame({ title, children }: { title: string; children: ReactNode }) {
  return (
    <>
      <SiteHeader />
      <main className="container mx-auto max-w-4xl space-y-6 px-4 py-8">
        <h1 className="text-2xl font-bold">{title}</h1>
        <nav
          aria-label="고객지원 메뉴"
          className="flex flex-wrap gap-x-4 text-sm [&_a]:inline-flex [&_a]:min-h-11 [&_a]:items-center [&_a:hover]:underline [&_a[aria-current=page]]:font-semibold [&_a[aria-current=page]]:text-gold [&_a[aria-current=page]]:underline"
        >
          <Link to="/support">고객센터</Link>
          <Link to="/help">자주 묻는 질문</Link>
          <Link to="/notices">서비스 공지</Link>
          <Link to="/policies">정책 문서</Link>
        </nav>
        {children}
      </main>
      <SiteFooter />
    </>
  );
}
export function SupportFeedback({
  error,
  message,
}: {
  error?: string | null;
  message?: string | null;
}) {
  return (
    <>
      {error && (
        <div role="alert" className="rounded-md border border-destructive p-3">
          <p>{error}</p>
          {error.includes("다시 로그인") && (
            <Button asChild variant="gold" className="mt-3">
              <Link to="/login">로그인</Link>
            </Button>
          )}
        </div>
      )}
      {message && (
        <p role="status" className="rounded-md border p-3">
          {message}
        </p>
      )}
    </>
  );
}
export function SupportLoadState({
  loading,
  error,
  reload,
  loginReturn,
  reauthenticate = false,
}: {
  loading: boolean;
  error: string | null;
  reload: () => void;
  loginReturn?: string;
  reauthenticate?: boolean;
}) {
  return (
    <>
      {loading && <p role="status">불러오는 중입니다.</p>}
      {error && (
        <div role="alert" className={supportPanel}>
          <p>{error}</p>
          {error.includes("다시 로그인") && (
            <Button asChild variant="gold">
              <Link
                to="/login"
                search={
                  loginReturn
                    ? { redirectTo: loginReturn, ...(reauthenticate && { reauth: 1 }) }
                    : undefined
                }
              >
                로그인
              </Link>
            </Button>
          )}
          <Button type="button" variant="outline" onClick={reload}>
            다시 불러오기
          </Button>
        </div>
      )}
    </>
  );
}
export function SupportPager({
  page,
  total,
  size,
  onPage,
  maxPage,
}: {
  page: number;
  total: number;
  size: number;
  onPage: (page: number) => void;
  maxPage?: number;
}) {
  const pages = Math.min(maxPage ?? Infinity, Math.max(1, Math.ceil(total / size)));
  return (
    <nav aria-label="페이지 이동" className="flex flex-wrap items-center justify-between gap-3">
      <Button
        className="shrink-0"
        variant="outline"
        disabled={page <= 1}
        onClick={() => onPage(page - 1)}
      >
        이전
      </Button>
      <span className="order-first w-full text-center sm:order-none sm:w-auto sm:flex-1">
        {page} / {pages} 페이지 · {total}개
      </span>
      <Button
        className="shrink-0"
        variant="outline"
        disabled={page >= pages}
        onClick={() => onPage(page + 1)}
      >
        다음
      </Button>
    </nav>
  );
}
export function SupportSignIn({ redirectTo = "/support" }: { redirectTo?: string }) {
  return (
    <div className={supportPanel}>
      <p>내 문의를 확인하거나 문의를 접수하려면 로그인해 주세요.</p>
      <Button asChild>
        <Link to="/login" search={{ redirectTo }}>
          로그인
        </Link>
      </Button>
    </div>
  );
}

export function AuthConnectionRetry({ message }: { message: string }) {
  const { retryConnection } = useAuth();
  return (
    <div role="alert" className="space-y-2 rounded-md border p-3">
      <p>{message}</p>
      <Button type="button" variant="outline" onClick={retryConnection}>
        로그인 연결 다시 확인
      </Button>
    </div>
  );
}
export function AdminVerificationRetry({ onRetry }: { onRetry: () => void }) {
  return (
    <div role="alert" className={supportPanel}>
      <p>관리 권한을 확인하지 못했습니다.</p>
      <Button type="button" variant="outline" onClick={onRetry}>
        권한 다시 확인
      </Button>
    </div>
  );
}
