// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { sendCleanupAlertViaResend } from "./cleanup-alert-mail";

const payload = {
  from: "synthetic@example.invalid",
  to: ["recipient@example.invalid"],
  subject: "synthetic",
  html: "<p>synthetic</p>",
  apiKey: "synthetic-key",
  idempotencyKey: "cleanup-alert/synthetic-id",
};
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
describe("cleanup email HTTP transport (fetch mock only)", () => {
  it("uses a stable idempotency header and sends no provider body into errors", async () => {
    const readBody = vi.fn(async () => "private@example.invalid SECRET");
    const fetchMock = vi.fn(async () => ({ ok: false, status: 429, text: readBody }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await sendCleanupAlertViaResend(payload)).toEqual({
      ok: false,
      error: "email_http_429",
    });
    expect(readBody).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.resend.com/emails",
      expect.objectContaining({
        headers: expect.objectContaining({ "Idempotency-Key": payload.idempotencyKey }),
        signal: expect.any(AbortSignal),
      }),
    );
  });
  it("aborts an unresponsive provider after 30 seconds without exposing thrown details", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, options: RequestInit) =>
          new Promise((_resolve, reject) =>
            options.signal?.addEventListener("abort", () =>
              reject(new Error("SECRET private@example.invalid")),
            ),
          ),
      ),
    );
    const result = sendCleanupAlertViaResend(payload);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await result).toEqual({ ok: false, error: "email_timeout" });
    expect(vi.getTimerCount()).toBe(0);
  });
  it("reports network failure as a fixed code", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("private@example.invalid SECRET");
      }),
    );
    expect(await sendCleanupAlertViaResend(payload)).toEqual({
      ok: false,
      error: "email_network_error",
    });
  });
});
