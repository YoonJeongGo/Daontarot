import { createMiddleware } from "@tanstack/react-start";
import { supabase } from "./client";
import { publicServerFnFetch } from "./public-server-fn-fetch";
import { AUTHENTICATION_REQUIRED_MESSAGE } from "@/lib/request-feedback";

function rejectFailedResponse(value: unknown) {
  // TanStack intentionally returns raw Responses, including thrown auth failures.
  // They must not become typed application data (or a NaN heartbeat interval).
  if (value instanceof Response && !value.ok) {
    throw new Error(
      value.status === 401 || value.status === 403
        ? AUTHENTICATION_REQUIRED_MESSAGE
        : "요청을 처리하지 못했습니다. 잠시 후 다시 시도해주세요.",
    );
  }
}

// Must be registered as a global `functionMiddleware` in `src/start.ts`; otherwise
// the browser never attaches the bearer token to serverFn RPCs.
export const attachSupabaseAuth = createMiddleware({ type: "function" }).client(
  async ({ fetch, next }) => {
    const token =
      fetch === publicServerFnFetch
        ? undefined
        : (await supabase.auth.getSession()).data.session?.access_token;
    try {
      const result = await next({
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (typeof result === "object" && result !== null && "result" in result) {
        rejectFailedResponse(result.result);
      }
      return result;
    } catch (error) {
      rejectFailedResponse(error);
      throw error;
    }
  },
);
