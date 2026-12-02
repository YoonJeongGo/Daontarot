import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";

const PayloadSchema = z.object({
  type: z.enum(["booking_cancel_success", "booking_cancel_failure"]),
  bookingId: z.string().uuid(),
  wasPaid: z.boolean(),
  refundPolicy: z.string().max(64).nullish(),
  refundAmount: z.number().int().nonnegative().nullish(),
  message: z.string().max(2000).nullish(),
  durationMs: z
    .number()
    .int()
    .nonnegative()
    .max(10 * 60 * 1000),
  source: z.string().max(64),
  at: z.string().datetime(),
  userId: z.string().uuid().nullish(),
  idempotencyKey: z.string().min(8).max(128).nullish(),
});

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "content-type, authorization",
};

export const Route = createFileRoute("/api/public/analytics/booking-cancel")({
  server: {
    handlers: {
      OPTIONS: async () => new Response(null, { status: 204, headers: CORS_HEADERS }),
      POST: async ({ request }) => {
        let body: unknown;
        try {
          body = await request.json();
        } catch {
          return Response.json(
            { ok: false, error: "invalid_json" },
            { status: 400, headers: CORS_HEADERS },
          );
        }
        const parsed = PayloadSchema.safeParse(body);
        if (!parsed.success) {
          return Response.json(
            { ok: false, error: "invalid_payload" },
            { status: 400, headers: CORS_HEADERS },
          );
        }
        const e = parsed.data;
        const userAgent = request.headers.get("user-agent") ?? null;

        // 인증 필수: userId 는 검증된 토큰에서만 취하고, booking 소유권을 확인한다.
        const authHeader = request.headers.get("authorization") ?? "";
        if (!authHeader.startsWith("Bearer ")) {
          return Response.json(
            { ok: false, error: "unauthorized" },
            { status: 401, headers: CORS_HEADERS },
          );
        }
        const token = authHeader.slice("Bearer ".length).trim();

        let userId: string;
        try {
          const { createClient } = await import("@supabase/supabase-js");
          const supabaseUser = createClient(
            process.env["SUPABASE_URL"]!,
            process.env["SUPABASE_PUBLISHABLE_KEY"] ?? process.env["SUPABASE_ANON_KEY"]!,
            {
              global: { headers: { Authorization: `Bearer ${token}` } },
              auth: { persistSession: false, autoRefreshToken: false },
            },
          );
          const { data: userRes, error: userErr } = await supabaseUser.auth.getUser(token);
          if (userErr || !userRes?.user) {
            return Response.json(
              { ok: false, error: "unauthorized" },
              { status: 401, headers: CORS_HEADERS },
            );
          }
          userId = userRes.user.id;

          // 본인 예약에 대한 이벤트만 허용
          const { data: booking } = await supabaseUser
            .from("bookings")
            .select("id")
            .eq("id", e.bookingId)
            .maybeSingle();
          if (!booking) {
            return Response.json(
              { ok: false, error: "forbidden" },
              { status: 403, headers: CORS_HEADERS },
            );
          }
        } catch (err) {
          console.error("[analytics.booking-cancel] auth failed", err);
          return Response.json(
            { ok: false, error: "unauthorized" },
            { status: 401, headers: CORS_HEADERS },
          );
        }

        try {
          const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
          const { error } = await supabaseAdmin.from("booking_cancel_events").upsert(
            {
              event_type: e.type,
              booking_id: e.bookingId,
              was_paid: e.wasPaid,
              refund_policy: e.refundPolicy ?? null,
              refund_amount: e.refundAmount ?? null,
              failure_message: e.message ?? null,
              duration_ms: e.durationMs,
              source: e.source,
              occurred_at: e.at,
              user_id: userId,
              user_agent: userAgent,
              idempotency_key: e.idempotencyKey ?? null,
            },
            { onConflict: "idempotency_key", ignoreDuplicates: true },
          );
          if (error) throw error;
        } catch (err) {
          console.error("[analytics.booking-cancel] insert failed", err);
          return Response.json(
            { ok: false, error: "insert_failed" },
            { status: 500, headers: CORS_HEADERS },
          );
        }
        return Response.json({ ok: true }, { headers: CORS_HEADERS });
      },
    },
  },
});
