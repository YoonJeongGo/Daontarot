import { createFileRoute } from "@tanstack/react-router";
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { Json } from "@/integrations/supabase/types";

/**
 * Legacy custom-HMAC callback, NOT the Toss virtual-account webhook contract.
 * Isolated PG/simulator orders are rejected; use payments/toss-test instead.
 * - HMAC-SHA256 서명 검증(원문 바디 기준) + 타임스탬프 재전송 방지
 * - payment_webhook_events (provider, event_id) 유니크 제약으로 중복 처리 방지
 */

const PayloadSchema = z.object({
  eventId: z.string().min(1).max(200),
  eventType: z.enum(["payment.completed", "payment.failed", "payment.cancelled"]),
  bookingId: z.string().uuid(),
  amount: z.number().int().nonnegative().optional(),
  paidAt: z.string().datetime().optional(),
  provider: z.string().min(1).max(64).optional(),
});

const TOLERANCE_MS = 5 * 60 * 1000;

type FailureStage = "config" | "signature" | "timestamp" | "payload" | "persist" | "processing";

function errorInfo(err: unknown) {
  const code = err && typeof err === "object" && "code" in err ? err.code : null;
  // Raw DB/parser errors can contain the request body, user data and secrets.
  return {
    message: "operation_failed",
    stack: null,
    code: typeof code === "string" && /^[0-9A-Z]{5}$/.test(code) ? code : null,
    detail: null,
  };
}

