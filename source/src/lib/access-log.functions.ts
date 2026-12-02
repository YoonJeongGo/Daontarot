import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

export type AccessLogInput = {
  /** 접근한 화면 경로 (예: /ops/dashboard) */
  path: string;
  /** 화면 구분: ops(운영 대시보드) 또는 admin(관리자 화면) */
  surface: "ops" | "admin";
  /** 접근 허용 여부 */
  allowed: boolean;
  /** 차단된 경우 사유 코드 */
  reason?: string | null;
  /** 접근 시점의 역할/권한 스냅샷 */
  roles?: string[];
  /** 브라우저 정보 */
  userAgent?: string | null;
};

function parseInput(raw: unknown): AccessLogInput {
  const o = (raw ?? {}) as Partial<AccessLogInput>;
  const path = typeof o.path === "string" ? o.path.slice(0, 300) : "";
  if (!path) throw new Error("path가 필요합니다");
  return {
    path,
    surface: o.surface === "ops" ? "ops" : "admin",
    allowed: !!o.allowed,
    reason: typeof o.reason === "string" ? o.reason.slice(0, 200) : null,
    roles: Array.isArray(o.roles) ? o.roles.filter((r) => typeof r === "string").slice(0, 20) : [],
    userAgent: typeof o.userAgent === "string" ? o.userAgent.slice(0, 500) : null,
  };
}

/**
 * 관리자/운영 화면 접근 이벤트를 서버에서 기록한다.
 * 허용/차단 모두 남겨 권한 만료·회수로 차단된 시도까지 추적한다.
 */
export const logAdminAccess = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(parseInput)
  .handler(async ({ data, context }): Promise<{ ok: boolean }> => {
    const { error } = await context.supabase.from("admin_access_events").insert({
      user_id: context.userId,
      path: data.path,
      surface: data.surface,
      allowed: data.allowed,
      reason: data.reason,
      roles: data.roles ?? [],
      user_agent: data.userAgent,
    });
    if (error) return { ok: false };
    return { ok: true };
  });
