// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ runtime: vi.fn(), receive: vi.fn() }));
vi.mock("@tanstack/react-router", () => ({ createFileRoute: () => (options: unknown) => options }));
vi.mock("@/server/payment-sandbox-runtime", () => ({ sandboxRuntime: mocks.runtime }));
vi.mock("@/server/payment-sandbox-core", () => ({ receiveDepositCallback: mocks.receive }));
import { handleTossTestWebhook } from "@/routes/api/public/payments.toss-test";
const url = "https://sandbox.example.invalid/api/public/payments/toss-test";
const request = (body: string, target = url) => new Request(target, { method: "POST", body });
beforeEach(() => {
  mocks.runtime.mockReset().mockResolvedValue({
    config: { environment: "provider_test", webhookUrl: url },
    store: {},
    provider: {},
  });
  mocks.receive.mockReset().mockResolvedValue({ accepted: true, durable: true });
});
describe("Toss test webhook boundary (runtime and provider mocked)", () => {
  it("acknowledges only after durable processing promise resolves and never returns payload secret", async () => {
    let release!: () => void;
    mocks.receive.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    let settled = false;
    const pending = handleTossTestWebhook(request('{"secret":"synthetic-private"}')).then(
      (response) => {
        settled = true;
        return response;
      },
    );
    await vi.waitFor(() => expect(mocks.receive).toHaveBeenCalledOnce());
    expect(settled).toBe(false);
    release();
    const response = await pending;
    expect(response.status).toBe(200);
    expect(await response.text()).not.toContain("synthetic-private");
  });
  it("storage/verification failure returns non-success without raw exception disclosure", async () => {
    mocks.receive.mockRejectedValue(new Error("synthetic-secret in internal diagnostic"));
    const response = await handleTossTestWebhook(request("{}"));
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain("synthetic-secret");
  });
  it("refuses simulation runtime and an unapproved callback origin", async () => {
    expect(
      (
        await handleTossTestWebhook(
          request("{}", "https://other.example.invalid/api/public/payments/toss-test"),
        )
      ).status,
    ).toBe(403);
    mocks.runtime.mockResolvedValue({
      config: { environment: "simulation" },
      store: {},
      provider: {},
    });
    expect((await handleTossTestWebhook(request("{}"))).status).toBe(403);
    expect(mocks.receive).not.toHaveBeenCalled();
  });
  it("caps streamed bytes even when content-length is absent", async () => {
    expect((await handleTossTestWebhook(request("가".repeat(6000)))).status).toBe(413);
    expect(mocks.runtime).not.toHaveBeenCalled();
  });
});
