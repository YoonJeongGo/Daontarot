import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createBookingDb, IDS, migrationSql } from "./booking-db";
import { emptyOnboardingDraft, type OnboardingConsentList } from "@/lib/onboarding.types";

let db: PGlite;
let application: string;
const message = "onboarding_message";
const recording = "onboarding_recording";
const quote = (value: string) => "'" + value.replaceAll("'", "''") + "'";
async function rpc<T = Record<string, unknown>>(
  actor: string | null,
  name: string,
  ...args: (string | number | boolean | null)[]
) {
  const sql = args
    .map((a) => (typeof a === "string" ? quote(a) : a === null ? "NULL" : String(a)))
    .join(",");
  const row = await asUser(db, actor, `SELECT public.${name}(${sql}) AS result`);
  return (row.rows[0] as { result: T }).result;
}
function savePolicy(category: string, id: string | null = null, revision = 0) {
  return rpc<{ documentId: string }>(
    IDS.admin,
    "support_save_document_v2",
    id,
    "policy",
    category,
    "시험용 " + category,
    "합성 본문 " + revision,
    "v" + (revision + 1),
    revision,
    randomUUID(),
    "general",
    "none",
    0,
  );
}
const publish = (id: string, rev = 1, pubRev = 0, visible = true) =>
  rpc(IDS.admin, "support_publish_document", id, rev, visible, true, randomUUID(), pubRev);
const publicRows = () => rpc<OnboardingConsentList>(null, "onboarding_public_consent_terms");
const mine = (actor = IDS.customerA) =>
  rpc<OnboardingConsentList>(actor, "onboarding_my_consent", application, actor);
const choose = (
  p: string,
  doc: string,
  revision: number,
  decision: string,
  previous: string | null = null,
  request = randomUUID(),
) =>
  rpc<{ eventId: string }>(
    IDS.customerA,
    "onboarding_choose_consent",
    application,
    IDS.customerA,
    p,
    doc,
    revision,
    decision,
    previous,
    request,
  );
beforeEach(async () => {
  db = await createBookingDb();
  for (const file of [
    "20261026010000_payment_sandbox.sql",
    "20261026020000_availability_customer_blocks.sql",
    "20261026030000_reviews_presence_rankings.sql",
    "20261027010000_rank_cache_safeupdate.sql",
    "20261027020000_reference_catalog.sql",
    "20261027030000_reference_support.sql",
    "20261027040000_reference_support_guards.sql",
    "20261027100000_reference_onboarding.sql",
    "20261031010000_support_document_audiences.sql",
    "20261201030000_onboarding_optional_consent.sql",
  ])
    await db.exec(migrationSql(file));
  const draft = {
    ...emptyOnboardingDraft,
    publicName: "시험 신청",
    publicTitle: "시험",
    publicIntroduction: "시험 소개",
    contactName: "시험 담당",
    contactEmail: "fixture@example.invalid",
  };
  application = (
    await rpc<{ id: string }>(
      IDS.customerA,
      "onboarding_save_draft",
      JSON.stringify(draft),
      0,
      randomUUID(),
    )
  ).id;
}, 60000);
afterEach(async () => {
  await db?.close();
});
it("applies the isolated permission check to public terms, private receipts and applicant RPCs", async () => {
  const script = readFileSync("scripts/verify-admin-rpc-permissions.sql", "utf8");
  const block = script.match(/^-- SQL179:[\s\S]*?(?=^-- SQL\d+\b|^ROLLBACK;)/m)?.[0];
  expect(block).toMatch(/END \$\$;\s*$/);
  await db.exec(block!);
});

it("offers neither a generic marketing policy nor an unpublished draft and allows normal submission without either choice", async () => {
  await publish((await savePolicy("marketing")).documentId);
  const doc = (await savePolicy(recording)).documentId;
  expect(await publicRows()).toEqual({ items: [] });
  expect(await mine()).toEqual({ items: [] });
  await expect(choose(recording, doc, 1, "agreed")).rejects.toThrow("ONBOARDING_CONSENT_CHANGED");
  expect(
    await rpc(IDS.customerA, "onboarding_submit", application, 1, true, randomUUID()),
  ).toMatchObject({ status: "submitted", externalMessageSent: false });
});
it("binds separate opt-ins to the published revision and the applicant, with one immutable event per retry", async () => {
  const doc = (await savePolicy(message)).documentId;
  const rec = (await savePolicy(recording)).documentId;
  await publish(doc);
  await publish(rec);
  const request = randomUUID();
  const first = await choose(message, doc, 1, "agreed", null, request);
  expect(await choose(message, doc, 1, "agreed", null, request)).toEqual(first);
  await expect(choose(message, doc, 1, "declined", null, request)).rejects.toThrow(
    "ONBOARDING_REQUEST_CONFLICT",
  );
  await expect(choose(recording, doc, 1, "agreed")).rejects.toThrow("ONBOARDING_CONSENT_CHANGED");
  const { items } = await mine();
  expect(items).toMatchObject([
    {
      purpose: message,
      last: { id: first.eventId, revision: 1, version: "v1", decision: "agreed" },
    },
    { purpose: recording, last: null },
  ]);
  expect((await publicRows()).items.every((row) => row.last === null)).toBe(true);
  await expect(mine(IDS.customerB)).rejects.toThrow("ONBOARDING_NOT_FOUND");
  await expect(
    rpc(
      IDS.customerB,
      "onboarding_choose_consent",
      application,
      IDS.customerA,
      message,
      doc,
      1,
      "agreed",
      null,
      randomUUID(),
    ),
  ).rejects.toThrow("ONBOARDING_NOT_FOUND");
  await expect(
    asUser(db, IDS.admin, "SELECT * FROM private.onboarding_consent_events"),
  ).rejects.toThrow("permission denied");
  expect(
    (await db.query("SELECT count(*)::int count FROM private.onboarding_consent_events")).rows[0],
  ).toEqual({ count: 1 });
});
it("rejects stale versions and choice updates, preserves prior evidence, and allows withdrawal after unpublication", async () => {
  const doc = (await savePolicy(message)).documentId;
  await publish(doc);
  const first = await choose(message, doc, 1, "agreed");
  await savePolicy(message, doc, 1);
  expect((await publicRows()).items[0].policy).toMatchObject({ revision: 1, body: "합성 본문 0" });
  await publish(doc, 2, 1);
  expect((await mine()).items[0]).toMatchObject({
    policy: { revision: 2, version: "v2" },
    last: { revision: 1, decision: "agreed" },
  });
  await expect(choose(message, doc, 1, "declined", first.eventId)).rejects.toThrow(
    "ONBOARDING_CONSENT_CHANGED",
  );
  await expect(choose(message, doc, 2, "agreed", null)).rejects.toThrow(
    "ONBOARDING_CONSENT_CHANGED",
  );
  await publish(doc, 2, 2, false);
  expect(await publicRows()).toEqual({ items: [] });
  const withdrawn = await choose(message, doc, 1, "withdrawn", first.eventId);
  expect((await mine()).items[0]).toMatchObject({
    policy: null,
    last: { id: withdrawn.eventId, decision: "withdrawn", revision: 1 },
  });
  await expect(choose(message, doc, 1, "agreed", withdrawn.eventId)).rejects.toThrow(
    "ONBOARDING_CONSENT_CHANGED",
  );
  expect(
    (await db.query("SELECT decision FROM private.onboarding_consent_events ORDER BY ordinal"))
      .rows,
  ).toEqual([{ decision: "agreed" }, { decision: "withdrawn" }]);
});
