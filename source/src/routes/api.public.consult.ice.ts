import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/public/consult/ice")({
  server: {
    handlers: {
      GET: async ({ request }) =>
        (await import("@/server/consult-ice.server")).handleConsultIce(request),
    },
  },
});
