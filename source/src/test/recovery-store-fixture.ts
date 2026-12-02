import { recoveryTrialPolicy as policy } from "@/lib/recovery-request";
import type {
  RecoveryDurableState,
  RecoveryStore,
  RecoveryStoreReply,
} from "@/server/recovery-request-store";

/** Protocol fixture for core unit tests, not a production store or database evidence. */
export function recoveryStoreFixture(now = Date.now) {
  type Row = {
    browser: unknown;
    address: unknown;
    owner: string;
    state: RecoveryDurableState;
    subject?: unknown;
    result?: "accepted" | "failed" | "disabled";
    created: number;
    lease: number;
  };
  const rows = new Map<string, Row>();
  const active = (state: RecoveryDurableState) =>
    ["requesting", "accepted", "exchanging", "ready", "changing"].includes(state);
  const store: RecoveryStore = {
    async call(op, owner, p) {
      const at = now();
      for (const [id, r] of rows) {
        if (at - r.created >= policy.retentionMs) {
          rows.delete(id);
          continue;
        }
        if (active(r.state) && at - r.created >= policy.requestTtlMs)
          r.state = r.state === "changing" ? "change_unknown" : "expired";
        if (active(r.state) && r.lease <= at) {
          const before = r.state;
          r.state =
            before === "changing"
              ? "change_unknown"
              : before === "requesting"
                ? "request_unknown"
                : "restart_invalid";
          if (before === "requesting") r.result = "failed";
        }
      }
      if (op === "heartbeat") {
        for (const r of rows.values())
          if (r.owner === owner && active(r.state)) r.lease = at + policy.ownerLeaseMs;
        return { status: "ok" };
      }
      const id = String(p.requestId),
        r = rows.get(id);
      const state = (status: RecoveryStoreReply["status"] = "state"): RecoveryStoreReply => ({
        status,
        state: r!.state,
        result: r!.result,
        owned: r!.owner === owner,
        expiresAt: new Date(r!.created + policy.requestTtlMs).toISOString(),
      });
      if (op === "begin") {
        if (r)
          return r.browser === p.browserHash && r.address === p.addressHash
            ? state("existing")
            : { status: "invalid" };
        const recent = [...rows.values()].filter((x) => at - x.created < policy.windowMs);
        if (
          rows.size >= policy.capacity ||
          recent.length >= policy.globalLimit ||
          recent.filter((x) => x.browser === p.browserHash).length >= policy.perBrowser ||
          recent.filter((x) => x.address === p.addressHash).length >= policy.perAddress
        )
          return { status: "limited" };
        const created: Row = {
          browser: p.browserHash,
          address: p.addressHash,
          owner,
          state: p.enabled ? "requesting" : "disabled",
          result: p.enabled ? undefined : "disabled",
          created: at,
          lease: at + policy.ownerLeaseMs,
        };
        rows.set(id, created);
        return {
          status: "created",
          state: created.state,
          owned: true,
          expiresAt: new Date(at + policy.requestTtlMs).toISOString(),
        };
      }
      if (!r || r.browser !== p.browserHash) return { status: "invalid" };
      if (op === "status" || !active(r.state)) return state();
      if (r.owner !== owner) return state("foreign_owner");
      const expected = {
        finish_request: "requesting",
        claim_exchange: "accepted",
        finish_exchange: "exchanging",
        claim_change: "ready",
        authorize_change: "changing",
        finish_change: "changing",
      }[op];
      if (r.state !== expected) return state("conflict");
      if (op === "authorize_change")
        return p.subjectHash === r.subject
          ? { status: "authorized", state: "changing" }
          : state("conflict");
      r.lease = at + policy.ownerLeaseMs;
      if (op === "claim_exchange" || op === "claim_change") {
        r.state = op === "claim_exchange" ? "exchanging" : "changing";
        return state("claimed");
      }
      r.state = p.outcome as RecoveryDurableState;
      if (op === "finish_request") r.result = p.outcome === "accepted" ? "accepted" : "failed";
      if (op === "finish_exchange") r.subject = p.subjectHash;
      return state("updated");
    },
  };
  return { store, rows };
}
