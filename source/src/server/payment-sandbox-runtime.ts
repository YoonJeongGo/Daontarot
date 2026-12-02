import { createClient } from "@supabase/supabase-js";
import { SandboxError, type SandboxStore } from "./payment-sandbox-core";
import {
  readSandboxConfig,
  LocalSimulatorProvider,
  TossTestProvider,
  type SandboxConfig,
} from "./payment-sandbox-provider";

type RpcClient = {
  rpc(
    name: string,
    payload: Record<string, unknown>,
  ): PromiseLike<{ data: unknown; error: unknown }>;
};
export function rpcSandboxStore(client: RpcClient, config: SandboxConfig): SandboxStore {
  return {
    async call<T>(action: string, orderId: string | null, payload: Record<string, unknown> = {}) {
      const { data, error } = await client.rpc("payment_sandbox_backend", {
        _action: action,
        _order_id: orderId,
        _payload: {
          ...payload,
          projectRef: config.projectRef,
          environment: config.environment,
          merchantId: config.merchantId,
        },
      });
      if (error) throw new SandboxError("sandbox_storage_rejected");
      return data as T;
    },
  };
}
export async function sandboxRuntime() {
  const config = readSandboxConfig();
  const secret = process.env.PAYMENT_SANDBOX_SUPABASE_SERVICE_ROLE_KEY;
  if (!secret) throw new SandboxError("isolated_backend_key_required");
  // No reuse of the production admin singleton or production key fallback.
  const client = createClient(config.supabaseUrl, secret, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const store = rpcSandboxStore(client, config);
  await store.call("config", null);
  const provider =
    config.environment === "simulation"
      ? new LocalSimulatorProvider(store)
      : new TossTestProvider(config);
  return { config, store, provider };
}

export async function callerSandboxRpc<T>(
  client: unknown,
  name: string,
  payload: Record<string, unknown>,
): Promise<T> {
  const result = await (client as RpcClient).rpc(name, payload);
  if (result.error) throw new SandboxError("sandbox_permission_or_data_rejected");
  return result.data as T;
}
