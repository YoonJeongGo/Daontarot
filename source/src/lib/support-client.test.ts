import { webcrypto } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { supportRequestId, clearSupportRequest } from "./support-client";
afterEach(() => {
  sessionStorage.clear();
  vi.unstubAllGlobals();
});
describe("support retry identifiers", () => {
  it("keeps lost-response retries stable without storing private body, and isolates accounts/actions", async () => {
    vi.stubGlobal("crypto", webcrypto);
    const payload = { body: "개인 문의 본문", subject: "개인 제목" };
    const first = await supportRequestId("owner-a:create", payload);
    expect(await supportRequestId("owner-a:create", payload)).toBe(first);
    expect(await supportRequestId("owner-b:create", payload)).not.toBe(first);
    expect(await supportRequestId("owner-a:message", payload)).not.toBe(first);
    expect(sessionStorage.getItem("daon:support:request:owner-a:create")).not.toContain(
      payload.body,
    );
    expect(sessionStorage.getItem("daon:support:request:owner-a:create")).not.toContain(
      payload.subject,
    );
    clearSupportRequest("owner-a:create");
    expect(await supportRequestId("owner-a:create", payload)).not.toBe(first);
  });
  it("changed payloads and corrupted tab storage get fresh valid UUIDs", async () => {
    vi.stubGlobal("crypto", webcrypto);
    const first = await supportRequestId("a:create", { body: "one" });
    expect(await supportRequestId("a:create", { body: "two" })).not.toBe(first);
    sessionStorage.setItem("daon:support:request:a:create", "bad json");
    expect(await supportRequestId("a:create", { body: "two" })).toMatch(/^[a-f0-9-]{36}$/);
  });
});
