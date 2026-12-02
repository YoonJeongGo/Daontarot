import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { emptyOnboardingDraft } from "@/lib/onboarding.types";
import { asUser, createBookingDb, IDS, migrationSql } from "./booking-db";

type Draft = Record<string, unknown>;
type Receipt = { id: string; revision: number };
let db: PGlite;
const quote = (value: string) => `'${value.replaceAll("'", "''")}'`;
const priorId = randomUUID();
let original: Receipt;
const legacy = { ...emptyOnboardingDraft, hasConsultationOffice: false };
async function save(draft: Draft, rev: number, id = randomUUID()) {
  const response = await asUser(
    db,
    IDS.customerA,
    `SELECT public.onboarding_save_draft(${quote(JSON.stringify(draft))}::jsonb,${rev},${quote(id)}) result`,
  );
  return (response.rows[0] as { result: Receipt }).result;
}
async function stored() {
  return (
    await db.query<{ draft: Draft }>(
      "SELECT draft FROM private.counselor_applications WHERE owner_id=$1",
      [IDS.customerA],
    )
  ).rows[0].draft;
}
async function oldRecords() {
  return Promise.all(
    [
      "counselor_applications",
      "counselor_application_requests",
      "counselor_application_events",
    ].map(
      async (table) =>
        (await db.query(`SELECT to_jsonb(t) FROM private.${table} t ORDER BY to_jsonb(t)::text`))
          .rows,
    ),
  );
}
let migrationPreserved: boolean;
beforeAll(async () => {
  db = await createBookingDb();
  await db.exec(migrationSql("20261027100000_reference_onboarding.sql"));
  await db.exec(migrationSql("20261104010000_onboarding_consultation_office.sql"));
  original = await save(legacy, 0, priorId);
  const before = await oldRecords();
  await db.exec(migrationSql("20261109020000_onboarding_manual_address.sql"));
  migrationPreserved = JSON.stringify(before) === JSON.stringify(await oldRecords());
}, 60_000);
afterAll(async () => {
  await db?.close();
});

describe("private manual address persistence", () => {
  it("preserves all existing rows and replays a pre-migration receipt for an omitted address", async () => {
    expect(migrationPreserved).toBe(true);
    expect(await stored()).toEqual(legacy);
    expect(await save(legacy, 0, priorId)).toEqual(original);
  });
  it("compares the original normalized request before merging omitted answers, without writing address text to receipts", async () => {
    const address = "합성 위치 표식",
      addressDetail = "합성 상세 표식",
      id = randomUUID();
    const row = await save(
      { ...legacy, address: "　" + address + "　", addressDetail },
      original.revision,
      id,
    );
    expect(await stored()).toEqual({ ...legacy, address, addressDetail });
    const receipts = await db.query<{ payload: unknown[]; response: Receipt }>(
      "SELECT payload,response FROM private.counselor_application_requests WHERE request_id=$1",
      [id],
    );
    expect(receipts.rows[0].payload).toEqual([
      "address-v1",
      expect.stringMatching(/^[a-f0-9]{64}$/),
    ]);
    expect(JSON.stringify(receipts.rows)).not.toContain(addressDetail);
    expect(JSON.stringify(receipts.rows)).not.toContain(address);
    const omittedId = randomUUID();
    const omitted = await save({ ...emptyOnboardingDraft }, row.revision, omittedId);
    expect(await stored()).toEqual({ ...legacy, address, addressDetail });
    const cleared = await save({ ...legacy, addressDetail: "　 " }, omitted.revision);
    expect(await stored()).toEqual({ ...legacy, address, addressDetail: null });
    const stable = await oldRecords();
    expect(await save({ ...legacy, address, addressDetail }, original.revision, id)).toEqual(row);
    expect(await save({ ...emptyOnboardingDraft }, row.revision, omittedId)).toEqual(omitted);
    await expect(
      save({ ...emptyOnboardingDraft, address }, row.revision, omittedId),
    ).rejects.toThrow("ONBOARDING_REQUEST_CONFLICT");
    await expect(save({ ...legacy, addressDetail: null }, original.revision, id)).rejects.toThrow(
      "ONBOARDING_REQUEST_CONFLICT",
    );
    await expect(save({ ...legacy, address: null }, row.revision)).rejects.toThrow(
      "ONBOARDING_CONFLICT",
    );
    expect(await oldRecords()).toEqual(stable);
    await save({ ...emptyOnboardingDraft, address: null }, cleared.revision);
    expect(await stored()).toEqual({ ...legacy, address: null, addressDetail: null });
  });
  it("rejects invalid single-line input and allows 200 Unicode code points in either field", async () => {
    const prior = await oldRecords();
    for (const key of ["address", "addressDetail"]) {
      for (const value of [
        1,
        false,
        {},
        [],
        "나".repeat(201),
        "🙂".repeat(201),
        "가\n",
        "\u0085",
        "가\u2029나",
      ]) {
        await expect(save({ ...legacy, [key]: value }, 0)).rejects.toThrow("ONBOARDING_INVALID");
      }
      const v = "🙂".repeat(200);
      const response = await db.query<{ draft: Draft }>(
        "select private.onboarding_validate($1::jsonb) draft",
        [JSON.stringify({ ...legacy, [key]: "　" + v + " " })],
      );
      expect(response.rows[0].draft[key]).toBe(v);
    }
    expect(await oldRecords()).toEqual(prior);
  });
});
