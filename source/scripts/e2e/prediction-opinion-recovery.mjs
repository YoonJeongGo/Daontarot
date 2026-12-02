import fs from "node:fs";
import path from "node:path";
import { digest, readPrivateJson } from "./isolated-harness.mjs";

// A sidecar records the exact failed driver attempt. It does not rewrite the
// original four-post plan, delete the fifth row, or turn that attempt into PASS.
export function readOpinionRecovery(h, plan, state) {
  if (!h.config.predictionOpinionRecoveryFile) return null;
  const recovery = readPrivateJson(h.config.predictionOpinionRecoveryFile);
  h.ensure(
    recovery.schemaVersion === 1 &&
      recovery.syntheticOnly === true &&
      recovery.projectId === h.target.projectId &&
      recovery.expectedSystemIdentifier === h.target.expectedSystemIdentifier &&
      recovery.originalPlanSha256 === digest(plan) &&
      recovery.originalBoundaryPostId === plan.posts.boundary &&
      recovery.originalWaitedRequestId === state.requestIds["boundary-waited"] &&
      recovery.maximumPreservedExtraRows === 1 &&
      recovery.maximumNewPosts === 1 &&
      recovery.maximumNewOpinionRows === 1 &&
      recovery.boundarySeconds === 8 &&
      /^[0-9a-f]{8}-[0-9a-f-]{27}$/.test(recovery.newPostId) &&
      !Object.values(plan.posts).includes(recovery.newPostId) &&
      state.created === true,
    "OPINION_RECOVERY_SCOPE_REQUIRED",
  );
  const receiptFile = path.join(
    path.dirname(h.config.predictionOpinionRecoveryFile),
    recovery.firstFailedReceipt.file,
  );
  h.ensure(
    path.basename(recovery.firstFailedReceipt.file) === recovery.firstFailedReceipt.file &&
      digest(fs.readFileSync(receiptFile)) === recovery.firstFailedReceipt.sha256,
    "OPINION_FIRST_FAILURE_RECEIPT_PIN_REQUIRED",
  );
  const receipt = readPrivateJson(receiptFile);
  h.ensure(
    receipt.status === "FAIL" &&
      receipt.checks.some(
        (check) =>
          check.name === "opinion_actual_before_deadline_success_and_lock_wait_expiry_recheck" &&
          check.status === "FAIL" &&
          check.code === "OPINION_REAL_ROW_LOCK_WAIT_REQUIRED",
      ),
    "OPINION_FIRST_FAILURE_MUST_REMAIN_FAILED",
  );
  return recovery;
}

export async function verifyPreservedBoundaryWrite(h, plan, state, recovery) {
  const expectedPayload = [plan.posts.boundary, "different", false, "trial-20261030-v1", 0];
  const rows = await h.handle.sql`
    SELECT r.operation,r.payload,r.response,r.created_at::text request_created_at,
      o.id,o.post_id,o.actor_id,o.choice,o.options_version,o.revision,o.cancelled,o.hidden,
      o.created_at::text opinion_created_at,w.closes_at::text closes_at,
      (o.created_at<w.closes_at) committed_row_created_before_deadline,
      (SELECT count(*)::int FROM private.intent_opinion_audit a WHERE a.opinion_id=o.id) audit_count,
      (SELECT count(*)::int FROM private.intent_opinion_audit a WHERE a.opinion_id=o.id AND a.actor_id=o.actor_id AND a.action='create' AND a.next_choice=o.choice AND a.previous_choice IS NULL) exact_create_audit_count
    FROM private.support_requests r
    JOIN private.intent_opinions o ON o.id=(r.response->>'id')::uuid
    JOIN private.intent_opinion_windows w ON w.post_id=o.post_id
    WHERE r.actor_id=${h.actorId("customer_b")}::uuid AND r.request_id=${state.requestIds["boundary-waited"]}::uuid`;
  const row = rows[0];
  h.ensure(
    recovery &&
      rows.length === 1 &&
      row.operation === "intent_opinion_save" &&
      JSON.stringify(row.payload) === JSON.stringify(expectedPayload) &&
      row.post_id === plan.posts.boundary &&
      row.actor_id === h.actorId("customer_b") &&
      row.choice === "different" &&
      row.options_version === "trial-20261030-v1" &&
      row.revision === 1 &&
      row.cancelled === false &&
      row.hidden === false &&
      row.response.id === row.id &&
      row.response.revision === 1 &&
      row.committed_row_created_before_deadline &&
      row.audit_count === 1 &&
      row.exact_create_audit_count === 1,
    "OPINION_PRESERVED_FIFTH_ROW_EXACT_REQUEST_PROOF_REQUIRED",
  );
  return {
    id: row.id,
    evidence: {
      firstFailedReceipt: recovery.firstFailedReceipt,
      originalPlanUnchanged: true,
      retainedExtraRows: 1,
      actorRequestPayloadResponseAndSingleCreateAuditMatched: true,
      rowCreatedBeforeOriginalDeadline: true,
      originalFailureStillFailed: true,
      originalLockBoundaryAcceptance: "NOT_ESTABLISHED_BY_FAILED_ATTEMPT",
      currentAction: "READ_ONLY_EXACT_OWNED_LEDGER_RECONCILIATION",
      explanation:
        "Driver released its row lock after failed observation while a real caller request was still pending. Its original request ledger contains this before-deadline write. No row was removed or window changed.",
    },
  };
}
