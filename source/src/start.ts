import { createMiddleware, createStart } from "@tanstack/react-start";
import { attachSupabaseAuth } from "@/integrations/supabase/auth-attacher";

// Keep old bookmarks useful without forwarding private questions or conversation IDs.
const retiredPages = createMiddleware().server(({ request, next }) => {
  if (request.method === "GET" || request.method === "HEAD") {
    const path = new URL(request.url).pathname.replace(/\/+$/, "");
    if (path === "/tarot" || path === "/ai-conversations") {
      return new Response(null, {
        status: 302,
        headers: {
          Location: "/counselors",
          "Cache-Control": "no-store",
          "Referrer-Policy": "no-referrer",
        },
      });
    }
  }
  return next();
});

/** 브라우저에서 서버 함수를 호출할 때 로그인 토큰을 함께 전달한다. */
export const startInstance = createStart(() => ({
  requestMiddleware: [retiredPages],
  functionMiddleware: [attachSupabaseAuth],
}));
