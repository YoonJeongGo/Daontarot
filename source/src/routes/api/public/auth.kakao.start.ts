import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/public/auth/kakao/start")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const { handleKakaoStart } = await import("@/server/kakao-oauth.server");
        return handleKakaoStart(request);
      },
    },
  },
});
