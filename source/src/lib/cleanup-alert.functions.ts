import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";
import type { CleanupAlertEmailInput, CleanupAlertEmailResult } from "@/lib/cleanup-alert.types";

export type { CleanupAlertEmailInput, CleanupAlertEmailResult };

function parseInput(raw: unknown): CleanupAlertEmailInput {
  const o = (raw ?? {}) as Partial<CleanupAlertEmailInput>;
  if (!z.string().uuid().safeParse(o.logId).success) throw new Error("유효한 logId가 필요합니다");
  return {
    logId: o.logId!,
    durationMs: Number(o.durationMs) || 0,
    thresholdMs: Number(o.thresholdMs) || 0,
    source: typeof o.source === "string" ? o.source : "unknown",
    deletedProcessed: Number(o.deletedProcessed) || 0,
    deletedFailed: Number(o.deletedFailed) || 0,
    processedCutoff: String(o.processedCutoff ?? ""),
    failedCutoff: String(o.failedCutoff ?? ""),
    occurredAt: String(o.occurredAt ?? new Date().toISOString()),
    ...(typeof o.dashboardUrl === "string" ? { dashboardUrl: o.dashboardUrl } : {}),
  };
}

export const sendCleanupAlertEmail = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(parseInput)
  .handler(async ({ data, context }): Promise<CleanupAlertEmailResult> => {
    const { runCleanupAlertEmail } = await import("@/server/cleanup-alert");
    const { sendCleanupAlertViaResend } = await import("@/server/cleanup-alert-mail");
    const { renderCleanupAlertEmail } = await import("@/server/email-templates/cleanup-alert");

    return runCleanupAlertEmail(context.supabase, context.userId, data, {
      apiKey: process.env["RESEND_API_KEY"],
      from: process.env["ALERT_EMAIL_FROM"] ?? "onboarding@resend.dev",
      renderEmail: (d) => renderCleanupAlertEmail(d),
      sendEmail: sendCleanupAlertViaResend,
    });
  });
