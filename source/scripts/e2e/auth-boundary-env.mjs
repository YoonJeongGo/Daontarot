// Optional server-only state-boundary keys. This cannot enable email delivery or OAuth.
export function authBoundaryEnv(execution, target, apiOrigin, mediaKey, readPrivateJson) {
  if (!execution.authBoundaryKeysFile) return {};
  const assert = (ok, code) => {
    if (!ok) throw Object.assign(Error(code), { safeCode: code });
  };
  assert(execution.authBoundaryApproval === true, "AUTH_BOUNDARY_APPROVAL_REQUIRED");
  const value = readPrivateJson(execution.authBoundaryKeysFile);
  assert(
    value.schemaVersion === 1 &&
      value.syntheticOnly === true &&
      value.scope === "local-auth-boundary-v1" &&
      value.projectId === target.projectId &&
      value.apiUrl === apiOrigin &&
      value.appOrigin === target.appOrigin,
    "AUTH_BOUNDARY_KEY_SCOPE_MISMATCH",
  );
  const recovery = value.recoveryKeyHex,
    naver = value.naverKeyHex;
  assert(
    typeof recovery === "string" &&
      /^[a-f0-9]{64}$/.test(recovery) &&
      typeof naver === "string" &&
      /^[a-f0-9]{64}$/.test(naver) &&
      recovery !== naver &&
      recovery !== mediaKey &&
      naver !== mediaKey,
    "AUTH_BOUNDARY_KEYS_MUST_BE_DISTINCT",
  );
  return {
    DAON_RECOVERY_SIGNING_KEY: recovery,
    DAON_RECOVERY_APP_ORIGIN: target.appOrigin,
    DAON_NAVER_BOUNDARY_SIGNING_KEY: naver,
    DAON_NAVER_BOUNDARY_APP_ORIGIN: target.appOrigin,
    DAON_NAVER_BOUNDARY_MODE: "isolated-disabled-provider",
  };
}
