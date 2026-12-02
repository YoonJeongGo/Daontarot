import { createFileRoute } from "@tanstack/react-router";
export const Route = createFileRoute("/auth/naver/callback")({
  server: {
    handlers: {
      GET: async () =>
        Response.json(
          { status: "disabled", providerEnabled: false },
          {
            status: 503,
            headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
          },
        ),
      POST: async ({ request }) =>
        (await import("@/server/naver-boundary.server")).handleNaverBoundaryCallback(request),
    },
  },
});
