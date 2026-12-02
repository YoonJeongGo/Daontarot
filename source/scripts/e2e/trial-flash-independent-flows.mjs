import fs from "node:fs";
import path from "node:path";
import { createHarness, readPrivateJson, digest } from "./isolated-harness.mjs";
import { runTrialFlashDiscovery } from "./trial-flash-discovery-flows.mjs";

/** Dedicated new fixture and explicit new 4-sale/5-claim budget. Old checkpoints
 * and actors are preserved. Each scenario has its own sale, so a normal UI
 * failure cannot suppress unrelated unsubscribe/stop/private publication checks. */
export async function runTrialFlashIndependent(h) {
  const owned = readPrivateJson(h.config.ownedFixtureStateFile);
  h.ensure(
    owned.status === "READY" &&
      owned.projectId === h.target.projectId &&
      owned.ownedNewFixture === true &&
      owned.counselorId === h.fixture.assignedCounselorId &&
      owned.userId === h.actorId("assigned_counselor"),
    "DEDICATED_NEW_FIXTURE_REQUIRED",
  );
  const originalFileHash = digest(fs.readFileSync(h.config.ownedFixtureStateFile));
  const snapshot = async () => ({
    counselors: digest(
      await h.handle
        .sql`SELECT to_jsonb(t) row FROM public.tarotists t WHERE id<>${owned.counselorId}::uuid ORDER BY id`,
    ),
    profiles: digest(
      await h.handle
        .sql`SELECT to_jsonb(p) row FROM private.catalog_profiles p ORDER BY counselor_id`,
    ),
    bookings: digest(await h.handle.sql`SELECT to_jsonb(b) row FROM public.bookings b ORDER BY id`),
    prices: digest(await h.handle.sql`SELECT id,price_30min FROM public.tarotists ORDER BY id`),
    schedules: digest(
      await h.handle.sql`SELECT to_jsonb(a) row FROM public.tarotist_availability a ORDER BY id`,
    ),
    participants: digest(
      await h.handle
        .sql`SELECT to_jsonb(p) row FROM private.trial_flash_participants p ORDER BY user_id`,
    ),
  });
  const before = await snapshot();
  try {
    const proof = await runTrialFlashDiscovery(h);
    proof.dedicatedFixture = {
      oneNewOwnedProfile: true,
      normalApproved: true,
      originalSharedProfilesUnchanged: false,
      oldBudgetReset: false,
      newIndependentBudget: { sales: 4, claims: 5 },
    };
  } finally {
    h.proof.trialDiscovery ??= {};
    await h.step(
      "trial_independent_original_accounts_profiles_bookings_prices_preserved",
      "database",
      async () => {
        const after = await snapshot();
        h.ensure(digest(before) === digest(after), "ORIGINAL_SHARED_TRIAL_RECORDS_CHANGED");
        h.ensure(
          originalFileHash === digest(fs.readFileSync(h.config.ownedFixtureStateFile)),
          "OWNED_PREPARATION_STATE_CHANGED",
        );
        h.proof.trialDiscovery.originalRecordPreservation = { before, after, matched: true };
        if (h.proof.trialDiscovery.dedicatedFixture)
          h.proof.trialDiscovery.dedicatedFixture.originalSharedProfilesUnchanged = true;
      },
    );
  }
  return h.proof.trialDiscovery;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  const h = await createHarness({
    configPath: process.argv[2],
    label: "trial-flash-independent",
    minimumSql: 151,
  });
  try {
    await h.ready();
    await runTrialFlashIndependent(h);
  } finally {
    process.exitCode = (await h.finish()).status === "PASS" ? 0 : 1;
  }
}
