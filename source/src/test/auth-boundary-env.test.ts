import { describe, expect, it, vi } from "vitest";
import { authBoundaryEnv } from "../../scripts/e2e/auth-boundary-env.mjs";

const target = { projectId: "local-synthetic", appOrigin: "http://127.0.0.1:8080" };
const api = "http://127.0.0.1:55431";
const secret = () => ({
  schemaVersion: 1,
  syntheticOnly: true,
  scope: "local-auth-boundary-v1",
  projectId: target.projectId,
  apiUrl: api,
  appOrigin: target.appOrigin,
  recoveryKeyHex: "1".repeat(64),
  naverKeyHex: "2".repeat(64),
});
const config = {
  authBoundaryKeysFile: "D:/private/synthetic-key.json",
  authBoundaryApproval: true,
};
describe("optional local auth state server environment", () => {
  it("does not read keys for existing launches and fails before reading without explicit scope approval", () => {
    const read = vi.fn(secret);
    expect(authBoundaryEnv({}, target, api, undefined, read)).toEqual({});
    expect(() =>
      authBoundaryEnv({ ...config, authBoundaryApproval: false }, target, api, undefined, read),
    ).toThrow("AUTH_BOUNDARY_APPROVAL_REQUIRED");
    expect(read).not.toHaveBeenCalled();
  });
  it.each([
    { projectId: "other" },
    { apiUrl: "https://remote.invalid" },
    { appOrigin: "http://127.0.0.1:9000" },
    { syntheticOnly: false },
    { scope: "media" },
    { schemaVersion: 2 },
  ])("rejects changed provenance %j", (override) => {
    expect(() =>
      authBoundaryEnv(config, target, api, undefined, () => ({ ...secret(), ...override })),
    ).toThrow("AUTH_BOUNDARY_KEY_SCOPE_MISMATCH");
  });
  it.each([
    { recoveryKeyHex: "2".repeat(64) },
    { naverKeyHex: "invalid" },
    { recoveryKeyHex: "f".repeat(64) },
  ])("rejects malformed/reused/photo keys %j", (override) => {
    expect(() =>
      authBoundaryEnv(config, target, api, "f".repeat(64), () => ({ ...secret(), ...override })),
    ).toThrow("AUTH_BOUNDARY_KEYS_MUST_BE_DISTINCT");
  });
  it("returns only dedicated server state settings, with email delivery and external OAuth disabled", () => {
    const env = authBoundaryEnv(config, target, api, "f".repeat(64), () => ({
      ...secret(),
      DAON_RECOVERY_MODE: "isolated-sink",
      VITE_SECRET: "injected",
      NAVER_CLIENT_SECRET: "injected",
    }));
    expect(Object.keys(env).sort()).toEqual([
      "DAON_NAVER_BOUNDARY_APP_ORIGIN",
      "DAON_NAVER_BOUNDARY_MODE",
      "DAON_NAVER_BOUNDARY_SIGNING_KEY",
      "DAON_RECOVERY_APP_ORIGIN",
      "DAON_RECOVERY_SIGNING_KEY",
    ]);
    expect(env.DAON_NAVER_BOUNDARY_MODE).toBe("isolated-disabled-provider");
    expect(env.DAON_RECOVERY_SIGNING_KEY).toBe(secret().recoveryKeyHex);
    expect(env.DAON_NAVER_BOUNDARY_SIGNING_KEY).toBe(secret().naverKeyHex);
  });
});
