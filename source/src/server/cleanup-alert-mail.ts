import type { CleanupAlertDeps } from "./cleanup-alert";

export const sendCleanupAlertViaResend: CleanupAlertDeps["sendEmail"] = async ({
  from,
  to,
  subject,
  html,
  apiKey,
  idempotencyKey,
}) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
      },
      body: JSON.stringify({ from, to, subject, html }),
      signal: controller.signal,
    });
    // Provider bodies can contain recipients, rejected payloads or credentials.
    // Never return, persist or log them.
    if (!response.ok) return { ok: false, error: `email_http_${response.status}` };
    return { ok: true };
  } catch {
    return {
      ok: false,
      error: controller.signal.aborted ? "email_timeout" : "email_network_error",
    };
  } finally {
    clearTimeout(timer);
  }
};
