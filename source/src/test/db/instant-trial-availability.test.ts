// @vitest-environment node
import { randomUUID } from "node:crypto";
import { it, expect } from "vitest";
import { createDisciplineFixture } from "./discipline-fixture";
import { asUser, IDS } from "./booking-db";

const { customerA, customerB, tarotist, tarotistId, otherTarotistId } = IDS;
const f = createDisciplineFixture("full");

// Dates are in the same Korean local clock as private.chat_trial_calendar.
async function trialAt(when: string, counselor = tarotistId) {
  const id = randomUUID();
  await f.db.exec(`INSERT INTO private.chat_trial_calendar
  (is_trial,id,counselor_id,starts_at,duration,member_id,original_start,party,total)
  VALUES(true,'${id}','${counselor}',${when},15,'${customerB}',${when},1,1200)`);
  return id;
}
it("blocks even an ongoing trial ending before the scheduled slot, then restores availability after cancellation", async () => {
  const trial = await trialAt("(now() AT TIME ZONE 'Asia/Seoul')-interval '12 minutes'");
  expect((await f.queue(customerA, "list")).offers[0]).toMatchObject({ online: true, free: false });
  expect((await f.queue(tarotist, "desk")).offers[0]).toMatchObject({ online: true, free: false });
  await expect(f.queue(customerA, "request", randomUUID())).rejects.toThrow(/UNAVAILABLE/);
  await f.exec(customerB, `change_chat_trial('${customerB}','${trial}',1,NULL,NULL,true)`);
  expect((await f.queue(customerA, "list")).offers[0].free).toBe(true);
});
it("rechecks a newly occupied trial slot at acceptance without creating a charge", async () => {
  const id = randomUUID();
  await f.queue(customerA, "request", id);
  const trial = await trialAt("(now() AT TIME ZONE 'Asia/Seoul')+interval '15 minutes'");
  await expect(f.queue(tarotist, "accept", id)).rejects.toThrow(/UNAVAILABLE/);
  expect((await f.queue(customerA, "list")).items[0]).toMatchObject({
    id,
    state: "queued",
    bookingId: null,
  });
  expect((await f.db.query("SELECT id FROM public.bookings")).rows).toEqual([]);
  await f.exec(customerB, `change_chat_trial('${customerB}','${trial}',1,NULL,NULL,true)`);
  expect((await f.queue(tarotist, "accept", id)).items[0].state).toBe("pending_payment");
});
it("keeps both adjacent boundaries free and never grants callers direct access to the private calendar", async () => {
  const at = "TIMESTAMPTZ '2099-02-01 23:45:00+09'";
  await trialAt("timestamp '2099-02-01 23:30'");
  await trialAt("timestamp '2099-02-02 00:21'");
  await trialAt("timestamp '2099-02-01 23:50'", otherTarotistId);
  const free = async () =>
    (
      await f.db.query<{ available: boolean }>(
        `SELECT private.instant_free('${tarotistId}',${at}) available`,
      )
    ).rows[0].available;
  expect(await free()).toBe(true);
  await trialAt("timestamp '2099-02-02 00:06'");
  expect(await free()).toBe(false);
  for (const role of ["authenticated", "anon", "service_role"]) {
    expect(
      (
        await f.db.query(
          `SELECT has_function_privilege('${role}','private.instant_free(uuid,timestamptz)','EXECUTE') allowed`,
        )
      ).rows,
    ).toEqual([{ allowed: false }]);
  }
  await expect(
    asUser(f.db, customerA, "SELECT * FROM private.chat_trial_calendar"),
  ).rejects.toThrow(/permission/);
});
