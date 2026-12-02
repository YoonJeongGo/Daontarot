import { createFileRoute } from "@tanstack/react-router";
export const Route = createFileRoute("/api/public/auth/recovery/callback")({
  server: {
    handlers: {
      GET: async ({ request }) =>
        (await import("@/server/recovery-request.server")).handleRecoveryCallback(request),
    },
  },
});
