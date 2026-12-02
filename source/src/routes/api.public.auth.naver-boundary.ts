import { createFileRoute } from "@tanstack/react-router";
export const Route = createFileRoute("/api/public/auth/naver-boundary")({
  server: {
    handlers: {
      GET: async ({ request }) =>
        (await import("@/server/naver-boundary.server")).handleNaverBoundaryRequest(request),
      POST: async ({ request }) =>
        (await import("@/server/naver-boundary.server")).handleNaverBoundaryRequest(request),
    },
  },
});
