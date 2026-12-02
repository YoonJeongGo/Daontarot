import fs from "node:fs";
import path from "node:path";
import { createHarness, digest, readPrivateJson } from "./isolated-harness.mjs";
import {
  readOpinionRecovery,
  verifyPreservedBoundaryWrite,
} from "./prediction-opinion-recovery.mjs";

export async function runOpinionBoundarySupplement(h) {
  const { ensure, ok, reject, rpc } = h;
  const plan = readPrivateJson(h.config.predictionOpinionPlanFile);
  const originalState = readPrivateJson(h.config.predictionOpinionPlanFile + ".state.json");
  const recovery = readOpinionRecovery(h, plan, originalState);
  ensure(recovery, "OPINION_RECOVERY_PLAN_REQUIRED");
  const stateFile = h.config.predictionOpinionRecoveryFile + ".state.json";
  const state = fs.existsSync(stateFile)
    ? readPrivateJson(stateFile)
    : { recoverySha256: digest(recovery), created: false, completed: false };
  ensure(state.recoverySha256 === digest(recovery), "OPINION_RECOVERY_PLAN_CHANGED");
  const store = () =>
    fs.writeFileSync(stateFile, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
  const proof = (h.proof.opinionBoundarySupplement = {
    scope:
      "One explicitly owned new short-window post; real caller request blocked across its original deadline",
    originalFailurePreserved: true,
    originalPlanUnchanged: true,
    originalRowsDeleted: 0,
    existingWindowsChanged: 0,
    timeChanges: 0,
    newAuthUsers: 0,
    maximumNewPosts: 1,
    maximumNewOpinionRows: 1,
    actualNewPostsThisRun: 0,
    actualNewOpinionsThisRun: 0,
    boundedSetupSeparatedFromNormalApplicationCreation: true,
    preservedBoundaryWrite: null,
  });
  const protectedSnapshot = async () => {
    const posts = await h.handle
      .sql`SELECT to_jsonb(p) row FROM private.intent_posts p WHERE id<>${recovery.newPostId}::uuid ORDER BY id`;
    const windows = await h.handle
      .sql`SELECT to_jsonb(w) row FROM private.intent_opinion_windows w WHERE post_id<>${recovery.newPostId}::uuid ORDER BY post_id`;
    const opinions = await h.handle
      .sql`SELECT to_jsonb(o) row FROM private.intent_opinions o WHERE post_id<>${recovery.newPostId}::uuid ORDER BY id`;
    return { posts: digest(posts), windows: digest(windows), opinions: digest(opinions) };
  };
  await h.step(
    "opinion_recovery_exact_original_failed_request_and_fifth_row",
    "customer_b",
    async () => {
      proof.preservedBoundaryWrite = (
        await verifyPreservedBoundaryWrite(h, plan, originalState, recovery)
      ).evidence;
    },
  );
  if (h.proof.checks.some((check) => check.status === "FAIL")) return proof;
  await h.step(
    "opinion_fresh_supplement_lock_wait_rechecks_real_deadline",
    "customer_a",
    async () => {
      if (state.completed) {
        const rows = await h.handle
          .sql`SELECT id,post_id,actor_id,choice FROM private.intent_opinions WHERE post_id=${recovery.newPostId}::uuid`;
        ensure(
          rows.length === 1 &&
            rows[0].id === state.acceptedOpinionId &&
            rows[0].actor_id === h.actorId("customer_a"),
          "SUPPLEMENT_COMPLETED_ROW_CHANGED",
        );
        proof.mode = "PRIOR_COMPLETED_SUPPLEMENT_READ_ONLY_REQUERY";
        proof.originalAcceptance = state.acceptance;
        return;
      }
      ensure(!state.created, "SUPPLEMENT_ALREADY_CREATED_NO_RETIME_OR_AUTOMATIC_REPLACEMENT");
      const [existing] = await h.handle
        .sql`SELECT id FROM private.intent_posts WHERE id=${recovery.newPostId}::uuid`;
      ensure(!existing, "SUPPLEMENT_NEW_FIXED_POST_ALREADY_EXISTS");
      state.originalRecords = await protectedSnapshot();
      state.firstAttemptRunId = h.runId;
      state.firstAttemptSourceFingerprint = h.proof.sourceFingerprint;
      store();
      await h.handle.sql.begin(async (tx) => {
        await tx`INSERT INTO private.intent_posts(id,kind,owner_id,counselor_id,title,body,topic,visibility,target_date,published_at,first_published_at)
        VALUES(${recovery.newPostId}::uuid,'prediction',${h.actorId("assigned_counselor")}::uuid,${h.fixture.assignedCounselorId}::uuid,${recovery.marker},'합성 의견 마감 잠금 검사 전용 전망','life','public',(clock_timestamp() AT TIME ZONE 'Asia/Seoul')::date-1,clock_timestamp()-interval '2 days',clock_timestamp()-interval '2 days')`;
        await tx`INSERT INTO private.intent_versions(post_id,revision,title,body,topic,visibility,target_date,published_at) SELECT id,revision,title,body,topic,visibility,target_date,first_published_at FROM private.intent_posts WHERE id=${recovery.newPostId}::uuid`;
        // Initial setup of this one unused new fixture only. No existing window is touched.
        await tx`UPDATE private.intent_opinion_windows SET closes_at=clock_timestamp()+interval '8 seconds' WHERE post_id=${recovery.newPostId}::uuid`;
        const [window] =
          await tx`SELECT opens_at::text,closes_at::text,options_version FROM private.intent_opinion_windows WHERE post_id=${recovery.newPostId}::uuid`;
        state.initialWindow = window;
      });
      state.created = true;
      store();
      proof.actualNewPostsThisRun = 1;
      const args = (role, choice) => ({
        _post_id: recovery.newPostId,
        _choice: choice,
        _cancel: false,
        _options_version: "trial-20261030-v1",
        _expected_revision: 0,
        _request_id: role === "customer_a" ? recovery.acceptedRequestId : recovery.waitedRequestId,
      });
      const accepted = ok(
        await rpc("customer_a", "intent_opinion_save", args("customer_a", "matched")),
        "SUPPLEMENT_BEFORE_DEADLINE_WRITE_REQUIRED",
      );
      state.acceptedOpinionId = accepted.id;
      proof.actualNewOpinionsThisRun = 1;
      store();
      let pending, pendingOutcome, transactionError;
      try {
        await h.handle.sql.begin(async (tx) => {
          await tx`SELECT id FROM private.intent_posts WHERE id=${recovery.newPostId}::uuid FOR UPDATE`;
          const [locked] =
            await tx`SELECT pg_backend_pid() holding_pid,clock_timestamp()::text locked_at,closes_at::text closes_at,clock_timestamp()<closes_at before_deadline FROM private.intent_opinion_windows WHERE post_id=${recovery.newPostId}::uuid`;
          ensure(locked.before_deadline, "SUPPLEMENT_LOCK_MUST_START_BEFORE_ORIGINAL_DEADLINE");
          state.locked = locked;
          store();
          // Attach both fulfillment/rejection handlers immediately and always join
          // the request after the lock transaction exits, including driver errors.
          pending = rpc("customer_b", "intent_opinion_save", args("customer_b", "different")).then(
            (value) => ({ value }),
            (error) => ({ errorCode: error.safeCode ?? "SUPPLEMENT_REQUEST_TRANSPORT_FAILED" }),
          );
          let waiter;
          for (let attempt = 0; attempt < 40; attempt++) {
            // PostgreSQL caches activity statistics in a transaction. Clearing this
            // local observation snapshot does not reset counters or mutate data.
            await tx`SELECT pg_stat_clear_snapshot()`;
            const rows =
              await tx`SELECT a.pid,clock_timestamp()::text observed_at,pg_blocking_pids(a.pid) blocking_pids
            FROM pg_stat_activity a WHERE a.datname=current_database() AND a.wait_event_type='Lock'
            AND a.query LIKE '%intent_opinion_save%' AND ${locked.holding_pid}::integer=ANY(pg_blocking_pids(a.pid)) AND a.pid<>pg_backend_pid()`;
            if (rows.length === 1) {
              waiter = rows[0];
              break;
            }
            await tx`SELECT pg_sleep(0.05)`;
          }
          ensure(waiter, "SUPPLEMENT_EXACT_HOLDING_PID_ROW_WAIT_REQUIRED");
          const [timing] =
            await tx`SELECT extract(epoch FROM closes_at-clock_timestamp())::float8 remaining FROM private.intent_opinion_windows WHERE post_id=${recovery.newPostId}::uuid`;
          ensure(
            timing.remaining <= 8 && timing.remaining > -1,
            "SUPPLEMENT_BOUNDED_REAL_WAIT_REQUIRED",
          );
          if (timing.remaining > 0) await tx`SELECT pg_sleep(${timing.remaining + 0.05})`;
          const [released] =
            await tx`SELECT clock_timestamp()::text release_observed_at,clock_timestamp()>=closes_at after_deadline FROM private.intent_opinion_windows WHERE post_id=${recovery.newPostId}::uuid`;
          ensure(released.after_deadline, "SUPPLEMENT_RELEASE_AFTER_ORIGINAL_DEADLINE_REQUIRED");
          state.waiter = waiter;
          state.released = released;
          store();
        });
      } catch (error) {
        transactionError = error;
      } finally {
        if (pending) {
          pendingOutcome = await pending;
          state.pendingOutcome = pendingOutcome;
          store();
        }
      }
      if (transactionError) throw transactionError;
      ensure(pendingOutcome?.value, pendingOutcome?.errorCode ?? "SUPPLEMENT_REQUEST_NOT_JOINED");
      reject(pendingOutcome.value, "SUPPLEMENT_LATE_WAITED_MUTATION_MUST_FAIL");
      ensure(
        JSON.stringify(pendingOutcome.value.data).includes("OPINION_CLOSED"),
        "SUPPLEMENT_ACTUAL_DEADLINE_ERROR_REQUIRED",
      );
      const after = ok(
        await rpc("customer_b", "intent_opinion_get", { _post_id: recovery.newPostId }),
        "SUPPLEMENT_FINAL_READ_REQUIRED",
      );
      ensure(
        after.phase === "closed" && after.total === 1 && after.own === null,
        "SUPPLEMENT_NO_SECOND_OPINION_ROW",
      );
      const [requestCount] = await h.handle
        .sql`SELECT count(*)::int total FROM private.support_requests WHERE actor_id=${h.actorId("customer_b")}::uuid AND request_id=${recovery.waitedRequestId}::uuid`;
      ensure(requestCount.total === 0, "SUPPLEMENT_DENIED_REQUEST_MUST_NOT_COMMIT_LEDGER");
      const rows = await h.handle
        .sql`SELECT id,post_id,actor_id,choice,revision,created_at::text FROM private.intent_opinions WHERE post_id=${recovery.newPostId}::uuid`;
      ensure(
        rows.length === 1 &&
          rows[0].id === accepted.id &&
          rows[0].actor_id === h.actorId("customer_a") &&
          rows[0].revision === 1,
        "SUPPLEMENT_ONE_EXACT_ACCEPTED_ROW_REQUIRED",
      );
      ensure(
        digest(await protectedSnapshot()) === digest(state.originalRecords),
        "SUPPLEMENT_CHANGED_PREEXISTING_RECORDS",
      );
      state.acceptance = {
        runId: h.runId,
        sourceFingerprint: h.proof.sourceFingerprint,
        mode: "FRESH_REAL_AUTH_API_ROW_LOCK_AND_ORIGINAL_DEADLINE",
        acceptedBeforeDeadline: true,
        exactHoldingPidBlockedRequestObserved: true,
        observationSnapshotRefreshed: true,
        originalWindowClosesAt: state.initialWindow.closes_at,
        lockAcquiredAt: state.locked.locked_at,
        waitObservedAt: state.waiter.observed_at,
        releasedAfterDeadlineAt: state.released.release_observed_at,
        requestJoinedAfterRelease: true,
        actualRejection: "OPINION_CLOSED",
        preservedOriginalRows: true,
        newOpinionRows: 1,
        deniedRequestLedgerRows: 0,
        maximumWaitSeconds: 10,
        clockChanges: 0,
        existingWindowsChanged: 0,
      };
      state.completed = true;
      store();
      proof.mode = "FRESH_REAL_ACCEPTANCE";
      proof.acceptance = state.acceptance;
    },
  );
  return proof;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  let h;
  try {
    const index = process.argv.indexOf("--config");
    h = await createHarness({
      configPath: index >= 0 ? process.argv[index + 1] : process.argv[2],
      label: "opinion-boundary-supplement",
      minimumSql: 154,
    });
    await h.ready();
    await runOpinionBoundarySupplement(h);
  } catch (error) {
    if (h)
      await h.step("opinion_boundary_supplement_unexpected", "customer_a", async () => {
        throw error;
      });
    else
      console.log(
        JSON.stringify({
          status: "NOT_RUN",
          code: error.safeCode ?? "HARNESS_PREFLIGHT_FAILED",
          secretsPrinted: false,
        }),
      );
    process.exitCode = 1;
  } finally {
    if (h) {
      const result = await h.finish();
      process.exitCode = result.status === "PASS" ? 0 : 1;
    }
  }
}
