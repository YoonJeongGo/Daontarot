// CLI test worker only: real signed local ledger RPC, explicitly MOCK recovery provider.
// Never imports the official Auth provider and never calls Auth/mail/password endpoints.
import path from "node:path";
import { createServer } from "vite";
import { createClient } from "@supabase/supabase-js";
import { app, readPrivateJson, validateTarget, ensure } from "./isolated-harness.mjs";

let vite;
try {
  ensure(!!process.send && process.argv.length === 3, "IPC_TEST_WORKER_REQUIRED");
  const config = readPrivateJson(process.argv[2]),
    target = readPrivateJson(config.targetFile);
  validateTarget(target);
  ensure(
    config.recoveryDurableWriteApproved === true &&
      config.syntheticOnly === true &&
      config.allowLocalWrites === true,
    "RECOVERY_FIXTURE_APPROVAL_REQUIRED",
  );
  const keys = readPrivateJson(config.accountsFile);
  ensure(
    keys.projectId === target.projectId &&
      keys.supabaseUrl === target.apiUrl &&
      keys.syntheticSeedOnly === true,
    "RECOVERY_TARGET_MISMATCH",
  );
  const boundary = readPrivateJson(config.recoverySigningKeyFile);
  ensure(
    boundary.schemaVersion === 1 &&
      boundary.scope === "local-auth-boundary-v1" &&
      boundary.syntheticOnly === true &&
      boundary.projectId === target.projectId &&
      boundary.apiUrl === target.apiUrl &&
      boundary.appOrigin === target.appOrigin,
    "PRIVATE_RECOVERY_KEY_TARGET_REQUIRED",
  );
  const bindingKey = boundary.recoveryKeyHex;
  ensure(
    typeof bindingKey === "string" &&
      /^[0-9a-f]{64}$/.test(bindingKey) &&
      bindingKey !== boundary.naverKeyHex,
    "RECOVERY_KEY_FORMAT_REQUIRED",
  );
  if (keys.publishableKey.startsWith("eyJ"))
    ensure(
      JSON.parse(Buffer.from(keys.publishableKey.split(".")[1], "base64url")).role === "anon",
      "ANON_KEY_REQUIRED",
    );
  else ensure(keys.publishableKey.startsWith("sb_publishable_"), "ANON_KEY_REQUIRED");
  vite = await createServer({
    configFile: false,
    root: app,
    logLevel: "silent",
    resolve: { alias: { "@": path.join(app, "src") } },
    server: { middlewareMode: true, hmr: false },
    appType: "custom",
  });
  const { createRecoveryLedger } = await vite.ssrLoadModule("/src/server/recovery-request-core.ts");
  const { createPostgresRecoveryStore } = await vite.ssrLoadModule(
    "/src/server/recovery-request-store.ts",
  );
  const metrics = {
    ledgerRpcCalls: 0,
    created: 0,
    mockRequests: 0,
    mockExchanges: 0,
    mockPasswordUpdates: 0,
    actualAuthRequests: 0,
    actualEmails: 0,
    actualPasswordChanges: 0,
  };
  const client = createClient(target.apiUrl, keys.publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch(input, init) {
        const url = new URL(typeof input === "string" ? input : (input.url ?? input.href));
        ensure(
          url.origin === target.apiUrl && url.pathname === "/rest/v1/rpc/recovery_ledger_gateway",
          "ONLY_LEDGER_RPC_ALLOWED",
        );
        metrics.ledgerRpcCalls++;
        return fetch(input, { ...init, redirect: "error", signal: AbortSignal.timeout(5000) });
      },
    },
  });
  const rawStore = createPostgresRecoveryStore(client, bindingKey);
  const store = {
    async call(...args) {
      const result = await rawStore.call(...args);
      if (result.status === "created") metrics.created++;
      return result;
    },
  };
  let enabled = true,
    hangNextWrite = false;
  const ledger = createRecoveryLedger({
    store,
    bindingKey,
    enabled: () => enabled,
    createProvider() {
      let email,
        forgotten = false;
      return {
        async request(value) {
          metrics.mockRequests++;
          email = value;
          return "accepted";
        },
        async exchange() {
          metrics.mockExchanges++;
          return forgotten ? null : { id: "synthetic-driver-subject", email };
        },
        async verify() {
          return forgotten ? null : { id: "synthetic-driver-subject", email };
        },
        async updatePassword() {
          metrics.mockPasswordUpdates++;
          if (hangNextWrite) {
            process.send({ event: "mock-write-entered", metrics });
            return new Promise(() => {});
          }
          return !forgotten;
        },
        forget() {
          forgotten = true;
        },
      };
    },
  });
  const timer = setInterval(() => {
    void ledger.sweep();
  }, 5000);
  process.on("message", async (message) => {
    try {
      let result;
      const { command, payload = {} } = message;
      if (command === "request") {
        enabled = payload.enabled !== false;
        result = await ledger.request(
          payload.id,
          payload.browser,
          payload.email,
          target.appOrigin + "/api/public/auth/recovery/callback",
        );
      } else if (command === "status") result = await ledger.status(payload.id, payload.browser);
      else if (command === "consume")
        result = await ledger.consume(payload.id, payload.browser, "synthetic-mock-code");
      else if (command === "complete")
        result = await ledger.complete(payload.id, payload.browser, "synthetic-mock-password");
      else if (command === "hang-next-write") {
        hangNextWrite = true;
        result = "armed";
      } else if (command === "metrics") result = metrics;
      else if (command === "close") {
        clearInterval(timer);
        ledger.dispose();
        await vite.close();
        process.send({ id: message.id, result: "closed", metrics });
        process.disconnect();
        return;
      } else throw Error("WORKER_COMMAND_DENIED");
      process.send({ id: message.id, result, metrics });
    } catch {
      process.send({ id: message.id, error: "RECOVERY_DRIVER_OPERATION_FAILED", metrics });
    }
  });
  process.send({ event: "ready", metrics });
} catch {
  await vite?.close();
  process.send?.({ event: "blocked", reason: "RECOVERY_WORKER_CONFIGURATION_OR_LOAD_FAILED" });
  process.exitCode = 1;
  process.disconnect?.();
}
