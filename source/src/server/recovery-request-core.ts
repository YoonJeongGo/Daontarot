import { randomUUID } from "node:crypto";
import {
  recoveryTrialPolicy,
  type RecoveryRequestResult,
  type RecoveryStatus,
} from "@/lib/recovery-request";
import {
  recoveryBinding,
  type RecoveryStore,
  type RecoveryStoreReply,
} from "./recovery-request-store";

export type RecoveryProvider = {
  request: (email: string, redirectTo: string) => Promise<"accepted" | "failed">;
  exchange: (code: string) => Promise<{ id: string; email: string } | null>;
  verify: () => Promise<{ id: string; email: string } | null>;
  updatePassword: (password: string) => Promise<boolean>;
  forget: () => void;
};
type Sensitive = {
  provider: RecoveryProvider;
  browserHash: string;
  addressHash: string;
  subjectHash?: string;
  expiresAt: number;
};
const reply = (status: RecoveryRequestResult["status"]): RecoveryRequestResult => ({
  status,
  delivery: "unconfirmed",
  policyVersion: recoveryTrialPolicy.version,
});
function publicStatus(row: RecoveryStoreReply): RecoveryStatus {
  if (row.state === "change_unknown") return "uncertain";
  if (row.state === "expired") return "expired";
  if (["complete", "changing", "exchanging"].includes(row.state ?? "")) return "used";
  if (
    row.status === "foreign_owner" ||
    (row.owned === false && ["accepted", "ready", "requesting"].includes(row.state ?? ""))
  )
    return "retry";
  return row.state === "ready" && row.owned !== false ? "ready" : "invalid";
}

/** The database owns limits, expiry, ownership leases and one-time state transitions.
 * Only this process holds the official SDK's verifier/session; another process never recreates it.
 * Lost owner leases invalidate request/exchange/session states, and uncertain password writes never retry. */
