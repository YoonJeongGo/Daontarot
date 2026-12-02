import { createHmac, randomUUID } from "node:crypto";
import { recoveryTrialPolicy } from "@/lib/recovery-request";

export type RecoveryDurableState =
  | "requesting"
  | "accepted"
  | "disabled"
  | "request_failed"
  | "request_unknown"
  | "exchanging"
  | "ready"
  | "changing"
  | "complete"
  | "expired"
  | "invalid"
  | "restart_invalid"
  | "change_unknown";
export type RecoveryStoreReply = {
  status:
    | "created"
    | "existing"
    | "invalid"
    | "limited"
    | "state"
    | "foreign_owner"
    | "conflict"
    | "claimed"
    | "authorized"
    | "updated"
    | "ok";
  state?: RecoveryDurableState;
  result?: "accepted" | "disabled" | "failed" | null;
  owned?: boolean;
  expiresAt?: string;
};
export type RecoveryStoreOperation =
  | "begin"
  | "finish_request"
  | "status"
  | "claim_exchange"
  | "finish_exchange"
  | "claim_change"
  | "authorize_change"
  | "finish_change"
  | "heartbeat";
export type RecoveryStore = {
  call: (
    operation: RecoveryStoreOperation,
    instance: string,
    payload: Record<string, unknown>,
  ) => Promise<RecoveryStoreReply>;
};
type Rpc = {
  rpc: (
    name: string,
    args: Record<string, unknown>,
  ) => PromiseLike<{ data: unknown; error: unknown }>;
};
const states: RecoveryDurableState[] = [
  "requesting",
  "accepted",
  "disabled",
  "request_failed",
  "request_unknown",
  "exchanging",
  "ready",
  "changing",
  "complete",
  "expired",
  "invalid",
  "restart_invalid",
  "change_unknown",
];
const statuses: RecoveryStoreReply["status"][] = [
  "created",
  "existing",
  "invalid",
  "limited",
  "state",
  "foreign_owner",
  "conflict",
  "claimed",
  "authorized",
  "updated",
  "ok",
];
export function recoveryBinding(
  keyHex: string,
  purpose: "browser" | "address" | "subject",
  value: string,
) {
  if (!/^[0-9a-f]{64}$/.test(keyHex)) throw Error("RECOVERY_STORE_UNAVAILABLE");
  return createHmac("sha256", Buffer.from(keyHex, "hex"))
    .update(`daon-recovery-v2:${purpose}\0${value}`)
    .digest("hex");
}
export function createPostgresRecoveryStore(client: Rpc, keyHex: string): RecoveryStore {
  if (!/^[0-9a-f]{64}$/.test(keyHex)) throw Error("RECOVERY_STORE_UNAVAILABLE");
  return {
    async call(operation, instance, payload) {
      const envelope = JSON.stringify({
        version: recoveryTrialPolicy.version,
        operation,
        nonce: randomUUID(),
        issuedAt: new Date().toISOString(),
        instance,
        payload,
      });
      const signature = createHmac("sha256", Buffer.from(keyHex, "hex"))
        .update(envelope)
        .digest("hex");
      let response: { data: unknown; error: unknown };
      try {
        response = await client.rpc("recovery_ledger_gateway", {
          _envelope: envelope,
          _signature: signature,
        });
      } catch {
        throw Error("RECOVERY_STORE_UNAVAILABLE");
      }
      const { data, error } = response;
      if (error || !data || typeof data !== "object") throw Error("RECOVERY_STORE_UNAVAILABLE");
      const result = data as RecoveryStoreReply;
      if (
        !statuses.includes(result.status) ||
        (result.state !== undefined && !states.includes(result.state))
      )
        throw Error("RECOVERY_STORE_UNAVAILABLE");
      if (
        (result.owned !== undefined && typeof result.owned !== "boolean") ||
        (result.result !== undefined &&
          result.result !== null &&
          !["accepted", "failed", "disabled"].includes(result.result)) ||
        (result.expiresAt !== undefined &&
          (typeof result.expiresAt !== "string" || !Number.isFinite(Date.parse(result.expiresAt))))
      )
        throw Error("RECOVERY_STORE_UNAVAILABLE");
      return {
        status: result.status,
        state: result.state,
        result: result.result,
        owned: result.owned,
        expiresAt: result.expiresAt,
      };
    },
  };
}
export function unavailableRecoveryStore(): RecoveryStore {
  return {
    call: async () => {
      throw Error("RECOVERY_STORE_UNAVAILABLE");
    },
  };
}
