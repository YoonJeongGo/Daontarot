import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asUser, createBookingDb, IDS, migrationSql } from "./booking-db";

// Partial, in-memory PostgreSQL fixture. Calls use the authenticated actor;
// the fixture connection is used only to inspect migration effects and events.
type Data = Record<string, unknown>;
type Summary = { id: string; revision: number; hasConsultationOffice?: boolean | null };
type Detail = { application: { draft: Data; submittedSnapshot: Data | null } };
const office = "hasConsultationOffice";
const base = {
  publicName: "합성 신청자",
  publicTitle: "타로",
  publicIntroduction: "합성 소개",
  contactName: "신청 담당",
  contactEmail: "office-test@example.invalid",
  contactPhone: "",
  experience: "",
  field: "tarot",
  method: "booking",
};
const quote = (v: string) => `'${v.replaceAll("'", "''")}'`;
let db: PGlite;
async function rpc<T>(actor: string, name: string, args: string) {
  const result = await asUser(db, actor, `SELECT public.${name}(${args}) AS result`);
  return (result.rows[0] as { result: T }).result;
}
const save = (actor: string, data: Data, rev: number, id = randomUUID()) =>
  rpc<Summary>(
    actor,
    "onboarding_save_draft",
    `${quote(JSON.stringify(data))}::jsonb,${rev},${quote(id)}`,
  );
const get = (actor: string, id: string) =>
  rpc<Detail>(actor, "onboarding_get_application", quote(id));
const submit = (actor: string, row: Summary) =>
  rpc<Summary>(
    actor,
    "onboarding_submit",
    `${quote(row.id)},${row.revision},true,${quote(randomUUID())}`,
  );
const amend = (row: Summary) =>
  rpc<Summary>(
    IDS.admin,
    "onboarding_review",
    `${quote(row.id)},'needs_information','합성 보완',${row.revision},${quote(randomUUID())}`,
  );

const records = async () =>
  Promise.all(
    [
      "counselor_applications",
      "counselor_application_events",
      "counselor_application_requests",
    ].map(
      async (table) =>
        (
          await db.query(
            `SELECT to_jsonb(t) AS row FROM private.${table} t ORDER BY to_jsonb(t)::text`,
          )
        ).rows,
    ),
  );
const privileges = async () =>
  (
    await db.query(`SELECT oid, proname, proowner, proacl, prosecdef, provolatile, proconfig
  FROM pg_proc WHERE oid IN ('public.onboarding_save_draft(jsonb,integer,uuid)'::regprocedure,
  'private.onboarding_validate(jsonb,boolean)'::regprocedure) ORDER BY oid`)
  ).rows;
const publicData = async () =>
  Promise.all(
    ["tarotists", "profiles", "user_roles", "bookings"].map(
      async (table) =>
        (
          await db.query(
            `SELECT to_jsonb(t) AS row FROM public.${table} t ORDER BY to_jsonb(t)::text`,
          )
        ).rows,
    ),
  );

const priorRequest = randomUUID();
let priorSave: Summary, priorSubmission: Summary;
let before: Awaited<ReturnType<typeof records>>, after: typeof before;
let beforeAcl: Awaited<ReturnType<typeof privileges>>, afterAcl: typeof beforeAcl;
let publicBaseline: Awaited<ReturnType<typeof publicData>>;
beforeAll(async () => {
  db = await createBookingDb();
  await db.exec(migrationSql("20261027100000_reference_onboarding.sql"));
  priorSave = await save(IDS.customerA, base, 0, priorRequest);
  priorSubmission = await submit(IDS.customerA, priorSave);
  before = await records();
  beforeAcl = await privileges();
  publicBaseline = await publicData();
  await db.exec(migrationSql("20261104010000_onboarding_consultation_office.sql"));
  after = await records();
  afterAcl = await privileges();
}, 60_000);
afterAll(async () => {
  await db?.close();
});

