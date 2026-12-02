import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createHarness, digest, readPrivateJson } from "./isolated-harness.mjs";
import { localLogoutPage } from "./local-login-return.mjs";
import {
  readOpinionRecovery,
  verifyPreservedBoundaryWrite,
} from "./prediction-opinion-recovery.mjs";

// Privileged, explicitly owned fixture preparation is recorded separately from
// all actual caller-bound Auth/API/UI operations. No existing post/date is edited.
export async function runPredictionOpinions(h) {
  const { ensure, expect, rpc, ok, reject, visit } = h;
  const plan = readPrivateJson(h.config.predictionOpinionPlanFile);
  ensure(
    plan.schemaVersion === 1 &&
      plan.syntheticOnly === true &&
      plan.projectId === h.target.projectId &&
      plan.expectedSystemIdentifier === h.target.expectedSystemIdentifier,
    "OPINION_OWNED_PLAN_TARGET_REQUIRED",
  );
  ensure(
    plan.maxNewPosts === 4 &&
      plan.maxOpinionRows === 4 &&
      plan.maxReports === 1 &&
      plan.boundarySeconds === 8 &&
      /^합성 전망 의견 /.test(plan.marker),
    "OPINION_BOUNDED_PLAN_REQUIRED",
  );
  const ids = Object.values(plan.posts);
  ensure(
    ids.length === 4 && new Set(ids).size === 4 && ids.every((id) => /^[0-9a-f-]{36}$/.test(id)),
    "OPINION_FIXED_IDS_REQUIRED",
  );
  const stateFile = h.config.predictionOpinionPlanFile + ".state.json";
  const state = fs.existsSync(stateFile)
    ? readPrivateJson(stateFile)
    : { planSha256: digest(plan), completed: {}, requestIds: {}, created: false };
  ensure(state.planSha256 === digest(plan), "OPINION_PLAN_CHANGED");
  const recovery = readOpinionRecovery(h, plan, state);
  const protectedPostExclusions = recovery ? [...ids, recovery.newPostId] : ids;
  const store = () =>
    fs.writeFileSync(stateFile, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
  const rid = (name) => {
    state.requestIds[name] ??= randomUUID();
    store();
    return state.requestIds[name];
  };
  const proof = (h.proof.predictionOpinions = {
    scope: "CM-0143-02 subjective opinion ledger; real local Auth/API/UI",
    newAuthUsers: 0,
    existingPostChanges: 0,
    clockChanges: 0,
    paidCalls: 0,
    productionChanges: 0,
    privilegedFixturePreparation: [],
    phaseModes: [],
    newOpinionRows: 0,
    reportsAllowed: 1,
    priorCompletedPhases: [],
  });
  const step = async (name, role, fn, fresh = true) => {
    if (state.completed[name] && fresh) {
      proof.priorCompletedPhases.push({
        name,
        priorRunId: state.completed[name].runId,
        status: "NOT_RUN_THIS_ATTEMPT",
      });
      h.proof.checks.push({
        name,
        role,
        status: "NOT_RUN",
        code: "OWNED_PHASE_ALREADY_COMPLETED",
        startedAt: new Date().toISOString(),
      });
      return;
    }
    const previous = h.proof.checks.length;
    await h.step(name, role, fn);
    if (h.proof.checks[previous]?.status === "PASS") {
      state.completed[name] = { runId: h.runId, completedAt: new Date().toISOString() };
      store();
      proof.phaseModes.push({
        name,
        mode: fresh ? "FRESH_BOUNDED_ACTIONS" : "READ_EXISTING_STATE",
      });
    }
  };
  const get = async (role, id = plan.posts.open) =>
    ok(await rpc(role, "intent_opinion_get", { _post_id: id }), "OPINION_READ_REQUIRED");
  const saveArgs = (id, choice, revision, key) => ({
    _post_id: id,
    _choice: choice,
    _cancel: choice === null,
    _options_version: "trial-20261030-v1",
    _expected_revision: revision,
    _request_id: rid(key),
  });
  const save = (role, id, choice, revision, key) =>
    rpc(role, "intent_opinion_save", saveArgs(id, choice, revision, key));
  const detail = async () =>
    ok(
      await rpc("assigned_counselor", "intent_get", { _id: plan.posts.open, _page: 1 }),
      "OWNED_POST_REQUIRED",
    );
  const route = (id = plan.posts.open) => `/predictions?postId=${id}`;
  const snapshot = async () => {
    const posts = await h.handle
      .sql`SELECT to_jsonb(p) row FROM private.intent_posts p WHERE NOT(p.id=ANY(${protectedPostExclusions}::uuid[])) ORDER BY p.id`;
    const reactions = await h.handle
      .sql`SELECT to_jsonb(r) row FROM private.intent_reactions r ORDER BY r.actor_id,r.target_kind,r.target_id`;
    const ratings = await h.handle
      .sql`SELECT id,rating,reviews_count FROM public.tarotists ORDER BY id`;
    return {
      posts: { count: posts.length, sha256: digest(posts) },
      reactions: { count: reactions.length, sha256: digest(reactions) },
      ratings: { count: ratings.length, sha256: digest(ratings) },
    };
  };
  let ready = false;
  await step(
    "opinion_owned_fixture_preparation_separate_from_application_writes",
    "admin",
    async () => {
      const original = await snapshot();
      state.original ??= original;
      store();
      ensure(digest(original) === digest(state.original), "OPINION_ORIGINAL_RECORDS_CHANGED");
      const existing = await h.handle
        .sql`SELECT id,owner_id,title,kind FROM private.intent_posts WHERE id=ANY(${ids}::uuid[])`;
      if (existing.length) {
        ensure(
          existing.length === 4 &&
            existing.every(
              (row) =>
                row.owner_id === h.actorId("assigned_counselor") &&
                row.kind === "prediction" &&
                row.title.startsWith(plan.marker),
            ),
          "OPINION_EXISTING_FIXTURE_OWNERSHIP_REQUIRED",
        );
        proof.privilegedFixturePreparation.push({ mode: "REUSE_OWNED_FIXTURE", newPosts: 0 });
      } else {
        ensure(!state.created, "OPINION_OWNED_FIXTURES_MISSING_NO_RECREATE");
        const [counselor] = await h.handle
          .sql`SELECT id,user_id,is_active FROM public.tarotists WHERE id=${h.fixture.assignedCounselorId}`;
        ensure(
          counselor?.is_active && counselor.user_id === h.actorId("assigned_counselor"),
          "OPINION_ACTIVE_OWNED_COUNSELOR_REQUIRED",
        );
        await h.handle.sql.begin(async (tx) => {
          for (const [name, days] of [
            ["open", -1],
            ["pending", 0],
            ["closed", -31],
            ["boundary", -1],
          ]) {
            await tx`INSERT INTO private.intent_posts(id,kind,owner_id,counselor_id,title,body,topic,visibility,target_date,published_at,first_published_at)
            VALUES(${plan.posts[name]},'prediction',${h.actorId("assigned_counselor")},${counselor.id},${plan.marker + " " + name},'합성 의견 검사 전용 전망','life','public',(clock_timestamp() AT TIME ZONE 'Asia/Seoul')::date+${days}::integer,clock_timestamp()-interval '40 days',clock_timestamp()-interval '40 days')`;
            await tx`INSERT INTO private.intent_versions(post_id,revision,title,body,topic,visibility,target_date,published_at) SELECT id,revision,title,body,topic,visibility,target_date,first_published_at FROM private.intent_posts WHERE id=${plan.posts[name]}`;
          }
          // Initial setup only: the new boundary window has never been used. This
          // is an explicitly recorded short fixture, not a changed app clock.
          await tx`UPDATE private.intent_opinion_windows SET closes_at=clock_timestamp()+interval '8 seconds' WHERE post_id=${plan.posts.boundary}`;
          const rows =
            await tx`SELECT post_id,options_version,opens_at,closes_at FROM private.intent_opinion_windows WHERE post_id=ANY(${ids}::uuid[]) ORDER BY post_id`;
          state.initialWindows = rows.map((row) => ({
            ...row,
            opens_at: row.opens_at.toISOString(),
            closes_at: row.closes_at.toISOString(),
          }));
        });
        state.created = true;
        state.createdRunId = h.runId;
        store();
        proof.privilegedFixturePreparation.push({
          mode: "NEW_OWNED_INITIAL_DATA",
          newPosts: 4,
          opinionRows: 0,
          normalWindowDays: 30,
          shortInitialWindowSeconds: 8,
          applicationCreationClaimed: false,
        });
      }
      ready = true;
    },
    false,
  );
  if (!ready) return proof;

  if (recovery) {
    const preserved = await verifyPreservedBoundaryWrite(h, plan, state, recovery);
    proof.preservedFailedBoundaryWrite = preserved.evidence;
    h.proof.checks.push({
      name: "opinion_actual_before_deadline_success_and_lock_wait_expiry_recheck",
      role: "customer_a",
      status: "NOT_RUN",
      code: "HISTORICAL_BOUNDARY_DRIVER_FAILURE_REQUIRES_SEPARATE_FRESH_SUPPLEMENT",
      startedAt: new Date().toISOString(),
    });
  } else
    await step(
      "opinion_actual_before_deadline_success_and_lock_wait_expiry_recheck",
      "customer_a",
      async () => {
        const before = await get("customer_a", plan.posts.boundary);
        ensure(
          before.phase === "open" && !before.own,
          "OWNED_SHORT_WINDOW_ALREADY_PASSED_NO_RETIME",
        );
        const accepted = ok(
          await save("customer_a", plan.posts.boundary, "matched", 0, "boundary-accepted"),
          "OPINION_BEFORE_DEADLINE_SAVE_REQUIRED",
        );
        let denied;
        await h.handle.sql.begin(async (tx) => {
          await tx`SELECT id FROM private.intent_posts WHERE id=${plan.posts.boundary} FOR UPDATE`;
          const attempt = save(
            "customer_b",
            plan.posts.boundary,
            "different",
            0,
            "boundary-waited",
          );
          let waited = false;
          for (let i = 0; i < 40; i++) {
            const [row] =
              await tx`SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%intent_opinion_save%' AND pid<>pg_backend_pid()) AS waiting`;
            if (row.waiting) {
              waited = true;
              break;
            }
            await tx`SELECT pg_sleep(0.05)`;
          }
          ensure(waited, "OPINION_REAL_ROW_LOCK_WAIT_REQUIRED");
          const [timing] =
            await tx`SELECT extract(epoch FROM closes_at-clock_timestamp())::float8 AS remaining FROM private.intent_opinion_windows WHERE post_id=${plan.posts.boundary}`;
          ensure(
            timing.remaining > 0 && timing.remaining <= 8,
            "OPINION_BOUNDED_LOCK_TIMING_REQUIRED",
          );
          await tx`SELECT pg_sleep(${timing.remaining + 0.05})`;
          // Resolve after this transaction releases the post lock.
          denied = attempt;
          proof.deadlineBoundary = {
            beforeDeadlineAccepted: true,
            acceptedRevision: accepted.revision,
            actualRowLockWaitObserved: true,
            clockChanges: 0,
            maximumWaitSeconds: 10,
            shortFixtureSeparateFromNormalWindow: true,
          };
        });
        const result = await denied;
        reject(result, "OPINION_LATE_WAITED_MUTATION_MUST_FAIL");
        ensure(
          JSON.stringify(result.data).includes("OPINION_CLOSED"),
          "OPINION_DEADLINE_ERROR_REQUIRED",
        );
        const after = await get("customer_b", plan.posts.boundary);
        ensure(
          after.phase === "closed" && after.total === 1 && after.own === null,
          "OPINION_BOUNDARY_SINGLE_ROW_REQUIRED",
        );
        proof.deadlineBoundary.afterDeadlineRejected = true;
        state.boundaryEvidence = proof.deadlineBoundary;
        store();
      },
    );
  await step(
    "opinion_target_day_and_closed_server_rejection",
    "customer_a",
    async () => {
      for (const [name, phase, code] of [
        ["pending", "pending", "OPINION_NOT_OPEN"],
        ["closed", "closed", "OPINION_CLOSED"],
      ]) {
        if (name === "closed" && state.closedDeleted) {
          reject(
            await rpc("customer_a", "intent_opinion_get", { _post_id: plan.posts.closed }),
            "OPINION_OWNED_DELETED_POST_STILL_PRIVATE",
          );
          proof.phaseModes.push({
            name: "closed_period_initial_rejection",
            mode: "PRIOR_COMPLETED_DELETED_FIXTURE_NOT_RECREATED",
          });
          continue;
        }
        const data = await get("customer_a", plan.posts[name]);
        ensure(data.phase === phase && data.total === 0, "OPINION_PHASE_REQUIRED");
        const result = await save("customer_a", plan.posts[name], "matched", 0, `denied-${name}`);
        reject(result, "OPINION_PHASE_GUARD_REQUIRED");
        ensure(JSON.stringify(result.data).includes(code), "OPINION_PHASE_ERROR_REQUIRED");
        const page = await visit("customer_a", route(plan.posts[name]));
        await expect(page.getByRole("button", { name: "의견 저장", exact: true })).toBeDisabled();
      }
    },
    false,
  );
  await step("opinion_public_zero_and_normal_ui_create", "customer_a", async () => {
    const guest = await visit("anonymous", route());
    await expect(guest.getByRole("heading", { name: "이용자 0명", exact: true })).toBeVisible();
    await expect(
      guest.getByRole("link", { name: "로그인하고 의견 남기기", exact: true }),
    ).toHaveAttribute("href", new RegExp(encodeURIComponent(plan.posts.open)));
    const page = await visit("customer_a", route());
    await page.getByRole("radio", { name: "맞았다고 봐요", exact: true }).check();
    await page.getByRole("button", { name: "의견 저장", exact: true }).click();
    await expect(page.getByText("내 의견: 맞았다고 봐요", { exact: true })).toBeVisible();
    const result = await get("customer_a");
    ensure(
      result.own?.revision === 1 && result.total === 1,
      "OPINION_UI_CREATE_PERSISTED_REQUIRED",
    );
    state.mainCreated = true;
    store();
  });
  await step(
    "opinion_real_concurrent_idempotency_and_stale_choice_conflict",
    "customer_a",
    async () => {
      let current = await get("customer_a");
      ensure(current.own && !current.own.cancelled, "OPINION_OWNED_ROW_REQUIRED");
      const args = saveArgs(plan.posts.open, "different", current.own.revision, "identical-edit");
      const same = await Promise.all([
        rpc("customer_a", "intent_opinion_save", args),
        rpc("customer_a", "intent_opinion_save", args),
      ]);
      ensure(
        same.every((row) => row.ok) && digest(same[0].data) === digest(same[1].data),
        "OPINION_IDENTICAL_REPLAY_REQUIRED",
      );
      const replay = same[0].data;
      current = await get("customer_a");
      ensure(
        current.own.revision === args._expected_revision + 1,
        "OPINION_ONE_REVISION_PER_REQUEST_REQUIRED",
      );
      const different = await Promise.all([
        save("customer_a", plan.posts.open, "partly", current.own.revision, "parallel-partly"),
        save("customer_a", plan.posts.open, "matched", current.own.revision, "parallel-matched"),
      ]);
      ensure(
        different.filter((row) => row.ok).length === 1,
        "OPINION_CONCURRENT_CAS_ONE_SUCCESS_REQUIRED",
      );
      const conflict = different.find((row) => !row.ok);
      reject(conflict, "OPINION_CONCURRENT_CONFLICT_REQUIRED");
      ensure(
        JSON.stringify(conflict.data).includes("OPINION_CONFLICT"),
        "OPINION_CAS_ERROR_REQUIRED",
      );
      const reused = await rpc("customer_a", "intent_opinion_save", {
        ...args,
        _choice: "unclear",
      });
      reject(reused, "OPINION_REQUEST_PAYLOAD_REUSE_DENIED");
      proof.concurrency = {
        identicalRequests: 2,
        identicalCommittedRevision: replay.revision,
        differentChoiceRequests: 2,
        differentChoiceCommitted: 1,
        differentChoiceConflicts: 1,
      };
    },
  );
  await step("opinion_own_ui_edit_cancel_reactivate_same_row", "customer_a", async () => {
    const first = await get("customer_a");
    const page = await visit("customer_a", route());
    await page.getByRole("radio", { name: "판단하기 어려워요", exact: true }).check();
    await page.getByRole("button", { name: "의견 수정", exact: true }).click();
    await expect(page.getByText("내 의견: 판단하기 어려워요", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "의견 취소", exact: true }).click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "취소하기", exact: true })
      .click();
    await expect(page.getByText("내 의견: 취소됨", { exact: true })).toBeVisible();
    ensure((await get("anonymous")).total === 0, "OPINION_CANCEL_AGGREGATE_REQUIRED");
    await page.getByRole("radio", { name: "다르게 봐요", exact: true }).check();
    await page.getByRole("button", { name: "의견 저장", exact: true }).click();
    await expect(page.getByText("내 의견: 다르게 봐요", { exact: true })).toBeVisible();
    ensure(
      (await get("customer_a")).own?.id === first.own.id,
      "OPINION_REACTIVATION_SAME_LEDGER_ROW_REQUIRED",
    );
  });
  await step(
    "opinion_other_customer_and_author_self_separate_actual_aggregate",
    "customer_b",
    async () => {
      const foreign = await save("customer_b", plan.posts.open, "matched", 999, "foreign-revision");
      reject(foreign, "OPINION_FOREIGN_REVISION_REJECTED");
      for (const [role, label] of [
        ["customer_b", "일부 맞았다고 봐요"],
        ["assigned_counselor", "맞았다고 봐요"],
      ]) {
        const page = await visit(role, route());
        await page.getByRole("radio", { name: label, exact: true }).check();
        await page.getByRole("button", { name: "의견 저장", exact: true }).click();
        await expect(
          page.getByText(
            `내 의견: ${label}${role === "assigned_counselor" ? " · 글쓴이 의견" : ""}`,
            { exact: true },
          ),
        ).toBeVisible();
      }
      const data = await get("anonymous");
      ensure(
        data.total === 2 &&
          data.counts.different === 1 &&
          data.counts.partly === 1 &&
          data.authorChoice === "matched",
        "OPINION_AUTHOR_SEPARATE_AGGREGATE_REQUIRED",
      );
    },
  );
  await step("opinion_admin_hide_restore_reason_audit_and_no_value_edit", "admin", async () => {
    const before = await get("customer_a");
    const hideReason = `합성 검토 숨김 사유 ${h.runId}`;
    const restoreReason = `합성 검토 복원 사유 ${h.runId}`;
    for (const role of [
      "customer_a",
      "customer_b",
      "assigned_counselor",
      "unrelated_counselor",
      "ops_viewer",
    ]) {
      reject(
        await rpc(role, "intent_opinion_admin_list", { _page: 1 }),
        "OPINION_ADMIN_LIST_FORBIDDEN_REQUIRED",
      );
      reject(
        await rpc(role, "intent_opinion_moderate", {
          _id: before.own.id,
          _hidden: true,
          _reason: "합성 비인가 검토 시도",
          _expected_revision: before.own.revision,
          _request_id: rid(`unauthorized-moderation-${role}`),
        }),
        "OPINION_ADMIN_ACTION_FORBIDDEN_REQUIRED",
      );
    }
    const page = await visit("admin", "/admin/intent-moderation");
    const row = page
      .locator("form")
      .filter({ has: page.getByRole("heading", { name: plan.marker + " open", exact: true }) })
      .filter({ hasText: "이용자 의견: 다르게 봐요" });
    await row.getByLabel("의견 처리 사유", { exact: true }).fill(hideReason);
    await row.getByRole("button", { name: "의견 숨기기", exact: true }).click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "의견 숨기기", exact: true })
      .click();
    await expect.poll(async () => (await get("anonymous")).total).toBe(1);
    const hidden = await get("customer_a");
    ensure(
      hidden.own.hidden && hidden.own.choice === "different",
      "OPINION_HIDDEN_VALUE_PRESERVED_REQUIRED",
    );
    reject(
      await save("customer_a", plan.posts.open, "matched", hidden.own.revision, "hidden-self-edit"),
      "OPINION_HIDDEN_EDIT_FORBIDDEN_REQUIRED",
    );
    await row.getByLabel("의견 처리 사유", { exact: true }).fill(restoreReason);
    await row.getByRole("button", { name: "의견 숨김 해제", exact: true }).click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "의견 숨김 해제", exact: true })
      .click();
    await expect.poll(async () => (await get("anonymous")).total).toBe(2);
    // The public count can change before this admin list receives its new
    // revision. Wait for that row before opening state held inside the row.
    await expect(row.getByText(`이전 처리: ${restoreReason}`, { exact: true })).toBeVisible();
    await expect(row.getByRole("button", { name: "의견 숨기기", exact: true })).toBeVisible();
    await row.getByRole("button", { name: "처리 이력", exact: true }).click();
    await expect(row.getByRole("listitem").filter({ hasText: restoreReason })).toContainText(
      "관리자 숨김 해제",
    );
    const history = ok(
      await rpc("admin", "intent_opinion_audit", { _id: before.own.id }),
      "OPINION_AUDIT_REQUIRED",
    );
    ensure(
      history.items.some(
        (item) =>
          item.action === "moderate_hide" &&
          item.previousChoice === item.nextChoice &&
          item.reason === hideReason,
      ) &&
        history.items.some(
          (item) =>
            item.action === "moderate_restore" &&
            item.previousChoice === item.nextChoice &&
            item.reason === restoreReason,
        ),
      "OPINION_MODERATION_AUDIT_REQUIRED",
    );
  });
  await step(
    "opinion_post_hidden_stopped_and_deleted_boundaries_on_owned_posts",
    "assigned_counselor",
    async () => {
      const report = ok(
        await rpc("customer_b", "intent_report", {
          _post_id: plan.posts.open,
          _target_kind: "post",
          _target_id: plan.posts.open,
          _reason: "other",
          _detail: "합성 공개 상태 검증 신고입니다",
          _request_id: rid("post-report"),
        }),
        "OPINION_OWNED_REPORT_REQUIRED",
      );
      let p = (await detail()).post;
      ok(
        await rpc("admin", "intent_moderate", {
          _id: report.id,
          _hidden: true,
          _reason: "합성 원문 숨김 검토입니다",
          _expected_revision: 1,
          _target_revision: p.revision,
          _request_id: rid("post-hide"),
        }),
        "OPINION_OWNED_POST_HIDE_REQUIRED",
      );
      for (const role of ["anonymous", "customer_a", "assigned_counselor", "admin"])
        reject(
          await rpc(role, "intent_opinion_get", { _post_id: plan.posts.open }),
          "OPINION_HIDDEN_POST_AGGREGATE_DENIED",
        );
      reject(
        await save("customer_a", plan.posts.open, "matched", 999, "hidden-post-write"),
        "OPINION_HIDDEN_POST_WRITE_DENIED",
      );
      p = (await detail()).post;
      ok(
        await rpc("admin", "intent_moderate", {
          _id: report.id,
          _hidden: false,
          _reason: "합성 원문 복원 검토입니다",
          _expected_revision: 2,
          _target_revision: p.revision,
          _request_id: rid("post-restore"),
        }),
        "OPINION_OWNED_POST_RESTORE_REQUIRED",
      );
      p = (await detail()).post;
      const stopped = ok(
        await rpc("assigned_counselor", "intent_publish", {
          _id: p.id,
          _action: "unpublish",
          _expected_revision: p.revision,
          _request_id: rid("post-stop"),
        }),
        "OPINION_OWNED_POST_STOP_REQUIRED",
      );
      reject(
        await rpc("anonymous", "intent_opinion_get", { _post_id: p.id }),
        "OPINION_STOPPED_AGGREGATE_DENIED",
      );
      ok(
        await rpc("assigned_counselor", "intent_publish", {
          _id: p.id,
          _action: "publish",
          _expected_revision: stopped.revision,
          _request_id: rid("post-republish"),
        }),
        "OPINION_OWNED_POST_REPUBLISH_REQUIRED",
      );
      ensure((await get("anonymous")).total === 2, "OPINION_REPUBLISHED_AGGREGATE_REQUIRED");
      const closed = ok(
        await rpc("assigned_counselor", "intent_get", { _id: plan.posts.closed, _page: 1 }),
        "OWNED_CLOSED_POST_REQUIRED",
      );
      ok(
        await rpc("assigned_counselor", "intent_publish", {
          _id: plan.posts.closed,
          _action: "delete",
          _expected_revision: closed.post.revision,
          _request_id: rid("post-delete-closed"),
        }),
        "OPINION_OWNED_POST_DELETE_REQUIRED",
      );
      reject(
        await rpc("anonymous", "intent_opinion_get", { _post_id: plan.posts.closed }),
        "OPINION_DELETED_AGGREGATE_DENIED",
      );
      state.closedDeleted = true;
      store();
    },
  );
  await step(
    "prediction_public_author_list_detail_keyboard_profile_link",
    "anonymous",
    async () => {
      const profile = ok(
        await rpc("anonymous", "get_catalog_counselor", {
          _counselor_id: h.fixture.assignedCounselorId,
        }),
        "PREDICTION_PUBLIC_AUTHOR_REQUIRED",
      );
      const href = `/counselors/${h.fixture.assignedCounselorId}`;
      const listPath = `/predictions?query=${encodeURIComponent(plan.marker + " open")}`;
      let page = await visit("anonymous", listPath);
      const link = page.getByRole("link", { name: `${profile.name} 상담사 프로필`, exact: true });
      await expect(link).toHaveAttribute("href", href);
      await link.focus();
      await expect(link).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(page).toHaveURL(
        new RegExp(`/counselors/${h.fixture.assignedCounselorId}(?:[?#].*)?$`),
      );
      page = await visit("anonymous", route());
      const detailLink = page.getByRole("link", {
        name: `${profile.name} 상담사 프로필`,
        exact: true,
      });
      await expect(detailLink).toHaveAttribute("href", href);
      const safePhoto =
        typeof profile.photoUrl === "string" && /^https:\/\//.test(profile.photoUrl);
      if (safePhoto)
        await expect(detailLink.locator("img")).toHaveAttribute("src", profile.photoUrl);
      else
        ensure(
          (await detailLink.locator("img").count()) === 0,
          "PREDICTION_NO_INVENTED_AUTHOR_PHOTO",
        );
      for (const width of [360, 390]) {
        await page.setViewportSize({ width, height: 1000 });
        ensure(
          await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
          "PREDICTION_AUTHOR_HORIZONTAL_OVERFLOW",
        );
      }
      proof.publicAuthor = {
        listProfileHref: true,
        detailProfileHref: true,
        keyboardNavigation: true,
        photoPresent: safePhoto,
        photoFixture: safePhoto ? "EXISTING_PUBLIC_PHOTO" : "NO_EXISTING_PHOTO_NO_FIXTURE_CREATED",
      };
    },
    false,
  );
  await step(
    "opinion_final_roles_privacy_reload_relogin_and_original_records",
    "customer_a",
    async () => {
      const own = await get("customer_a");
      ensure(own.own && !own.own.cancelled && !own.own.hidden, "OPINION_FINAL_OWN_STATE_REQUIRED");
      for (const role of ["anonymous", ...h.roles]) {
        const data = await get(role);
        ensure(
          data.total === 2 && data.authorChoice === "matched",
          "OPINION_ROLE_COUNTS_MATCH_REQUIRED",
        );
        const serialized = JSON.stringify(data);
        for (const actor of h.roles)
          ensure(!serialized.includes(h.actorId(actor)), "OPINION_AUTH_IDENTIFIER_LEAK");
        if (role !== "customer_a")
          ensure(!serialized.includes(own.own.id), "OPINION_OTHER_ROW_IDENTIFIER_LEAK");
        ensure(
          !/actor_id|owner_id|email|phone|nickname/.test(serialized),
          "OPINION_PRIVATE_FIELD_LEAK",
        );
      }
      let page = await visit("customer_a", route());
      await page.reload();
      await expect(page.getByText("내 의견: 다르게 봐요", { exact: true })).toBeVisible();
      await localLogoutPage(h, page);
      await h.login("customer_a", h.sessions.get("customer_a"));
      page = await visit("customer_a", route());
      await expect(page.getByText("내 의견: 다르게 봐요", { exact: true })).toBeVisible();
      for (const width of [360, 390, 768, 1440]) {
        await page.setViewportSize({ width, height: 1000 });
        ensure(
          await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
          "OPINION_HORIZONTAL_OVERFLOW",
        );
      }
      for (const width of [390, 1365]) {
        await page.setViewportSize({ width, height: 1000 });
        await h.screenshot("customer_a", `opinions-final-${width}`);
      }
      proof.visualCapture = {
        widths: [390, 1365],
        automaticOnly: true,
        humanReview: "NOT_RUN_BY_HARNESS",
      };
      const rows = await h.handle
        .sql`SELECT id,post_id,actor_id,choice,revision,cancelled,hidden FROM private.intent_opinions WHERE post_id=ANY(${ids}::uuid[])`;
      const preserved = recovery
        ? await verifyPreservedBoundaryWrite(h, plan, state, recovery)
        : null;
      ensure(
        rows.length === plan.maxOpinionRows + (preserved ? 1 : 0) &&
          rows.filter((row) => row.post_id === plan.posts.open).length === 3 &&
          (!preserved || rows.some((row) => row.id === preserved.id)),
        "OPINION_BOUNDED_LEDGER_ROWS_REQUIRED",
      );
      proof.observedOpinionRows = rows.length;
      proof.originalPlannedOpinionRows = plan.maxOpinionRows;
      proof.preservedExtraRowsFromFailedDriver = preserved ? 1 : 0;
      const after = await snapshot();
      ensure(digest(after) === digest(state.original), "OPINION_ORIGINAL_RECORDS_CHANGED");
      proof.originalRecords = {
        beforeSha256: digest(state.original),
        afterSha256: digest(after),
        unchanged: true,
      };
      proof.finalAggregate = {
        total: own.total,
        counts: own.counts,
        authorChoice: own.authorChoice,
      };
      proof.deadlineBoundary ??= {
        ...state.boundaryEvidence,
        mode: "PRIOR_ATTEMPT_EVIDENCE_NOT_RERUN",
      };
    },
    false,
  );
  return proof;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  let h;
  try {
    const index = process.argv.indexOf("--config");
    h = await createHarness({
      configPath: index >= 0 ? process.argv[index + 1] : process.argv[2],
      label: "prediction-opinion",
      minimumSql: 154,
    });
    await h.ready();
    await runPredictionOpinions(h);
  } catch (error) {
    if (h)
      await h.step("prediction_opinion_unexpected", "customer_a", async () => {
        throw error;
      });
    else
      console.log(
        JSON.stringify({
          status: "NOT_RUN",
          code: error.safeCode ?? error.code ?? "HARNESS_PREFLIGHT_FAILED",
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
