import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createHarness, digest, readPrivateJson } from "./isolated-harness.mjs";

/** Existing dedicated sales only. Two normal new claims: the unused fifth slot
 * plus one explicitly recorded supplemental slot. The original 4/5 checkpoint
 * remains byte-for-byte unchanged; product limits and clocks are unchanged. */
export async function runTrialPublicationSupplement(h) {
  const { ensure, expect, ok, rpc, step, visit } = h;
  const plan = h.config.publicationSupplement;
  ensure(
    plan?.maximumNewClaims === 2 &&
      plan.additionalClaimsBeyondPriorBudget === 1 &&
      plan.maximumNewSales === 0,
    "EXPLICIT_PUBLICATION_SUPPLEMENT_PLAN_REQUIRED",
  );
  const oldBytes = fs.readFileSync(plan.priorCheckpointFile);
  const old = readPrivateJson(plan.priorCheckpointFile);
  const original = readPrivateJson(plan.priorReceiptFile);
  const owned = readPrivateJson(h.config.ownedFixtureStateFile);
  const review = readPrivateJson(plan.authorizedReviewFixtureFile);
  const cid = owned.counselorId;
  ensure(
    digest(oldBytes) === plan.priorCheckpointSha256 &&
      old.fixtureBudget.sales === 4 &&
      old.fixtureBudget.claims === 5 &&
      Object.keys(old.sales).length === 4 &&
      Object.keys(old.claims).length === 4 &&
      old.counselorId === cid &&
      cid === h.fixture.assignedCounselorId &&
      owned.userId === h.actorId("assigned_counselor"),
    "ORIGINAL_TRIAL_CHECKPOINT_MISMATCH",
  );
  ensure(
    review.created === true &&
      review.fixtureSeedOnly === true &&
      review.syntheticOnly === true &&
      review.projectId === h.target.projectId &&
      review.systemIdentifier === h.target.expectedSystemIdentifier &&
      review.counselorId === cid &&
      review.customerId === h.actorId("customer_a") &&
      review.sourceOwnedMarker === owned.marker &&
      review.maximumNewBookings === 1 &&
      review.timeChanges === 0 &&
      review.triggerBypasses === 0 &&
      review.paymentEvidence === "NONE",
    "EXPLICIT_ONE_NEW_REVIEW_BOOKING_REQUIRED",
  );
  const owner = "assigned_counselor",
    customer = "customer_a";
  const proof = (h.proof.trialPublicationSupplement = {
    priorCheckpointSha256: plan.priorCheckpointSha256,
    priorReceiptSha256: digest(fs.readFileSync(plan.priorReceiptFile)),
    oldBudget: { sales: 4, claims: 5, existingClaims: 4 },
    newBudget: { sales: 0, claims: 2, priorUnused: 1, supplemental: 1 },
    productLimitsChanged: false,
    oldCheckpointReset: false,
    clockChanges: 0,
    directDatabaseWrites: 0,
    productionWrites: 0,
    actualPayments: 0,
    providerCalls: 0,
    cases: [],
  });
  const stateFile = path.join(
    h.config.outputDirectory,
    "trial-publication-supplement-owned.local-secret.json",
  );
  let state;
  if (fs.existsSync(stateFile)) state = readPrivateJson(stateFile);
  else {
    state = {
      schemaVersion: 1,
      projectId: h.target.projectId,
      counselorId: cid,
      priorCheckpointSha256: plan.priorCheckpointSha256,
      maximumNewClaims: 2,
      maximumNewSales: 0,
      createdAt: new Date().toISOString(),
      claims: {},
      requests: {},
      completed: {},
    };
    fs.writeFileSync(stateFile, JSON.stringify(state, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  }
  ensure(
    state.projectId === h.target.projectId &&
      state.counselorId === cid &&
      state.priorCheckpointSha256 === plan.priorCheckpointSha256 &&
      state.maximumNewClaims === 2 &&
      state.maximumNewSales === 0,
    "SUPPLEMENT_STATE_MISMATCH",
  );
  const save = () =>
    fs.writeFileSync(stateFile, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
  const request = (key) => {
    if (!state.requests[key]) {
      state.requests[key] = randomUUID();
      save();
    }
    return state.requests[key];
  };
  const snapshot = async () => ({
    counselors: digest(
      await h.handle
        .sql`SELECT to_jsonb(t) row FROM public.tarotists t WHERE id<>${cid}::uuid ORDER BY id`,
    ),
    profiles: digest(
      await h.handle
        .sql`SELECT to_jsonb(p) row FROM private.catalog_profiles p ORDER BY counselor_id`,
    ),
    schedules: digest(
      await h.handle.sql`SELECT to_jsonb(a) row FROM public.tarotist_availability a ORDER BY id`,
    ),
    prices: digest(await h.handle.sql`SELECT id,price_30min FROM public.tarotists ORDER BY id`),
    bookings: digest(await h.handle.sql`SELECT to_jsonb(b) row FROM public.bookings b ORDER BY id`),
    priorBookingsOnly: digest(
      await h.handle
        .sql`SELECT to_jsonb(b) row FROM public.bookings b WHERE id<>${review.bookingId}::uuid ORDER BY id`,
    ),
  });
  let before,
    ready = false;
  await step(
    "trial_supplement_exact_prior_records_and_one_authorized_new_booking",
    "database",
    async () => {
      before = await snapshot();
      ensure(
        before.priorBookingsOnly ===
          original.trialDiscovery.originalRecordPreservation.before.bookings,
        "UNEXPLAINED_ORIGINAL_BOOKING_CHANGE",
      );
      const [row] = await h.handle
        .sql`SELECT to_jsonb(b) row,created_at::text created_at_exact FROM public.bookings b WHERE id=${review.bookingId}::uuid`;
      ensure(
        row &&
          row.row.user_id === review.customerId &&
          row.row.tarotist_id === cid &&
          row.row.memo === review.marker &&
          row.row.price === review.initialBooking.price &&
          row.row.booking_date === review.initialBooking.booking_date &&
          row.row.booking_time === review.initialBooking.booking_time &&
          row.row.duration_min === 30 &&
          row.row.payment_status === "unpaid" &&
          row.row.paid_at === null &&
          Date.parse(row.created_at_exact) === Date.parse(review.initialBooking.created_at),
        "AUTHORIZED_REVIEW_BOOKING_IDENTITY_CHANGED",
      );
      proof.authorizedNewBooking = {
        count: 1,
        bookingIdSha256: digest(review.bookingId),
        rowSha256: digest(row.row),
        createdAt: row.created_at_exact,
        priorAllBookingsHashMatchedAfterExactExclusion: true,
      };
      proof.originalRecords = before;
      ready = true;
    },
  );
  if (!ready) return proof;
  const management = async () =>
    ok(await rpc(owner, "trial_flash_management"), "OWNED_MANAGER_REQUIRED");
  const sale = async (id) => (await management()).items.find((row) => row.id === id);
  const publication = async (active) => {
    const view = ok(
      await rpc("admin", "publication_get", { _counselor_id: cid }),
      "CURRENT_PUBLICATION_REQUIRED",
    );
    if (view.active === active) return;
    ensure(!active || view.missing.length === 0, "NORMAL_PUBLICATION_PREREQUISITES_REQUIRED");
    const result = await rpc("admin", "publication_set_state", {
      _counselor_id: cid,
      _active: active,
      _expected_revision: view.revision,
      _review_token: view.reviewToken,
      _reason: "격리 전용 특가 공개 경계 보충 검사",
      _confirmed: true,
      _request_id: randomUUID(),
    });
    if (!result.ok) {
      proof.publicationError = {
        status: result.status,
        code:
          result.data?.message?.match(/^PUBLICATION_[A-Z_]+$/)?.[0] ??
          "UNEXPECTED_PUBLICATION_FAILURE",
      };
    }
    ensure(
      ok(result, "NORMAL_PUBLICATION_CHANGE_REQUIRED").active === active,
      "PUBLICATION_STATE_MISMATCH",
    );
  };
  const publish = async (id, active) => {
    const current = await sale(id);
    ensure(current && current.counselorId === cid, "OWNED_EXISTING_SALE_REQUIRED");
    if (current.published === active) return;
    ok(
      await rpc(owner, "trial_flash_publish", {
        _id: id,
        _publish: active,
        _expected_revision: current.revision,
        _request_id: randomUUID(),
      }),
      "OWNED_NORMAL_SALE_PUBLICATION_REQUIRED",
    );
  };
  const subscription = async () =>
    ok(
      await rpc(customer, "counselor_subscription_list", { _counselor_id: cid }),
      "CURRENT_SUBSCRIPTION_REQUIRED",
    ).items.find((row) => row.kind === "flash_trial") ?? { active: false, revision: 0 };
  const consent = async (active) => {
    const row = await subscription();
    if (row.active !== active)
      ok(
        await rpc(customer, "counselor_subscription_set", {
          _counselor_id: cid,
          _kind: "flash_trial",
          _active: active,
          _revision: row.revision,
          _request_id: randomUUID(),
        }),
        "NORMAL_SUBSCRIPTION_REQUIRED",
      );
  };
  const claim = async (key, id) => {
    if (!state.claims[key]) {
      ensure(Object.keys(state.claims).length < 2, "SUPPLEMENT_CLAIM_BUDGET_EXCEEDED");
      const result = ok(
        await rpc(customer, "trial_flash_claim", {
          _sale_id: id,
          _quantity: 1,
          _request_id: request(key + ":claim"),
        }),
        "NORMAL_SUPPLEMENT_CLAIM_REQUIRED",
      );
      state.claims[key] = result.claim;
      save();
    }
    return state.claims[key];
  };
  const cancel = async (key) => {
    const c = state.claims[key];
    ensure(c, "OWNED_SUPPLEMENT_CLAIM_REQUIRED");
    if (c.status === "cancelled") return;
    const result = ok(
      await rpc(customer, "trial_flash_cancel", {
        _claim_id: c.id,
        _expected_revision: c.revision,
        _request_id: request(key + ":cancel"),
      }),
      "NORMAL_SUPPLEMENT_CANCEL_REQUIRED",
    );
    state.claims[key] = result.claim;
    save();
  };
  const events = async (id) =>
    h.handle
      .sql`SELECT id,created_at::text created_at_exact,processed_at::text processed_at_exact,suppressed FROM private.trial_flash_reopen_events WHERE sale_id=${id}::uuid ORDER BY created_at,id`;
  const counts = async (id) =>
    (
      await h.handle
        .sql`SELECT (SELECT count(*)::int FROM private.trial_flash_deliveries WHERE event_id=${id}::uuid) deliveries,(SELECT count(*)::int FROM public.notifications WHERE event_key=${"flash-inventory:" + id}) notifications`
    )[0];
  const nextMinute = () =>
    expect
      .poll(
        async () =>
          Number(
            (await h.handle.sql`SELECT extract(second from clock_timestamp()) AS second_value`)[0]
              .second_value,
          ) < 8,
        { timeout: 65000, intervals: [1000] },
      )
      .toBe(true);
  const nativeRuns = async (after) => {
    let runs;
    await expect
      .poll(
        async () => {
          runs = await h.handle
            .sql`SELECT r.id,r.started_at::text started_at_exact,r.finished_at::text finished_at_exact,j.jobid::text job_id,d.runid::text job_run_id FROM private.trial_flash_runs r JOIN cron.job j ON j.jobname='daon-trial-flash-inventory-v1' JOIN cron.job_run_details d ON d.jobid=j.jobid AND d.status='succeeded' AND d.start_time<=r.started_at AND d.end_time>=r.finished_at WHERE r.started_at>${after}::timestamptz AND r.finished_at IS NOT NULL ORDER BY r.started_at LIMIT 2`;
          return runs.length;
        },
        { timeout: 145000, intervals: [1000, 3000, 5000] },
      )
      .toBe(2);
    ensure(
      runs[0].id !== runs[1].id && runs[0].job_run_id !== runs[1].job_run_id,
      "DISTINCT_REAL_CRON_RUNS_REQUIRED",
    );
    return runs;
  };
  const initialConsent = (await subscription()).active;
  state.initialConsent ??= initialConsent;
  save();
  try {
    for (const [key, id] of [
      ["hidden", old.sales.hidden.id],
      ["restore", old.sales.stop.id],
    ]) {
      await step(
        key === "hidden"
          ? "trial_supplement_new_pending_hidden_profile_no_public_leak_no_delivery"
          : "trial_supplement_same_round_hidden_stock_restore_without_invented_realert",
        customer,
        async () => {
          if (state.completed[key]) {
            proof.cases.push({
              key,
              execution: "REQUERY_ONLY_PRIOR_WRITE_NOT_REPEATED",
              originalCompletedAt: state.completed[key],
            });
            const current = await sale(id);
            ensure(current && current.remaining === 1, "RETAINED_SUPPLEMENT_STOCK_REQUIRED");
            return;
          }
          await publication(true);
          await publish(id, true);
          await consent(true);
          const c = await claim(key, id);
          ensure(c.status === "held", "NEW_NORMAL_HELD_CLAIM_REQUIRED_NO_OLD_REQUEST_REPLAY");
          if (key === "hidden") {
            await nextMinute();
            await cancel(key);
            const event = (await events(id)).at(-1);
            ensure(
              event && !event.processed_at_exact,
              "CURRENT_PENDING_EVENT_REQUIRED_NO_BACKDATING",
            );
            state.hiddenEventId = event.id;
            save();
            try {
              await publication(false);
              ensure(
                (await events(id)).find((e) => e.id === event.id)?.suppressed === true,
                "PENDING_EVENT_NOT_SUPPRESSED_ON_HIDE",
              );
              const current = await sale(id);
              const catalog = ok(
                await rpc("anonymous", "list_catalog_counselors", {
                  _query: { query: current.counselorName },
                }),
                "HIDDEN_CATALOG_READ_REQUIRED",
              );
              ensure(
                catalog.total === 0 && catalog.items.length === 0,
                "HIDDEN_COUNSELOR_COUNT_OR_PREVIEW_LEAK",
              );
              const denied = await rpc("anonymous", "get_public_trial_flash_sale", { _id: id });
              ensure(
                !denied.ok &&
                  ![401, 429].includes(denied.status) &&
                  denied.data?.message === "FLASH_UNAVAILABLE",
                "HIDDEN_PUBLIC_DETAIL_NOT_DENIED",
              );
              const guest = await visit("anonymous", "/trial-deals");
              for (const row of Object.values(old.sales))
                await expect(guest.locator(`[data-sale-id="${row.id}"]`)).toHaveCount(0);
            } finally {
              await publication(true);
            }
            const runs = await nativeRuns(event.created_at_exact),
              delivered = await counts(event.id);
            ensure(
              delivered.deliveries === 0 && delivered.notifications === 0,
              "HIDDEN_PENDING_EVENT_DELIVERED",
            );
            proof.cases.push({
              key,
              execution: "NEW_ACTUAL_AUTH_CLAIM_CANCEL_HIDE_RESTORE",
              eventId: event.id,
              publicCatalogTotal: 0,
              publicDetailDenied: true,
              browserCardsAbsent: true,
              delivered,
              runs,
            });
          } else {
            const priorEvents = (await events(id)).length;
            await publish(id, false);
            try {
              await publication(false);
              await cancel(key);
            } finally {
              await publication(true);
            }
            await publish(id, true);
            const current = ok(
              await rpc("anonymous", "get_public_trial_flash_sale", { _id: id }),
              "RESTORED_PUBLIC_SALE_REQUIRED",
            );
            ensure(
              current.sale.remaining === 1 && (await events(id)).length === priorEvents,
              "SAME_ROUND_RESTORE_MUST_NOT_INVENT_EVENT",
            );
            proof.cases.push({
              key,
              execution: "NEW_ACTUAL_AUTH_CLAIM_STOP_HIDE_CANCEL_RESTORE",
              remaining: 1,
              eventCountBefore: priorEvents,
              eventCountAfter: priorEvents,
              realertPolicy: "BLOCKED_DECISION",
            });
          }
          state.completed[key] = new Date().toISOString();
          save();
        },
      );
    }
  } finally {
    await step(
      "trial_supplement_owned_cleanup_and_exact_original_record_preservation",
      customer,
      async () => {
        await publication(true);
        for (const id of [old.sales.hidden.id, old.sales.stop.id]) await publish(id, false);
        await consent(state.initialConsent);
        const after = await snapshot();
        ensure(digest(before) === digest(after), "SHARED_OR_AUTHORIZED_REVIEW_RECORDS_CHANGED");
        ensure(
          digest(fs.readFileSync(plan.priorCheckpointFile)) === plan.priorCheckpointSha256,
          "PRIOR_CHECKPOINT_MUTATED",
        );
        ensure(Object.keys(state.claims).length <= 2, "SUPPLEMENT_BUDGET_EXCEEDED");
        proof.finalRecords = after;
        proof.newClaims = Object.keys(state.claims).length;
        proof.totalClaimCeiling = 6;
        proof.oldBudgetUnchanged = true;
        proof.createdRequestIds = Object.values(state.requests).map(digest);
        save();
      },
    );
  }
  proof.sameRoundRealertPolicy =
    "BLOCKED_DECISION; current no-new-alert behavior tested, future alert policy not claimed";
  return proof;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  const h = await createHarness({
    configPath: process.argv[2],
    label: "trial-publication-supplement",
    minimumSql: 155,
  });
  try {
    await h.ready();
    await runTrialPublicationSupplement(h);
  } catch (error) {
    await h.step("trial_publication_supplement_unexpected", "customer_a", async () => {
      throw error;
    });
  } finally {
    process.exitCode = (await h.finish()).status === "PASS" ? 0 : 1;
  }
}
