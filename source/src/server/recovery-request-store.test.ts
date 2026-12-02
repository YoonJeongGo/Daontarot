import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  createPostgresRecoveryStore,
  recoveryBinding,
  unavailableRecoveryStore,
} from "./recovery-request-store";

const key = "19".repeat(32),
  owner = "10000000-0000-4000-8000-000000000001";
describe("signed recovery durable store adapter (mock RPC, no database)", () => {
  it("signs the exact envelope with a fresh nonce and only blinded bindings", async () => {
    const rpc = vi
      .fn()
      .mockResolvedValue({ data: { status: "created", state: "disabled" }, error: null });
    const store = createPostgresRecoveryStore({ rpc }, key);
    const payload = {
      requestId: owner,
      browserHash: recoveryBinding(key, "browser", "synthetic-browser"),
      addressHash: recoveryBinding(key, "address", "synthetic@example.invalid"),
      enabled: false,
    };
    await store.call("begin", owner, payload);
    await store.call("begin", owner, payload);
    const first = rpc.mock.calls[0][1],
      second = rpc.mock.calls[1][1];
    expect(rpc.mock.calls[0][0]).toBe("recovery_ledger_gateway");
    expect(first._signature).toBe(
      createHmac("sha256", Buffer.from(key, "hex")).update(first._envelope).digest("hex"),
    );
    expect(JSON.parse(first._envelope)).toMatchObject({
      version: "recovery-local-v2",
      operation: "begin",
      instance: owner,
      payload,
    });
    expect(JSON.parse(first._envelope).nonce).not.toBe(JSON.parse(second._envelope).nonce);
    expect(first._envelope).not.toContain("synthetic@example.invalid");
    expect(first._envelope).not.toContain("synthetic-browser");
    expect(first._envelope).not.toContain(key);
  });
  it("domain-separates identities and does not silently use an unkeyed hash", () => {
    expect(recoveryBinding(key, "address", "same")).not.toBe(
      recoveryBinding(key, "subject", "same"),
    );
    expect(() => recoveryBinding("", "address", "same")).toThrow("RECOVERY_STORE_UNAVAILABLE");
  });
  it.each([
    { data: null, error: { message: "private database text" } },
    { data: { status: "invented" }, error: null },
    { data: { status: "state", state: "invented" }, error: null },
  ])("fails closed without exposing RPC error details", async (result) => {
    const rpc = vi.fn().mockResolvedValue(result);
    await expect(
      createPostgresRecoveryStore({ rpc }, key).call("heartbeat", owner, {}),
    ).rejects.toThrow("RECOVERY_STORE_UNAVAILABLE");
  });
  it("never offers a memory store when persistence is unavailable", async () => {
    await expect(unavailableRecoveryStore().call("heartbeat", owner, {})).rejects.toThrow(
      "RECOVERY_STORE_UNAVAILABLE",
    );
  });
  it("strips unexpected response fields and normalizes transport exceptions", async () => {
    const rpc = vi
      .fn()
      .mockResolvedValueOnce({
        data: { status: "state", state: "invalid", rawIdentity: "must-not-cross-store" },
        error: null,
      })
      .mockRejectedValueOnce(Error("private transport context"));
    const store = createPostgresRecoveryStore({ rpc }, key);
    expect(await store.call("status", owner, {})).not.toHaveProperty("rawIdentity");
    await expect(store.call("heartbeat", owner, {})).rejects.toThrow("RECOVERY_STORE_UNAVAILABLE");
  });
});