export function createRecoveryLedger({
  store,
  bindingKey,
  enabled,
  createProvider,
  instanceId = randomUUID(),
  now = Date.now,
}: {
  store: RecoveryStore;
  bindingKey: string | null;
  enabled: () => boolean;
  createProvider: () => RecoveryProvider;
  instanceId?: string;
  now?: () => number;
}) {
  const sensitive = new Map<string, Sensitive>();
  const pending = new Map<
    string,
    { browserHash: string; addressHash: string; promise: Promise<RecoveryRequestResult> }
  >();
  const hash = (purpose: "address" | "browser" | "subject", value: string) => {
    if (!bindingKey) throw Error("RECOVERY_STORE_UNAVAILABLE");
    return recoveryBinding(bindingKey, purpose, value);
  };
  const addressHash = (email: string) => hash("address", email.trim().toLowerCase());
  const forget = (id: string) => {
    sensitive.get(id)?.provider.forget();
    sensitive.delete(id);
  };
  const forgetBound = (id: string, browser: string) => {
    try {
      if (sensitive.get(id)?.browserHash === hash("browser", browser)) forget(id);
    } catch {
      /* no matching configured binding */
    }
  };
  const binding = (id: string, browser: string) => ({
    requestId: id,
    browserHash: hash("browser", browser),
  });
  const call = (
    operation: Parameters<RecoveryStore["call"]>[0],
    payload: Record<string, unknown>,
  ) => store.call(operation, instanceId, payload);
  const invalidateSensitive = () => {
    for (const id of sensitive.keys()) forget(id);
  };
  async function state(id: string, browser: string) {
    const row = await call("status", binding(id, browser));
    if (
      !["requesting", "accepted", "exchanging", "ready", "changing"].includes(row.state ?? "") ||
      row.owned === false
    )
      forgetBound(id, browser);
    return row;
  }
  return {
    async sweep() {
      for (const [id, local] of sensitive) if (local.expiresAt <= now()) forget(id);
      if (!sensitive.size) return;
      try {
        await call("heartbeat", {});
        for (const [id, local] of sensitive) {
          const row = await call("status", { requestId: id, browserHash: local.browserHash });
          if (
            row.owned !== true ||
            !["requesting", "accepted", "exchanging", "ready", "changing"].includes(row.state ?? "")
          )
            forget(id);
        }
      } catch {
        invalidateSensitive();
      }
    },
    async status(id: string, browser: string): Promise<RecoveryStatus> {
      try {
        const row = await state(id, browser);
        const status = publicStatus(row);
        return status === "ready" && !sensitive.has(id) ? "invalid" : status;
      } catch {
        forgetBound(id, browser);
        return "invalid";
      }
    },
    async request(
      id: string,
      browser: string,
      email: string,
      callback: string,
    ): Promise<RecoveryRequestResult> {
      let bound: { requestId: string; browserHash: string }, ah: string;
      try {
        bound = binding(id, browser);
        ah = addressHash(email);
      } catch {
        return reply("failed");
      }
      const inFlight = pending.get(id);
      if (inFlight)
        return inFlight.browserHash === bound.browserHash && inFlight.addressHash === ah
          ? inFlight.promise
          : reply("invalid");
      const promise = (async (): Promise<RecoveryRequestResult> => {
        try {
          const row = await call("begin", { ...bound, addressHash: ah, enabled: enabled() });
          if (row.status === "limited") return reply("limited");
          if (row.status === "invalid") return reply("invalid");
          if (row.status === "existing") {
            if (["expired", "restart_invalid", "invalid"].includes(row.state ?? ""))
              return reply("invalid");
            return reply(row.result ?? (row.state === "requesting" ? "accepted" : "failed"));
          }
          if (row.status !== "created") return reply("failed");
          if (row.state === "disabled") return reply("disabled");
          if (
            row.state !== "requesting" ||
            !row.expiresAt ||
            !Number.isFinite(Date.parse(row.expiresAt))
          )
            return reply("failed");
          const provider = createProvider();
          sensitive.set(id, {
            provider,
            browserHash: bound.browserHash,
            addressHash: ah,
            expiresAt: Date.parse(row.expiresAt),
          });
          const result = await provider.request(email.trim(), callback);
          const persisted = await call("finish_request", {
            ...bound,
            outcome: result === "accepted" ? "accepted" : "request_unknown",
          });
          if (
            result !== "accepted" ||
            persisted.status !== "updated" ||
            persisted.state !== "accepted"
          ) {
            forget(id);
            return reply("failed");
          }
          return reply("accepted");
        } catch {
          forget(id);
          // Never send/accept without durable admission. An unknown outcome is retained by the
          // pending durable state and its owner lease; no automatic provider retry is attempted.
          return reply("failed");
        }
      })();
      pending.set(id, { browserHash: bound.browserHash, addressHash: ah, promise });
      try {
        return await promise;
      } finally {
        pending.delete(id);
      }
    },
    async consume(id: string, browser: string, code: string): Promise<RecoveryStatus> {
      try {
        const bound = binding(id, browser),
          row = await call("claim_exchange", bound);
        if (row.status !== "claimed") {
          if (
            ["expired", "restart_invalid", "invalid", "request_unknown"].includes(row.state ?? "")
          )
            forgetBound(id, browser);
          return row.status === "conflict" && row.state === "ready" ? "used" : publicStatus(row);
        }
        const local = sensitive.get(id);
        if (!local) {
          await call("finish_exchange", { ...bound, outcome: "invalid", subjectHash: null });
          return "invalid";
        }
        const user = await local.provider.exchange(code);
        const valid = !!user?.id && addressHash(user.email) === local.addressHash;
        const subjectHash = valid ? hash("subject", user!.id) : null;
        const done = await call("finish_exchange", {
          ...bound,
          outcome: valid ? "ready" : "invalid",
          subjectHash,
        });
        if (done.status !== "updated" || done.state !== "ready" || !subjectHash) {
          forget(id);
          return publicStatus(done);
        }
        local.subjectHash = subjectHash;
        return "ready";
      } catch {
        forgetBound(id, browser);
        return "invalid";
      }
    },
    async complete(
      id: string,
      browser: string,
      password: string,
    ): Promise<"changed" | RecoveryStatus> {
      let writeStarted = false;
      let claimed = false;
      try {
        const bound = binding(id, browser),
          row = await call("claim_change", bound);
        if (row.status !== "claimed") return publicStatus(row);
        claimed = true;
        const local = sensitive.get(id);
        if (!local?.subjectHash) {
          await call("finish_change", { ...bound, outcome: "invalid" });
          return "invalid";
        }
        const user = await local.provider.verify();
        if (
          !user ||
          hash("subject", user.id) !== local.subjectHash ||
          addressHash(user.email) !== local.addressHash
        ) {
          await call("finish_change", { ...bound, outcome: "invalid" });
          return "invalid";
        }
        const authorized = await call("authorize_change", {
          ...bound,
          subjectHash: local.subjectHash,
        });
        if (authorized.status !== "authorized") return publicStatus(authorized);
        writeStarted = true;
        const changed = await local.provider.updatePassword(password);
        const finished = await call("finish_change", {
          ...bound,
          outcome: changed ? "complete" : "change_unknown",
        });
        return changed && finished.status === "updated" && finished.state === "complete"
          ? "changed"
          : "uncertain";
      } catch {
        return writeStarted ? "uncertain" : "invalid";
      } finally {
        if (claimed) forget(id);
      }
    },
    dispose() {
      invalidateSensitive();
      pending.clear();
    },
  };
}
