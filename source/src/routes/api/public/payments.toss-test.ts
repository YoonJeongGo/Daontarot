import { createFileRoute } from "@tanstack/react-router";

export async function handleTossTestWebhook(request: Request): Promise<Response> {
  // Dedicated opt-in route. No legacy custom-HMAC protocol and no live handler.
  if (Number(request.headers.get("content-length") ?? 0) > 16_384)
    return Response.json({ error: "payload_too_large" }, { status: 413 });
  const reader = request.body?.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  if (reader) {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > 16_384) {
        await reader.cancel();
        return Response.json({ error: "payload_too_large" }, { status: 413 });
      }
      chunks.push(value);
    }
  }
  const text = Buffer.concat(chunks).toString("utf8");
  try {
    const { sandboxRuntime } = await import("@/server/payment-sandbox-runtime");
    const { receiveDepositCallback } = await import("@/server/payment-sandbox-core");
    const { config, store, provider } = await sandboxRuntime();
    if (
      config.environment !== "provider_test" ||
      new URL(request.url).origin !== new URL(config.webhookUrl!).origin
    )
      return Response.json({ error: "test_webhook_disabled" }, { status: 403 });
    await receiveDepositCallback(store, provider, JSON.parse(text));
    return Response.json({ accepted: true });
  } catch {
    // Persist failures also return non-2xx: a webhook is never acknowledged only
    // in memory. No raw request/provider error is logged or returned.
    return Response.json({ error: "callback_not_accepted" }, { status: 503 });
  }
}
export const Route = createFileRoute("/api/public/payments/toss-test")({
  server: { handlers: { POST: ({ request }) => handleTossTestWebhook(request) } },
});