describe("optional office answer / private application SQL", () => {
  it("preserves old submitted rows, events, receipt replay, function OIDs, grants and security configuration", async () => {
    expect(after).toEqual(before);
    expect(afterAcl).toEqual(beforeAcl);
    expect(await save(IDS.customerA, base, 0, priorRequest)).toEqual(priorSave);
    expect((await get(IDS.customerA, priorSave.id)).application.draft).not.toHaveProperty(office);
    expect((await get(IDS.admin, priorSave.id)).application.submittedSnapshot).not.toHaveProperty(
      office,
    );
  });

  it("rejects string, number, array, object and private/authority field injection without any application write", async () => {
    const start = await records();
    for (const invalid of ["false", "", 0, 1, [], {}]) {
      await expect(save(IDS.customerB, { ...base, [office]: invalid }, 0)).rejects.toThrow(
        "ONBOARDING_INVALID",
      );
    }
    for (const injected of [
      { address: "합성 주소" },
      { ownerId: IDS.customerA },
      { status: "approved" },
    ]) {
      await expect(
        save(IDS.customerB, { ...base, [office]: false, ...injected }, 0),
      ).rejects.toThrow("ONBOARDING_INVALID");
    }
    expect(await records()).toEqual(start);
  });

  it("retains an existing choice on full-form legacy saves, binds receipts to the original input, and refuses stale edits", async () => {
    const revised = { ...base, publicTitle: "보완된 제목" };
    let row = await amend(priorSubmission);
    row = await save(IDS.customerA, revised, row.revision);
    expect(row).not.toHaveProperty(office);
    expect((await get(IDS.customerA, row.id)).application.draft).toEqual(revised);
    row = await save(IDS.customerA, { ...revised, [office]: true }, row.revision);
    expect(row[office]).toBe(true);

    const legacyRequest = randomUUID();
    const legacyRevision = row.revision;
    const legacyReceipt = await save(IDS.customerA, revised, legacyRevision, legacyRequest);
    expect(legacyReceipt[office]).toBe(true);
    const no = await save(IDS.customerA, { ...revised, [office]: false }, legacyReceipt.revision);
    expect(no[office]).toBe(false);
    const current = await records();
    expect(await save(IDS.customerA, revised, legacyRevision, legacyRequest)).toEqual(
      legacyReceipt,
    );
    // Even an explicit answer equal to the old merged value is a different request.
    for (const value of [true, false, null]) {
      await expect(
        save(IDS.customerA, { ...revised, [office]: value }, legacyRevision, legacyRequest),
      ).rejects.toThrow("ONBOARDING_REQUEST_CONFLICT");
    }
    await expect(
      save(IDS.customerA, { ...revised, [office]: true }, legacyReceipt.revision),
    ).rejects.toThrow("ONBOARDING_CONFLICT");
    expect(await records()).toEqual(current);
    expect((await get(IDS.customerA, no.id)).application.draft).toEqual({
      ...revised,
      [office]: false,
    });
    expect((await get(IDS.admin, no.id)).application.draft).toEqual(base);
  });

  it("submits explicit no, retains each submission's snapshot after a private clear, and keeps the field out of the list and public data", async () => {
    let row = await save(IDS.customerB, { ...base, [office]: false }, 0);
    for (const actor of [IDS.customerA, IDS.admin, IDS.ops, IDS.tarotist]) {
      await expect(get(actor, row.id)).rejects.toThrow("ONBOARDING_NOT_FOUND");
      await expect(submit(actor, row)).rejects.toThrow("ONBOARDING_NOT_FOUND");
    }
    row = await submit(IDS.customerB, row);
    expect((await get(IDS.admin, row.id)).application.submittedSnapshot?.[office]).toBe(false);
    for (const actor of [IDS.customerA, IDS.ops, IDS.tarotist]) {
      await expect(get(actor, row.id)).rejects.toThrow("ONBOARDING_NOT_FOUND");
    }
    await expect(save(IDS.customerB, { ...base, [office]: null }, row.revision)).rejects.toThrow(
      "ONBOARDING_TRANSITION",
    );
    row = await amend(row);
    row = await save(IDS.customerB, { ...base, [office]: null }, row.revision);
    expect(row).toHaveProperty(office, null);
    row = await save(IDS.customerB, base, row.revision);
    expect((await get(IDS.customerB, row.id)).application.draft).toHaveProperty(office, null);
    const admin = (await get(IDS.admin, row.id)).application;
    expect(admin.draft[office]).toBe(false);
    expect(admin.submittedSnapshot?.[office]).toBe(false);
    row = await submit(IDS.customerB, row);
    expect((await get(IDS.admin, row.id)).application.submittedSnapshot).toHaveProperty(
      office,
      null,
    );
    const history = await db.query(
      `SELECT snapshot FROM private.counselor_application_events WHERE application_id=${quote(row.id)} AND action='submitted' ORDER BY id`,
    );
    expect(history.rows.map((r) => (r as { snapshot: Data }).snapshot[office])).toEqual([
      false,
      null,
    ]);
    const list = await rpc<unknown>(IDS.admin, "onboarding_admin_list", "");
    expect(JSON.stringify(list)).not.toContain(office);
    expect(await publicData()).toEqual(publicBaseline);
  });
});
