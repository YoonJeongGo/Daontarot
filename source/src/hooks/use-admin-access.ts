import { useCallback, useEffect, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";

/** 세분화된 관리자/운영 권한 키. */
export type AppPermission =
  | "alerts.create"
  | "alerts.delete"
  | "alerts.status_change"
  | "alerts.revert"
  | "ops.view";

const NO_PERMISSIONS: AppPermission[] = [];

export type AdminAccess = {
  /** 인증 또는 권한 조회가 진행 중 */
  loading: boolean;
  /** 서버에서 세션이 유효한지 재검증된 상태 */
  sessionVerified: boolean;
  verificationFailed?: boolean;
  connectionError?: string | null;
  /** 로그인한 사용자 (없으면 null) */
  userId: string | null;
  /** 로그인 여부 */
  signedIn: boolean;
  /** admin 역할 보유 여부 */
  isAdmin: boolean;
  /** 보유한 세분화 권한 목록 */
  permissions: AppPermission[];
  /** 특정 권한 보유 여부 */
  can: (permission: AppPermission) => boolean;
  /** 권한 목록 재조회 */
  reload: () => Promise<void>;
};

/**
 * 로그인 상태와 역할·세분화 권한을 한 번에 조회한다.
 * 권한은 DB의 role_permissions 매핑을 기준으로 하며, 실제 강제는 RLS가 수행한다.
 * (UI는 버튼 노출/비활성화 용도로만 사용)
 */
export function useAdminAccess(): AdminAccess {
  const { user, loading: authLoading, error: connectionError } = useAuth();
  const userId = user?.id ?? null;
  const currentUser = useRef(userId);
  currentUser.current = userId;
  const generation = useRef(0);
  const [access, setAccess] = useState({
    owner: null as string | null,
    permissions: [] as AppPermission[],
    isAdmin: false,
    resolving: false,
    sessionVerified: false,
    verificationFailed: false,
  });

  const reload = useCallback(async () => {
    const request = ++generation.current;
    const current = () => generation.current === request && currentUser.current === userId;
    const denied = {
      owner: userId,
      permissions: [] as AppPermission[],
      isAdmin: false,
      resolving: false,
      sessionVerified: false,
      verificationFailed: false,
    };
    if (!userId) {
      setAccess(denied);
      return;
    }
    setAccess({ ...denied, resolving: true });

    // 로컬에 저장된 세션을 그대로 믿지 않고, 인증 서버에 토큰 유효성을 재확인한다.
    // (탈취·만료·수동 변조된 저장소 값으로 관리자 화면이 열리는 것을 방지)
    try {
      const verified = await supabase.auth.getUser();
      if (!current()) return;
      if (verified.error || !verified.data.user || verified.data.user.id !== userId) {
        const invalidSession = verified.error?.status === 401 || verified.error?.status === 403;
        setAccess({ ...denied, verificationFailed: !!verified.error && !invalidSession });
        if (invalidSession) await supabase.auth.signOut();
        return;
      }
      const [rolesRes, permsRes] = await Promise.all([
        supabase
          .from("user_roles")
          .select("role")
          .eq("user_id", userId)
          .eq("role", "admin")
          .maybeSingle(),
        (
          supabase as unknown as {
            rpc: (
              fn: string,
            ) => Promise<{ data: { permission: string }[] | null; error?: unknown }>;
          }
        ).rpc("my_permissions"),
      ]);
      if (!current()) return;
      setAccess({
        owner: userId,
        isAdmin: !rolesRes.error && !!rolesRes.data,
        permissions: permsRes.error
          ? []
          : ((permsRes.data ?? []).map((p) => p.permission) as AppPermission[]),
        resolving: false,
        sessionVerified: true,
        verificationFailed: !!rolesRes.error,
      });
    } catch {
      if (current()) setAccess({ ...denied, verificationFailed: true });
    }
  }, [userId]);

  useEffect(() => {
    if (authLoading) return;
    void reload();
    return () => {
      generation.current += 1;
    };
  }, [authLoading, reload]);

  // 탭 복귀 시와 5분마다 세션·권한을 다시 검증해, 만료·회수된 권한이 화면에 남지 않게 한다.
  useEffect(() => {
    if (authLoading || !userId) return;
    const revalidate = () => {
      if (document.visibilityState === "visible") void reload();
    };
    document.addEventListener("visibilitychange", revalidate);
    window.addEventListener("focus", revalidate);
    const timer = window.setInterval(revalidate, 300_000);
    return () => {
      document.removeEventListener("visibilitychange", revalidate);
      window.removeEventListener("focus", revalidate);
      window.clearInterval(timer);
    };
  }, [authLoading, userId, reload]);

  // Render-time identity check hides old permissions before effects have run.
  const matching = !!userId && access.owner === userId;
  const allowed =
    matching && !authLoading && !connectionError && !access.resolving && access.sessionVerified;
  const permissions = allowed ? access.permissions : NO_PERMISSIONS;

  const can = useCallback(
    (permission: AppPermission) => permissions.includes(permission),
    [permissions],
  );

  return {
    sessionVerified: allowed,
    connectionError,
    verificationFailed: matching && !access.resolving && access.verificationFailed,
    loading: authLoading || (!!userId && (!matching || access.resolving)),
    userId,
    signedIn: !!userId,
    isAdmin: allowed && access.isAdmin,
    permissions,
    can,
    reload,
  };
}
