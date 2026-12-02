import { beforeEach, describe, expect, it, vi } from "vitest";
import { createRecoveryLedger, type RecoveryProvider } from "./recovery-request-core";
import { recoveryTrialPolicy } from "@/lib/recovery-request";
import { recoveryStoreFixture } from "@/test/recovery-store-fixture";
import { unavailableRecoveryStore, type RecoveryStore } from "./recovery-request-store";

let at: number;
const origin = "http://127.0.0.1:8080/api/public/auth/recovery/callback";
const email = "synthetic@example.invalid";
let provider: RecoveryProvider;
let fixture: ReturnType<typeof recoveryStoreFixture>;
const bindingKey = "10".repeat(32);
beforeEach(() => {
  at = Date.parse("2026-10-31T00:00:00Z");
  fixture = recoveryStoreFixture(() => at);
  provider = {
    request: vi.fn().mockResolvedValue("accepted"),
    exchange: vi.fn().mockResolvedValue({ id: "owned-synthetic", email }),
    verify: vi.fn().mockResolvedValue({ id: "owned-synthetic", email }),
    updatePassword: vi.fn().mockResolvedValue(true),
    forget: vi.fn(),
  };
});
const create = (enabled = true, store: RecoveryStore = fixture.store, instanceId = "owner-a") =>
  createRecoveryLedger({
    store,
    bindingKey,
    instanceId,
    now: () => at,
    enabled: () => enabled,
    createProvider: () => provider,
  });
