// @vitest-environment node
import { beforeAll, beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { createHmac } from "node:crypto";

type Handler = (context: { request: Request }) => Promise<Response>;
const fake = vi.hoisted(() => ({
  handler: undefined as Handler | undefined,
  records: [] as Record<string, unknown>[],
  insertError: null as null | { code: string; message: string; details: string },
  updateError: null as null | { message: string },
  environment: "live",
}));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: { server: { handlers: { POST: Handler } } }) => {
    fake.handler = options.server.handlers.POST;
    return {};
  },
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: {
              id: "fixture",
              payment_environment: fake.environment,
              payment_route: fake.environment === "live" ? "self_report" : "simulator",
            },
            error: null,
          }),
        }),
      }),
      insert: (row: Record<string, unknown>) => {
        fake.records.push(row);
        return {
          select: () => ({
            maybeSingle: async () => ({
              data: fake.insertError ? null : { id: "event-row" },
              error: fake.insertError,
            }),
          }),
        };
      },
      update: (row: Record<string, unknown>) => {
        fake.records.push(row);
        return { eq: async () => ({ error: fake.updateError }) };
      },
    }),
  },
}));
beforeAll(async () => {
  await import("@/routes/api/public/payments.webhook");
});
beforeEach(() => {
  fake.records.length = 0;
  fake.insertError = null;
  fake.updateError = null;
  fake.environment = "live";
  vi.stubEnv("PAYMENT_WEBHOOK_SECRET", "synthetic-webhook-fixture");
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
async function post(body: string) {
  const timestamp = String(Date.now());
  const signature = createHmac("sha256", "synthetic-webhook-fixture")
    .update(`${timestamp}.${body}`)
    .digest("hex");
  return fake.handler!({
    request: new Request("http://localhost/api/public/payments/webhook", {
      method: "POST",
      body,
      headers: { "x-webhook-signature": signature, "x-webhook-timestamp": timestamp },
    }),
  });
}
const valid = JSON.stringify({
  eventId: "synthetic-event",
  eventType: "payment.failed",
  bookingId: "40000000-0000-4000-8000-000000000001",
});
function expectRedacted() {
  expect(
    JSON.stringify({ records: fake.records, logs: vi.mocked(console.error).mock.calls }),
  ).not.toMatch(/SECRET|private@example/);
}
describe("payment webhook failure telemetry", () => {
  it("cannot use the legacy HMAC protocol to process sandbox orders", async () => {
    fake.environment = "simulation";
    expect((await post(valid)).status).toBe(409);
    expect(fake.records).toHaveLength(0);
  });
  it("does not persist a malformed JSON body via parser errors", async () => {
    expect((await post('{"private@example.invalid SECRET')).status).toBe(400);
    expectRedacted();
  });
  it("does not store rejected payload fields or raw validation issues", async () => {
    expect((await post(JSON.stringify({ email: "private@example.invalid SECRET" }))).status).toBe(
      400,
    );
    expectRedacted();
  });
  it("uses bounded codes instead of DB messages/details/stacks", async () => {
    fake.insertError = {
      code: "23514",
      message: "private@example.invalid SECRET",
      details: "SECRET",
    };
    expect((await post(valid)).status).toBe(500);
    expectRedacted();
  });
  it("does not acknowledge processing when the completion record fails", async () => {
    fake.updateError = { message: "private@example.invalid SECRET" };
    expect((await post(valid)).status).toBe(500);
    expectRedacted();
  });
});
