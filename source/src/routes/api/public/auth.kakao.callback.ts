import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/public/auth/kakao/callback")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const { handleKakaoCallback } = await import("@/server/kakao-oauth.server");
        return handleKakaoCallback(request);
      },
    },
  },
});
