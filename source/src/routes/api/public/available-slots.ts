import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { publicSupabase } from "@/server/public-supabase";
import { isValidDateKey, loadAvailableSlots } from "@/lib/booking-slots";
const schema = z.object({
  tarotist_id: z.string().uuid(),
  date: z.string().refine(isValidDateKey),
  duration: z.coerce.number().int().min(30).max(240).multipleOf(30).default(30),
});
const headers = {
  "Content-Type": "application/json",
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
};
export const Route = createFileRoute("/api/public/available-slots")({
  server: {
    handlers: {
      OPTIONS: async () => new Response(null, { status: 204, headers }),
      GET: async ({ request }) => {
        const url = new URL(request.url);
        const query = schema.safeParse({
          tarotist_id: url.searchParams.get("tarotist_id"),
          date: url.searchParams.get("date"),
          duration: url.searchParams.get("duration") ?? 30,
        });
        if (!query.success)
          return new Response(JSON.stringify({ error: "Invalid query parameters" }), {
            status: 400,
            headers,
          });
        try {
          const result = await loadAvailableSlots(
            publicSupabase(),
            query.data.tarotist_id,
            query.data.date,
            new Date(),
            query.data.duration,
          );
          return new Response(JSON.stringify(result), { status: 200, headers });
        } catch {
          return new Response(
            JSON.stringify({ error: "Slot information is temporarily unavailable" }),
            { status: 503, headers },
          );
        }
      },
    },
  },
});
