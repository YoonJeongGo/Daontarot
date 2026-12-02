// Partial PostgreSQL fixture, not official Supabase Auth or external contract proof.
import { randomUUID } from "node:crypto";
import { beforeAll, afterAll, describe, it, expect } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createBookingDb, asUser, IDS, migrationSql } from "./booking-db";
import {
  emptyOnboardingDraft,
  type OnboardingDraft,
  type OnboardingDetail,
  type OnboardingPage,
  type OnboardingSummary,
} from "@/lib/onboarding.types";
let db: PGlite;
let application: OnboardingSummary;
const q = (value: string) => `'${value.replaceAll("'", "''")}'`;
const json = (value: unknown) => `${q(JSON.stringify(value))}::jsonb`;
const draft: OnboardingDraft = {
  publicName: "합성 입점 신청자",
  publicTitle: "공개 합성 소개",
  publicIntroduction: "공개 가능한 합성 소개입니다.",
  contactName: "비공개 담당자",
  contactEmail: "private-applicant@example.invalid",
  contactPhone: "010-0000-0000",
  experience: "비공개 합성 경력",
  address: "합성 비공개 위치 A",
  addressDetail: "합성 비공개 상세 A",
  field: "tarot",
  method: "booking",
};
async function rpc<T>(user: string | null, name: string, args = ""): Promise<T> {
  return (
    (await asUser(db, user, `SELECT public.${name}(${args}) AS result`)).rows[0] as { result: T }
  ).result;
}
const save = (user: string, value: OnboardingDraft, revision = 0, requestId = randomUUID()) =>
  rpc<OnboardingSummary>(
    user,
    "onboarding_save_draft",
    `${json(value)},${revision},${q(requestId)}`,
  );
const get = (user: string, id?: string) =>
  rpc<OnboardingDetail>(user, "onboarding_get_application", id ? q(id) : "");
const submit = (user: string, row: OnboardingSummary, requestId = randomUUID(), confirmed = true) =>
  rpc<OnboardingSummary>(
    user,
    "onboarding_submit",
    `${q(row.id)},${row.revision},${confirmed},${q(requestId)}`,
  );
const review = (
  user: string,
  row: OnboardingSummary,
  status = "needs_information",
  requestId = randomUUID(),
) =>
  rpc<OnboardingSummary>(
    user,
    "onboarding_review",
    `${q(row.id)},${q(status)},'합성 검토 안내',${row.revision},${q(requestId)}`,
  );
const approve = (
  user: string,
  row: OnboardingSummary,
  requestId = randomUUID(),
  confirmed = true,
) =>
  rpc<OnboardingSummary>(
    user,
    "onboarding_approve",
    `${q(row.id)},${row.revision},30000,${confirmed},'합성 승인 안내',${q(requestId)}`,
  );
const withdraw = (user: string, row: OnboardingSummary) =>
  rpc<OnboardingSummary>(
    user,
    "onboarding_withdraw",
    `${q(row.id)},${row.revision},${q(randomUUID())}`,
  );
