import { useEffect, useRef } from "react";
import { useServerFn } from "@tanstack/react-start";
import { logAdminAccess } from "@/lib/access-log.functions";

export type AccessAuditArgs = {
  /** 권한 판정이 끝났을 때만 true */
  ready: boolean;
  path: string;
  surface: "ops" | "admin";
  allowed: boolean;
  reason?: string | null;
  roles?: string[];
};

/**
 * 관리자·운영 화면 접근 시 1회 서버에 접근 이벤트를 남긴다.
 * 판정 결과(allowed/reason)가 바뀌면 다시 기록한다.
 */
export function useAccessAudit({ ready, path, surface, allowed, reason, roles }: AccessAuditArgs) {
  const send = useServerFn(logAdminAccess);
  const lastKey = useRef<string | null>(null);

  useEffect(() => {
    if (!ready) return;
    // 로그인 세션이 없으면 서버 기록(인증 필요)을 호출하지 않는다.
    if (reason === "signed_out") return;
    const key = `${path}|${allowed ? "allow" : "deny"}|${reason ?? ""}`;
    if (lastKey.current === key) return;
    lastKey.current = key;
    void (async () => {
      try {
        await send({
          data: {
            path,
            surface,
            allowed,
            reason: reason ?? null,
            roles: roles ?? [],
            userAgent: typeof navigator !== "undefined" ? navigator.userAgent : null,
          },
        });
      } catch {
        /* 기록 실패가 화면 사용을 막지 않도록 무시 */
      }
    })();
  }, [ready, path, surface, allowed, reason, roles, send]);
}
