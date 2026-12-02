import { createFileRoute } from "@tanstack/react-router";

export async function handleSandboxReconcile(request: Request) {
  const { digest, verifySecret, recoverSandboxQueue } =
    await import("@/server/payment-sandbox-core");
  const token = process.env.PAYMENT_SANDBOX_WORKER_TOKEN;
  const bearer = request.headers.get("authorization")?.replace(/^Bearer /, "");
  if (!token || token.length < 32 || !verifySecret(bearer, digest(token)))
    return Response.json({ error: "unauthorized" }, { status: 401 });
  try {
    const { sandboxRuntime } = await import("@/server/payment-sandbox-runtime");
    const { store, provider } = await sandboxRuntime();
    return Response.json(await recoverSandboxQueue(store, provider));
  } catch {
    return Response.json({ error: "sandbox_worker_unavailable" }, { status: 503 });
  }
}
export const Route = createFileRoute("/api/internal/payments/sandbox-reconcile")({
  server: { handlers: { POST: ({ request }) => handleSandboxReconcile(request) } },
});