describe("local recovery request ledger (mock provider only)", () => {
  it("keeps valid existing and unknown address requests uniform without an existence lookup", async () => {
    const ledger = create();
    const known = await ledger.request("1", "browser", email, origin);
    const unknown = await ledger.request("2", "browser", "unknown@example.invalid", origin);
    expect(known).toEqual(unknown);
    expect(known).toEqual({
      status: "accepted",
      delivery: "unconfirmed",
      policyVersion: "recovery-local-v2",
    });
    expect(fixture.rows.size).toBe(2);
    expect(provider.exchange).not.toHaveBeenCalled();
  });
  it("deduplicates concurrent requests before provider work and rejects ID reuse from another browser/address", async () => {
    let finish!: (result: "accepted") => void;
    vi.mocked(provider.request).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const ledger = create();
    const first = ledger.request("same", "browser", email, origin);
    const retry = ledger.request("same", "browser", email, origin);
    await Promise.resolve();
    expect(provider.request).toHaveBeenCalledTimes(1);
    finish("accepted");
    expect(await first).toEqual(await retry);
    expect((await ledger.request("same", "other-browser", email, origin)).status).toBe("invalid");
    expect((await ledger.request("same", "browser", "other@example.invalid", origin)).status).toBe(
      "invalid",
    );
    expect(provider.request).toHaveBeenCalledTimes(1);
  });
  it("reports disabled honestly and applies browser limits even when no provider is configured", async () => {
    const ledger = create(false);
    for (let n = 0; n < recoveryTrialPolicy.perBrowser; n++)
      expect(
        (await ledger.request(String(n), "browser", `u${n}@example.invalid`, origin)).status,
      ).toBe("disabled");
    expect((await ledger.request("new", "browser", email, origin)).status).toBe("limited");
    expect(provider.request).not.toHaveBeenCalled();
  });
  it("limits the same address across browsers and expires retained records without identity output", async () => {
    const ledger = create();
    for (let n = 0; n < recoveryTrialPolicy.perAddress; n++)
      await ledger.request(String(n), `browser${n}`, email, origin);
    expect((await ledger.request("extra", "browser4", email.toUpperCase(), origin)).status).toBe(
      "limited",
    );
    at += recoveryTrialPolicy.retentionMs;
    await ledger.sweep();
    expect(await ledger.status("0", "browser0")).toBe("invalid");
    expect(fixture.rows.size).toBe(0);
    expect(provider.forget).toHaveBeenCalled();
  });
  it("requires the original browser and consumes the official code once before password change", async () => {
    const ledger = create();
    await ledger.request("r", "browser", email, origin);
    expect(await ledger.consume("r", "other", "synthetic-code")).toBe("invalid");
    expect(provider.exchange).not.toHaveBeenCalled();
    expect(await ledger.consume("r", "browser", "synthetic-code")).toBe("ready");
    expect(await ledger.consume("r", "browser", "synthetic-code")).toBe("used");
    expect(await ledger.complete("r", "other", "synthetic-password")).toBe("invalid");
    expect(await ledger.complete("r", "browser", "synthetic-password")).toBe("changed");
    expect(await ledger.complete("r", "browser", "synthetic-password")).toBe("used");
    expect(provider.exchange).toHaveBeenCalledTimes(1);
    expect(provider.updatePassword).toHaveBeenCalledTimes(1);
    expect(provider.verify).toHaveBeenCalledTimes(1);
  });
  it("rejects expired requests and never exchanges their code", async () => {
    const ledger = create();
    await ledger.request("r", "browser", email, origin);
    at += recoveryTrialPolicy.requestTtlMs;
    expect(await ledger.consume("r", "browser", "synthetic-code")).toBe("expired");
    expect(provider.exchange).not.toHaveBeenCalled();
    expect(provider.forget).toHaveBeenCalled();
  });
  it("rejects a different verified email or a changed Auth subject before updateUser", async () => {
    const ledger = create();
    await ledger.request("r", "browser", email, origin);
    vi.mocked(provider.exchange).mockResolvedValueOnce({
      id: "other",
      email: "other@example.invalid",
    });
    expect(await ledger.consume("r", "browser", "code")).toBe("invalid");
    await ledger.request("r2", "browser", email, origin);
    expect(await ledger.consume("r2", "browser", "code2")).toBe("ready");
    vi.mocked(provider.verify).mockResolvedValueOnce({ id: "changed-owner", email });
    expect(await ledger.complete("r2", "browser", "password")).toBe("invalid");
    expect(provider.updatePassword).not.toHaveBeenCalled();
  });
  it("checks expiry again after delayed official identity verification", async () => {
    const ledger = create();
    await ledger.request("r", "browser", email, origin);
    await ledger.consume("r", "browser", "code");
    vi.mocked(provider.verify).mockImplementationOnce(async () => {
      at += recoveryTrialPolicy.requestTtlMs;
      return { id: "owned-synthetic", email };
    });
    expect(await ledger.complete("r", "browser", "password")).toBe("uncertain");
    expect(provider.updatePassword).not.toHaveBeenCalled();
  });
  it("does not count an adapter failure as accepted or delivered", async () => {
    vi.mocked(provider.request).mockResolvedValueOnce("failed");
    const ledger = create();
    expect((await ledger.request("r", "browser", email, origin)).status).toBe("failed");
    expect(await ledger.consume("r", "browser", "code")).toBe("invalid");
    expect(provider.forget).toHaveBeenCalled();
  });
  it("fails closed before provider work when durable storage or its dedicated binding key is absent", async () => {
    expect(
      (await create(true, unavailableRecoveryStore()).request("r", "browser", email, origin))
        .status,
    ).toBe("failed");
    const missingKey = createRecoveryLedger({
      store: fixture.store,
      bindingKey: null,
      enabled: () => true,
      createProvider: () => provider,
    });
    expect((await missingKey.request("r", "browser", email, origin)).status).toBe("failed");
    expect(provider.request).not.toHaveBeenCalled();
    expect(fixture.rows.size).toBe(0);
  });
  it("keeps admission and rate limits across different process owners without resending", async () => {
    const first = create(false),
      restarted = create(false, fixture.store, "owner-b");
    await first.request("1", "browser", email, origin);
    first.dispose();
    expect((await restarted.request("1", "browser", email, origin)).status).toBe("disabled");
    await restarted.request("2", "browser", email, origin);
    await restarted.request("3", "browser", email, origin);
    expect(
      (await create(false, fixture.store, "owner-c").request("4", "browser", email, origin)).status,
    ).toBe("limited");
    expect(fixture.rows.size).toBe(3);
    expect(provider.request).not.toHaveBeenCalled();
  });
  it("never recreates PKCE/session state on another process and retains limits after lease expiry", async () => {
    const first = create(),
      other = create(true, fixture.store, "owner-b");
    await first.request("r", "browser", email, origin);
    expect(await other.consume("r", "browser", "code")).toBe("retry");
    expect(provider.exchange).not.toHaveBeenCalled();
    expect(await first.consume("r", "browser", "code")).toBe("ready");
    first.dispose();
    at += recoveryTrialPolicy.ownerLeaseMs + 1;
    expect(await other.status("r", "browser")).toBe("invalid");
    expect(await other.complete("r", "browser", "password")).toBe("invalid");
    expect(fixture.rows.get("r")?.state).toBe("restart_invalid");
    expect(fixture.rows.size).toBe(1);
    expect(provider.updatePassword).not.toHaveBeenCalled();
  });
  it("atomically claims concurrent callbacks and password writes once", async () => {
    const ledger = create();
    await ledger.request("r", "browser", email, origin);
    expect(
      await Promise.all([
        ledger.consume("r", "browser", "code"),
        ledger.consume("r", "browser", "code"),
      ]),
    ).toEqual(["ready", "used"]);
    expect(
      await Promise.all([
        ledger.complete("r", "browser", "password"),
        ledger.complete("r", "browser", "password"),
      ]),
    ).toEqual(["changed", "used"]);
    expect(provider.exchange).toHaveBeenCalledTimes(1);
    expect(provider.updatePassword).toHaveBeenCalledTimes(1);
  });
  it("preserves the owner's sensitive state when a different browser probes status or submits", async () => {
    const ledger = create();
    await ledger.request("r", "browser", email, origin);
    await ledger.consume("r", "browser", "code");
    expect(await ledger.status("r", "other")).toBe("invalid");
    expect(await ledger.consume("r", "other", "code")).toBe("invalid");
    expect(await ledger.complete("r", "other", "password")).toBe("invalid");
    expect(provider.forget).not.toHaveBeenCalled();
    expect(await ledger.complete("r", "browser", "password")).toBe("changed");
  });
  it("keeps an interrupted password write indeterminate and never retries it from a new owner", async () => {
    let release!: (changed: boolean) => void;
    vi.mocked(provider.updatePassword).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const first = create(),
      other = create(true, fixture.store, "owner-b");
    await first.request("r", "browser", email, origin);
    await first.consume("r", "browser", "code");
    const changing = first.complete("r", "browser", "password");
    await vi.waitFor(() => expect(provider.updatePassword).toHaveBeenCalledTimes(1));
    first.dispose();
    at += recoveryTrialPolicy.ownerLeaseMs + 1;
    expect(await other.status("r", "browser")).toBe("uncertain");
    expect(await other.complete("r", "browser", "password")).toBe("uncertain");
    release(true);
    expect(await changing).toBe("uncertain");
    expect(provider.updatePassword).toHaveBeenCalledTimes(1);
    expect(fixture.rows.get("r")?.state).toBe("change_unknown");
  });
  it("discards sensitive state on heartbeat failure and never falls back to memory-only completion", async () => {
    let unavailable = false;
    const store: RecoveryStore = {
      call: (...args) =>
        unavailable ? Promise.reject(Error("database unavailable")) : fixture.store.call(...args),
    };
    const ledger = create(true, store);
    await ledger.request("r", "browser", email, origin);
    await ledger.consume("r", "browser", "code");
    unavailable = true;
    await ledger.sweep();
    expect(provider.forget).toHaveBeenCalled();
    expect(await ledger.complete("r", "browser", "password")).toBe("invalid");
    unavailable = false;
    expect(await ledger.complete("r", "browser", "password")).toBe("invalid");
    expect(provider.updatePassword).not.toHaveBeenCalled();
  });
});
