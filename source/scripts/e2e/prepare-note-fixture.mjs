import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createHarness } from "./isolated-harness.mjs";

// Prepare one new upcoming fixture; never alter existing bookings or disable a
// guard to manufacture historical elapsed time. This is not payment evidence.
export async function prepareNoteFixture(h) {
  const file = h.config.noteFixtureFile;
  h.ensure(
    typeof file === "string" &&
      path.isAbsolute(file) &&
      fs.realpathSync(path.dirname(file)) === fs.realpathSync(h.config.outputDirectory),
    "NOTE_RECEIPT_MUST_BE_IN_PRIVATE_OUTPUT",
  );
  h.ensure(!fs.existsSync(file), "OWNED_NOTE_RECEIPT_ALREADY_EXISTS_REUSE_IT");
  const [clock] = await h.handle
    .sql`SELECT (now() AT TIME ZONE 'Asia/Seoul')::date::text AS booking_day,now() AS server_time`;
  const slots = h.ok(
    await h.rpc("customer_a", "get_available_booking_slots", {
      _tarotist_id: h.fixture.assignedCounselorId,
      _booking_date: clock.booking_day,
      _duration_min: 30,
    }),
    "VALID_SLOT_LIST",
  );
  const slot = slots.find((x) => x.available && !x.past && !x.booked);
  h.ensure(slot, "UPCOMING_VALID_SLOT_REQUIRED");
  const id = randomUUID(),
    marker = "SYNTHETIC NOTE FIXTURE " + h.runId + ": no payment, deposit or real consultation";
  const [counselor] = await h.handle
    .sql`SELECT price_30min FROM public.tarotists WHERE id=${h.fixture.assignedCounselorId}`;
  const [row] = await h.handle
    .sql`INSERT INTO public.bookings(id,user_id,tarotist_id,booking_date,booking_time,duration_min,party_size,price,status,payment_status,paid_at,memo) VALUES(${id},${h.actorId("customer_a")},${h.fixture.assignedCounselorId},${clock.booking_day}::date,${slot.time}::time,30,1,${counselor.price_30min},'confirmed','paid',now(),${marker}) RETURNING id,booking_date::text,booking_time::text,(booking_date+booking_time+interval '30 minutes') AT TIME ZONE 'Asia/Seoul' AS ends_at`;
  const receipt = {
    projectId: h.target.projectId,
    syntheticOnly: true,
    ownedNewFixture: true,
    paymentEvidence: "NONE",
    noTriggerDisabled: true,
    createdAt: new Date().toISOString(),
    marker,
    ...row,
  };
  fs.writeFileSync(file, JSON.stringify(receipt, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  h.proof.newNoteFixture = receipt;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  let h;
  try {
    h = await createHarness({
      configPath: process.argv[process.argv.indexOf("--config") + 1],
      label: "prepare-future-note",
    });
    await h.step("real_browser_auth_login", "customer_a", () => h.login("customer_a"));
    await h.step("prepare_new_valid_upcoming_synthetic_note_booking", "customer_a", () =>
      prepareNoteFixture(h),
    );
  } catch (error) {
    if (h)
      await h.step("prepare_fixture_unexpected", "customer_a", async () => {
        throw error;
      });
    else {
      console.log(
        JSON.stringify({
          status: "NOT_RUN",
          code: error.safeCode ?? error.code ?? "PREFLIGHT_FAILED",
        }),
      );
      process.exitCode = 1;
    }
  } finally {
    if (h) {
      const result = await h.finish();
      process.exitCode = result.status === "PASS" ? 0 : 1;
    }
  }
}