function safeEqualHex(a: string, b: string) {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export const Route = createFileRoute("/api/public/payments/webhook")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const startedAt = Date.now();
        const secret = process.env["PAYMENT_WEBHOOK_SECRET"];

        /** 실패 상세를 payment_webhook_events 에 남긴다(베스트에포트). */
        const recordRejection = async (args: {
          stage: FailureStage;
          code: string;
          message: string;
          responseStatus: number;
          eventId?: string;
          eventType?: string;
          bookingId?: string | null;
          provider?: string;
          payload?: Json;
          stack?: string | null;
          detail?: Json;
        }) => {
          try {
            const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
            const { error } = await supabaseAdmin.from("payment_webhook_events").insert({
              event_id: args.eventId ?? `rejected:${args.code}:${crypto.randomUUID()}`,
              provider: args.provider ?? "unknown",
              event_type: args.eventType ?? args.code,
              booking_id: args.bookingId ?? null,
              status: "rejected",
              payload: args.payload ?? {},
              failure_stage: args.stage,
              error_code: args.code,
              error_message: args.message,
              error_stack: args.stack ?? null,
              error_detail: args.detail ?? null,
              response_status: args.responseStatus,
              duration_ms: Date.now() - startedAt,
              processed_at: new Date().toISOString(),
            });
            if (error) console.error("[payments.webhook] rejection_record_failed");
          } catch {
            console.error("[payments.webhook] rejection_record_failed");
          }
        };

        if (!secret) {
          console.error("[payments.webhook] missing PAYMENT_WEBHOOK_SECRET");
          return Response.json({ ok: false, error: "not_configured" }, { status: 500 });
        }

        const raw = await request.text();
        const signature = request.headers.get("x-webhook-signature") ?? "";
        const timestamp = request.headers.get("x-webhook-timestamp") ?? "";

        if (!signature || !timestamp) {
          await recordRejection({
            stage: "signature",
            code: "missing_signature",
            message: "서명 또는 타임스탬프 헤더가 없습니다.",
            responseStatus: 401,
          });
          return Response.json({ ok: false, error: "missing_signature" }, { status: 401 });
        }

        // 재전송(replay) 방지
        const ts = Number(timestamp);
        if (!Number.isFinite(ts) || Math.abs(Date.now() - ts) > TOLERANCE_MS) {
          await recordRejection({
            stage: "timestamp",
            code: "stale_timestamp",
            message: "허용 범위를 벗어난 타임스탬프입니다.",
            responseStatus: 401,
            detail: { toleranceMs: TOLERANCE_MS },
          });
          return Response.json({ ok: false, error: "stale_timestamp" }, { status: 401 });
        }

        const expected = createHmac("sha256", secret).update(`${timestamp}.${raw}`).digest("hex");
        const provided = signature.replace(/^sha256=/, "").trim();
        if (!safeEqualHex(provided, expected)) {
          await recordRejection({
            stage: "signature",
            code: "invalid_signature",
            message: "HMAC 서명이 일치하지 않습니다.",
            responseStatus: 401,
            detail: { providedLength: provided.length },
          });
          return Response.json({ ok: false, error: "invalid_signature" }, { status: 401 });
        }

        let body: unknown;
        try {
          body = JSON.parse(raw);
        } catch (err) {
          const info = errorInfo(err);
          await recordRejection({
            stage: "payload",
            code: "invalid_json",
            message: info.message,
            stack: info.stack,
            responseStatus: 400,
          });
          return Response.json({ ok: false, error: "invalid_json" }, { status: 400 });
        }
        const parsed = PayloadSchema.safeParse(body);
        if (!parsed.success) {
          await recordRejection({
            stage: "payload",
            code: "invalid_payload",
            message: "invalid_payload",
            responseStatus: 400,
            detail: { issueCount: parsed.error.issues.length },
          });
          return Response.json({ ok: false, error: "invalid_payload" }, { status: 400 });
        }
        const event = parsed.data;
        const provider = event.provider ?? "default";

        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

        const { data: target, error: targetError } = await supabaseAdmin
          .from("bookings")
          .select("id,payment_environment,payment_route")
          .eq("id", event.bookingId)
          .maybeSingle();
        if (targetError || !target) {
          return Response.json({ ok: false, error: "booking_not_available" }, { status: 409 });
        }
        // Generated types intentionally remain untouched until an isolated DB
        // schema generation is available. Narrow only this new-column boundary.
        const paymentContext = target as unknown as {
          payment_environment?: string;
          payment_route?: string;
        };
        if (
          paymentContext.payment_environment !== "live" ||
          !["self_report", "legacy_unknown"].includes(paymentContext.payment_route ?? "")
        ) {
          return Response.json(
            { ok: false, error: "legacy_callback_not_allowed" },
            { status: 409 },
          );
        }

        // 중복 방지: 동일 (provider, eventId) 는 최초 1건만 삽입에 성공한다.
        const { data: inserted, error: insertError } = await supabaseAdmin
          .from("payment_webhook_events")
          .insert({
            event_id: event.eventId,
            provider,
            event_type: event.eventType,
            booking_id: event.bookingId,
            status: "received",
            payload: event,
          })
          .select("id")
          .maybeSingle();

        if (insertError) {
          // 23505 = unique_violation → 이미 접수/처리된 이벤트
          if (insertError.code === "23505") {
            return Response.json({ ok: true, duplicate: true });
          }
          console.error("[payments.webhook] insert_failed");
          const info = errorInfo(insertError);
          await recordRejection({
            stage: "persist",
            code: info.code ?? "insert_failed",
            message: info.message,
            stack: info.stack,
            detail: info.detail,
            responseStatus: 500,
            eventType: event.eventType,
            bookingId: event.bookingId,
            provider,
            payload: event,
          });
          return Response.json({ ok: false, error: "insert_failed" }, { status: 500 });
        }

        const eventRowId = inserted?.id;
        if (!eventRowId) {
          console.error("[payments.webhook] insert_record_missing");
          return Response.json({ ok: false, error: "insert_failed" }, { status: 500 });
        }

        try {
          if (event.eventType === "payment.completed") {
            const { error } = await supabaseAdmin
              .from("bookings")
              .update({
                status: "confirmed" as const,
                paid_at: event.paidAt ?? new Date().toISOString(),
              })
              .eq("id", event.bookingId)
              .filter("payment_environment", "eq", "live")
              .neq("status", "cancelled");
            if (error) throw error;
          } else if (event.eventType === "payment.cancelled") {
            const { error } = await supabaseAdmin
              .from("bookings")
              .update({ status: "cancelled" as const, cancelled_at: new Date().toISOString() })
              .eq("id", event.bookingId)
              .filter("payment_environment", "eq", "live");
            if (error) throw error;
          }
          // payment.failed 는 예약을 pending_payment 로 유지한다.

          if (eventRowId) {
            const { error } = await supabaseAdmin
              .from("payment_webhook_events")
              .update({
                status: "processed",
                processed_at: new Date().toISOString(),
                response_status: 200,
                duration_ms: Date.now() - startedAt,
              })
              .eq("id", eventRowId);
            if (error) throw error;
          }
        } catch (err) {
          console.error("[payments.webhook] processing_failed");
          const info = errorInfo(err);
          if (eventRowId) {
            const { error } = await supabaseAdmin
              .from("payment_webhook_events")
              .update({
                status: "failed",
                error_message: info.message,
                error_code: info.code,
                error_stack: info.stack,
                error_detail: info.detail,
                failure_stage: "processing",
                response_status: 500,
                duration_ms: Date.now() - startedAt,
                processed_at: new Date().toISOString(),
              })
              .eq("id", eventRowId);
            if (error) console.error("[payments.webhook] failure_record_failed");
          }
          return Response.json({ ok: false, error: "processing_failed" }, { status: 500 });
        }

        return Response.json({ ok: true, duplicate: false });
      },
    },
  },
});