beforeAll(async () => {
  db = await createBookingDb();
  for (const file of [
    "20261026010000_payment_sandbox.sql",
    "20261026020000_availability_customer_blocks.sql",
    "20261026030000_reviews_presence_rankings.sql",
    "20261027010000_rank_cache_safeupdate.sql",
    "20261027020000_reference_catalog.sql",
    "20261027100000_reference_onboarding.sql",
    "20261104010000_onboarding_consultation_office.sql",
    "20261109020000_onboarding_manual_address.sql",
  ])
    await db.exec(migrationSql(file));
}, 60000);
afterAll(async () => {
  await db?.close();
});
describe("counselor onboarding SQL / isolated partial DB", () => {
  it("starts without an application, excludes unsubmitted drafts from admin, and accepts incomplete private drafts", async () => {
    expect(await get(IDS.customerA)).toMatchObject({
      application: null,
      events: [],
      existingCounselors: [],
    });
    application = await save(IDS.customerA, emptyOnboardingDraft);
    expect(application).toMatchObject({
      status: "draft",
      revision: 1,
      counselorId: null,
      contractExecuted: false,
      externalMessageSent: false,
    });
    expect((await get(IDS.customerA)).application?.draft).toEqual(emptyOnboardingDraft);
    expect(await rpc<OnboardingPage>(IDS.admin, "onboarding_admin_list")).toMatchObject({
      items: [],
      total: 0,
    });
    await expect(get(IDS.admin, application.id)).rejects.toThrow("ONBOARDING_NOT_FOUND");
    await expect(submit(IDS.customerA, application)).rejects.toThrow("ONBOARDING_INCOMPLETE");
  });
  it("persists only caller draft and handles duplicate and changed request payloads safely", async () => {
    const id = randomUUID();
    const old = application;
    application = await save(IDS.customerA, draft, old.revision, id);
    expect(await save(IDS.customerA, draft, old.revision, id)).toEqual(application);
    await expect(
      save(IDS.customerA, { ...draft, publicName: "다른 값" }, old.revision, id),
    ).rejects.toThrow("ONBOARDING_REQUEST_CONFLICT");
    await expect(save(IDS.customerA, draft, old.revision)).rejects.toThrow("ONBOARDING_CONFLICT");
    expect((await get(IDS.customerB)).application).toBeNull();
    for (const user of [IDS.customerB, IDS.tarotist, IDS.ops])
      await expect(get(user, application.id)).rejects.toThrow("ONBOARDING_NOT_FOUND");
  });
  it("rejects unsupported services, shape injection and attempts by existing counselors", async () => {
    await expect(
      save(IDS.customerB, { ...draft, field: "saju" } as unknown as OnboardingDraft),
    ).rejects.toThrow("ONBOARDING_UNSUPPORTED_SERVICE");
    await expect(
      rpc(
        IDS.customerB,
        "onboarding_save_draft",
        `${json({ ...draft, ownerId: IDS.customerA })},0,${q(randomUUID())}`,
      ),
    ).rejects.toThrow("ONBOARDING_INVALID");
    await expect(save(IDS.tarotist, draft)).rejects.toThrow("ONBOARDING_ALREADY_COUNSELOR");
    expect((await get(IDS.tarotist)).existingCounselors[0]).toMatchObject({ id: IDS.tarotistId });
  });
  it("requires consent and submission never grants counselor or administrator authority", async () => {
    await expect(submit(IDS.customerA, application, randomUUID(), false)).rejects.toThrow(
      "ONBOARDING_CONFIRM_REQUIRED",
    );
    const old = application;
    const id = randomUUID();
    application = await submit(IDS.customerA, old, id);
    expect(await submit(IDS.customerA, old, id)).toEqual(application);
    expect(application.status).toBe("submitted");
    expect(
      (await db.query(`SELECT id FROM public.tarotists WHERE user_id=${q(IDS.customerA)}`)).rows,
    ).toHaveLength(0);
    expect(
      (
        await db.query(
          `SELECT role FROM public.user_roles WHERE user_id=${q(IDS.customerA)} AND role='admin'`,
        )
      ).rows,
    ).toHaveLength(0);
    const admin = await get(IDS.admin, application.id);
    expect(admin.application?.submittedSnapshot).toEqual(draft);
    expect(JSON.stringify(await rpc(IDS.admin, "onboarding_admin_list"))).not.toContain(
      draft.contactEmail,
    );
    await expect(save(IDS.customerA, draft, application.revision)).rejects.toThrow(
      "ONBOARDING_TRANSITION",
    );
  });
  it("authorizes actual admin review only, with immutable prior submission and stale-write rejection", async () => {
    for (const user of [IDS.customerA, IDS.customerB, IDS.tarotist, IDS.ops]) {
      await expect(rpc(user, "onboarding_admin_list")).rejects.toThrow("ONBOARDING_FORBIDDEN");
      await expect(review(user, application)).rejects.toThrow("ONBOARDING_FORBIDDEN");
      await expect(approve(user, application)).rejects.toThrow("ONBOARDING_FORBIDDEN");
    }
    const old = application;
    application = await review(IDS.admin, application);
    await expect(review(IDS.admin, old, "rejected")).rejects.toThrow("ONBOARDING_CONFLICT");
    const amended = {
      ...draft,
      publicIntroduction: "보완된 공개 소개",
      contactEmail: "new-private@example.invalid",
      address: "합성 비공개 위치 B",
      addressDetail: null,
    };
    application = await save(IDS.customerA, amended, application.revision);
    expect((await get(IDS.customerA)).application?.draft).toEqual(amended);
    expect((await get(IDS.admin, application.id)).application?.draft).toEqual(draft);
    expect((await get(IDS.admin, application.id)).application?.submittedSnapshot).toEqual(draft);
    await expect(approve(IDS.admin, application)).rejects.toThrow("ONBOARDING_TRANSITION");
    application = await submit(IDS.customerA, application);
    const snapshots = await db.query(
      `SELECT snapshot FROM private.counselor_application_events WHERE application_id=${q(application.id)} AND action='submitted' ORDER BY id`,
    );
    expect(
      snapshots.rows.map((r) => (r as { snapshot: OnboardingDraft }).snapshot.contactEmail),
    ).toEqual([draft.contactEmail, amended.contactEmail]);
    expect(
      snapshots.rows.map((r) => (r as { snapshot: OnboardingDraft }).snapshot.address),
    ).toEqual([draft.address, amended.address]);
  });
  it("explicit approval creates exactly one inactive profile bound to the applicant without private contacts or role grants", async () => {
    await expect(approve(IDS.admin, application, randomUUID(), false)).rejects.toThrow(
      "ONBOARDING_CONFIRM_REQUIRED",
    );
    const old = application;
    const requestId = randomUUID();
    application = await approve(IDS.admin, old, requestId);
    expect(application).toMatchObject({
      status: "approved",
      profileActive: false,
      contractExecuted: false,
      externalMessageSent: false,
    });
    expect(await approve(IDS.admin, old, requestId)).toEqual(application);
    await expect(approve(IDS.admin, old)).rejects.toThrow("ONBOARDING_CONFLICT");
    const rows = await db.query(`SELECT * FROM public.tarotists WHERE user_id=${q(IDS.customerA)}`);
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0]).toMatchObject({
      id: application.counselorId,
      is_active: false,
      price_30min: 30000,
      name: draft.publicName,
      bio: "보완된 공개 소개",
    });
    expect(JSON.stringify(rows.rows)).not.toContain("private");
    const presentation = await db.query("SELECT to_jsonb(t) data FROM private.catalog_profiles t");
    for (const privateField of [draft.address!, draft.addressDetail!, "합성 비공개 위치 B"]) {
      expect(JSON.stringify([rows.rows, presentation.rows])).not.toContain(privateField);
    }
    expect(
      (await db.query(`SELECT role FROM public.user_roles WHERE user_id=${q(IDS.customerA)}`)).rows,
    ).toHaveLength(0);
    const publicList = await rpc<{ items: { id: string }[] }>(null, "list_catalog_counselors");
    expect(publicList.items.some((item) => item.id === application.counselorId)).toBe(false);
    const management = await rpc<{ counselors: { id: string }[] }>(
      IDS.customerA,
      "get_catalog_management",
    );
    expect(management.counselors.some((item) => item.id === application.counselorId)).toBe(true);
    await expect(withdraw(IDS.customerA, application)).rejects.toThrow("ONBOARDING_TRANSITION");
  });
  it("preserves private table boundaries for admin and denies anonymous application APIs", async () => {
    for (const table of [
      "counselor_applications",
      "counselor_application_events",
      "counselor_application_requests",
    ])
      await expect(asUser(db, IDS.admin, `SELECT * FROM private.${table}`)).rejects.toThrow(
        /permission denied/,
      );
    await expect(rpc(null, "onboarding_get_application")).rejects.toThrow(/permission denied/);
    await expect(rpc(null, "onboarding_admin_list")).rejects.toThrow(/permission denied/);
  });
  it("supports rejection, draft correction and withdrawal without losing earlier events", async () => {
    let row = await save(IDS.customerB, draft);
    row = await submit(IDS.customerB, row);
    row = await review(IDS.admin, row, "rejected");
    row = await save(IDS.customerB, { ...draft, publicName: "새로운 합성 활동명" }, row.revision);
    row = await submit(IDS.customerB, row);
    row = await withdraw(IDS.customerB, row);
    const result = await get(IDS.customerB);
    expect(result.application?.status).toBe("withdrawn");
    expect(result.events.map((event) => event.action)).toEqual([
      "draft_saved",
      "submitted",
      "rejected",
      "draft_saved",
      "submitted",
      "withdrawn",
    ]);
  });
  it("limits resubmissions without deleting review history", async () => {
    let row = (await get(IDS.customerB)).application!;
    for (let i = 0; i < 3; i++) {
      const saved = await save(IDS.customerB, draft, row.revision);
      const submitted = await submit(IDS.customerB, saved);
      row = { ...row, ...(await withdraw(IDS.customerB, submitted)) };
    }
    const saved = await save(IDS.customerB, draft, row.revision);
    await expect(submit(IDS.customerB, saved)).rejects.toThrow("ONBOARDING_RATE_LIMIT");
    expect(
      (await rpc<OnboardingPage>(IDS.admin, "onboarding_admin_list", "'approved'")).items.map(
        (item) => item.id,
      ),
    ).toEqual([application.id]);
  });
});
