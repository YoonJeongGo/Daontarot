import { Link, useNavigate } from "@tanstack/react-router";
import { ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";

/** 접근이 차단된 이유 코드. */
export type AccessDenyReason = "signed_out" | "session_expired" | "role_revoked" | "no_permission";

const REASON_TEXT: Record<AccessDenyReason, { title: string; body: string; how: string }> = {
  signed_out: {
    title: "로그인이 필요합니다",
    body: "이 화면은 로그인한 운영자/관리자만 볼 수 있습니다.",
    how: "로그인 후 권한을 확인해 주세요.",
  },
  session_expired: {
    title: "다시 로그인해 주세요",
    body: "보안을 위해 일정 시간이 지나거나 다른 기기에서 로그아웃하면 세션이 종료됩니다.",
    how: "로그인 후 이 화면의 접근 권한을 다시 확인해요.",
  },
  role_revoked: {
    title: "권한이 회수되었습니다",
    body: "이 계정에 부여되어 있던 운영/관리 권한이 관리자에 의해 회수되었거나 만료되었습니다.",
    how: "관리자에게 권한 재부여를 요청한 뒤, ‘다시 로그인’을 눌러 새 권한으로 로그인하세요.",
  },
  no_permission: {
    title: "접근 권한이 없습니다",
    body: "로그인은 되어 있지만 이 화면을 볼 수 있는 권한이 계정에 없습니다.",
    how: "관리자에게 필요한 권한을 요청해 주세요.",
  },
};

export function AccessDeniedNotice({
  reason,
  redirectTo,
  testId = "access-denied",
}: {
  reason: AccessDenyReason;
  /** 로그인 후 돌아올 경로 */
  redirectTo: string;
  testId?: string;
}) {
  const navigate = useNavigate();
  const t = REASON_TEXT[reason];

  const reLogin = async () => {
    try {
      await supabase.auth.signOut();
    } catch {
      /* 이미 만료된 세션이면 무시 */
    }
    void navigate({ to: "/login", search: { redirectTo }, replace: true });
  };

  return (
    <main
      className="container mx-auto max-w-lg px-4 py-16"
      data-testid={testId}
      data-deny-reason={reason}
    >
      <div className="rounded-lg border p-6">
        <div className="flex items-start gap-3">
          <ShieldAlert className="mt-0.5 h-6 w-6 shrink-0 text-destructive" aria-hidden="true" />
          <div>
            <h1 className="text-xl font-semibold" role="alert">
              {t.title}
            </h1>
            <p className="mt-2 text-sm text-muted-foreground">{t.body}</p>
            <p className="mt-2 text-sm text-muted-foreground">{t.how}</p>
          </div>
        </div>
        <div className="mt-6 flex flex-wrap gap-2">
          <Button onClick={() => void reLogin()} data-testid="access-denied-relogin">
            다시 로그인
          </Button>
          <Button variant="outline" asChild>
            <Link to="/">홈으로</Link>
          </Button>
        </div>
      </div>
    </main>
  );
}
