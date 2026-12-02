// Isolated partial DB regression. Official Auth and independent-connection evidence is separate.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createBookingDb, IDS, migrationSql, seedBooking } from "./booking-db";
import type { PublicationDetail } from "@/lib/publication.types";
let db: PGlite;
let counselorId: string;
const q = (v: string) => `'${v.replaceAll("'", "''")}'`;
async function rpc<T>(actor: string | null, name: string, args = ""): Promise<T> {
  return (
    (await asUser(db, actor, `SELECT public.${name}(${args}) AS value`)).rows[0] as { value: T }
  ).value;
}
const get = (actor = IDS.admin, id = counselorId) =>
  rpc<PublicationDetail>(actor, "publication_get", q(id));
const change = (
  view: PublicationDetail,
  active: boolean,
  actor = IDS.admin,
  request = randomUUID(),
  reason = "합성 검토 후 공개 변경",
) =>
  rpc<PublicationDetail>(
    actor,
    "publication_set_state",
    `${q(view.counselorId)},${active},${view.revision},${q(view.reviewToken)},${q(reason)},true,${q(request)}`,
  );
beforeAll(async () => {
  db = await createBookingDb();
  for (const file of [
    "20261026010000_payment_sandbox.sql",
    "20261026020000_availability_customer_blocks.sql",
    "20261026030000_reviews_presence_rankings.sql",
    "20261027010000_rank_cache_safeupdate.sql",
    "20261027020000_reference_catalog.sql",
    "20261027050000_reference_catalog_extensions.sql",
    "20261027100000_reference_onboarding.sql",
    "20261028010000_reference_publication.sql",
  ])
    await db.exec(migrationSql(file));
  const draft = {
    publicName: "합성 공개 신청자",
    publicTitle: "합성 소개 제목",
    publicIntroduction: "준비된 공개 소개 본문입니다.",
    contactName: "비공개 담당자",
    contactEmail: "private@example.invalid",
    contactPhone: "010-0000-0000",
    experience: "비공개 경력",
    field: "tarot",
    method: "booking",
  };
  const application = await rpc<{ id: string; revision: number }>(
    IDS.customerA,
    "onboarding_save_draft",
    `${q(JSON.stringify(draft))}::jsonb,0,${q(randomUUID())}`,
  );
  const submitted = await rpc<{ id: string; revision: number }>(
    IDS.customerA,
    "onboarding_submit",
    `${q(application.id)},${application.revision},true,${q(randomUUID())}`,
  );
  const approved = await rpc<{ counselorId: string }>(
    IDS.admin,
    "onboarding_approve",
    `${q(application.id)},${submitted.revision},30000,true,'합성 승인 검토',${q(randomUUID())}`,
  );
  counselorId = approved.counselorId;
}, 60000);
afterAll(async () => {
  await db?.close();
});
describe("explicit counselor publication", () => {
  it("keeps approved inactive owner management private and distinguishes empty schedules", async () => {
    const own = await get(IDS.customerA);
    expect(own).toMatchObject({
      active: false,
      approvalState: "approved",
      weekly: [],
      missing: [],
      isAdmin: false,
    });
    expect(own.profile.introduction).toBe("준비된 공개 소개 본문입니다.");
    expect(JSON.stringify(own)).not.toContain("private@example.invalid");
    await expect(get(IDS.customerB)).rejects.toThrow("PUBLICATION_NOT_FOUND");
    await expect(rpc(null, "publication_get", q(counselorId))).rejects.toThrow("permission denied");
    await expect(rpc(IDS.customerB, "get_catalog_counselor", q(counselorId))).rejects.toThrow();
    for (const actor of [IDS.customerA, IDS.customerB, IDS.ops])
      await expect(rpc(actor, "publication_list")).rejects.toThrow("PUBLICATION_FORBIDDEN");
  });
  it("rejects self, ops and customer publication even with complete data", async () => {
    const view = await get();
    for (const actor of [IDS.customerA, IDS.customerB, IDS.ops])
      await expect(change(view, true, actor)).rejects.toThrow("PUBLICATION_FORBIDDEN");
    expect((await get()).active).toBe(false);
  });
  it("prevents table and legacy SECURITY DEFINER bypass, including API service role", async () => {
    // Deliberately permissive legacy policy/RPC proves the trigger is an independent boundary.
    await db.exec(`CREATE POLICY test_legacy_update ON public.tarotists FOR UPDATE TO authenticated USING(true) WITH CHECK(true);
      CREATE FUNCTION public.test_legacy_activate(_id uuid) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path=public AS $$UPDATE public.tarotists SET is_active=true WHERE id=_id$$;
      GRANT EXECUTE ON FUNCTION public.test_legacy_activate(uuid) TO authenticated;`);
    for (const actor of [IDS.admin, IDS.customerA]) {
      await expect(
        asUser(db, actor, `UPDATE public.tarotists SET is_active=true WHERE id=${q(counselorId)}`),
      ).rejects.toThrow("PUBLICATION_EXPLICIT_REQUIRED");
      await expect(rpc(actor, "test_legacy_activate", q(counselorId))).rejects.toThrow(
        "PUBLICATION_EXPLICIT_REQUIRED",
      );
    }
    await db.exec("BEGIN; SET LOCAL ROLE service_role");
    try {
      await expect(
        db.exec(`UPDATE public.tarotists SET is_active=true WHERE id=${q(counselorId)}`),
      ).rejects.toThrow("PUBLICATION_EXPLICIT_REQUIRED");
    } finally {
      await db.exec("ROLLBACK");
    }
    await expect(
      asUser(
        db,
        IDS.admin,
        "INSERT INTO private.counselor_publication_commands VALUES(txid_current(),gen_random_uuid(),auth.uid(),true)",
      ),
    ).rejects.toThrow("permission denied");
  });
  it("rejects stale reviewed profile, missing introduction and unpublished unapproved profiles", async () => {
    const stale = await get();
    await db.query(
      "UPDATE private.catalog_profiles SET introduction='',revision=revision+1 WHERE counselor_id=$1",
      [counselorId],
    );
    await expect(change(stale, true)).rejects.toThrow("PUBLICATION_CONFLICT");
    const missing = await get();
    expect(missing.missing).toContain("소개 본문");
    await expect(change(missing, true)).rejects.toThrow("PUBLICATION_INCOMPLETE");
    await db.query(
      "UPDATE private.catalog_profiles SET introduction='검토할 합성 소개 본문',revision=revision+1 WHERE counselor_id=$1",
      [counselorId],
    );
    const id = randomUUID();
    await db.query(
      "INSERT INTO public.tarotists(id,user_id,slug,name,title,specialty,bio,price_30min,is_active) VALUES($1,$2,$3,'미승인','제목','타로','소개',30000,false)",
      [id, IDS.customerB, id],
    );
    expect((await get(IDS.admin, id)).missing).toContain("승인된 입점 신청");
    await expect(change(await get(IDS.admin, id), true)).rejects.toThrow("PUBLICATION_INCOMPLETE");
  });
  it("publishes explicitly without fake slots and deduplicates response-loss retries", async () => {
    const old = await get();
    const request = randomUUID();
    const published = await change(old, true, IDS.admin, request);
    expect(published).toMatchObject({ active: true, revision: old.revision + 1, weekly: [] });
    expect(await change(old, true, IDS.admin, request)).toEqual(published);
    await expect(change(old, false, IDS.admin, request)).rejects.toThrow(
      "PUBLICATION_REQUEST_CONFLICT",
    );
    expect(published.history).toHaveLength(1);
    expect(published.history[0]).toMatchObject({
      actorId: IDS.admin,
      previousActive: false,
      nextActive: true,
    });
    expect(await rpc(IDS.customerB, "get_catalog_counselor", q(counselorId))).toMatchObject({
      id: counselorId,
    });
    expect(
      (
        await asUser(
          db,
          IDS.customerB,
          `SELECT * FROM public.get_available_booking_slots(${q(counselorId)},'2099-01-05',30)`,
        )
      ).rows,
    ).toEqual([]);
    await expect(change(old, false)).rejects.toThrow("PUBLICATION_CONFLICT");
  });
  it("rejects changed schedule snapshots and permits actual booking only after a real schedule", async () => {
    const stale = await get();
    await db.query(
      "INSERT INTO public.tarotist_availability(tarotist_id,day_of_week,start_time,end_time) SELECT $1,d,'09:00','18:00' FROM generate_series(0,6)d",
      [counselorId],
    );
    await expect(change(stale, false)).rejects.toThrow("PUBLICATION_CONFLICT");
    await seedBooking(db, {
      tarotist_id: counselorId,
      user_id: IDS.customerB,
      party_size: 1,
      price: 30000,
    });
    expect(
      (await asUser(db, IDS.customerB, `SELECT id FROM public.bookings WHERE id=${q(IDS.booking)}`))
        .rows,
    ).toHaveLength(1);
  });
  it("removes public discovery and new booking after stop while retaining existing relationship and cancellation", async () => {
    const stopped = await change(await get(), false);
    expect(stopped).toMatchObject({
      active: false,
      history: expect.arrayContaining([expect.objectContaining({ nextActive: false })]),
    });
    await expect(rpc(IDS.customerB, "get_catalog_counselor", q(counselorId))).rejects.toThrow();
    const listing = await rpc<{ items: { id: string }[] }>(
      IDS.customerB,
      "list_catalog_counselors",
    );
    expect(listing.items.some((item) => item.id === counselorId)).toBe(false);
    const recommendations = await rpc<{ items: { id: string }[] }>(
      IDS.customerB,
      "list_catalog_discovery",
    );
    expect(recommendations.items.some((item) => item.id === counselorId)).toBe(false);
    await db.query(
      "UPDATE private.community_rank_cache SET payload=$1::jsonb,dirty=false,generated_at=now()",
      [JSON.stringify([{ tarotistId: counselorId, rank: 1 }])],
    );
    const ranks = await rpc<{ hot: { items: unknown[] }; top: { items: unknown[] } }>(
      IDS.customerB,
      "get_tarotist_discovery",
    );
    expect(ranks.hot.items).toEqual([]);
    expect(ranks.top.items).toEqual([]);
    expect(
      (
        await asUser(
          db,
          IDS.customerB,
          `SELECT id,name FROM public.tarotists WHERE id=${q(counselorId)}`,
        )
      ).rows,
    ).toHaveLength(1);
    expect(
      (
        await asUser(
          db,
          IDS.unrelatedTarotist,
          `SELECT id FROM public.tarotists WHERE id=${q(counselorId)}`,
        )
      ).rows,
    ).toHaveLength(0);
    await expect(
      seedBooking(db, {
        id: randomUUID(),
        tarotist_id: counselorId,
        user_id: IDS.customerB,
        booking_time: "11:00",
        price: 30000,
        party_size: 1,
      }),
    ).rejects.toThrow();
    await rpc(IDS.customerB, "cancel_booking", q(IDS.booking));
    expect(
      (
        await asUser(
          db,
          IDS.customerB,
          `SELECT status FROM public.bookings WHERE id=${q(IDS.booking)}`,
        )
      ).rows[0],
    ).toMatchObject({ status: "cancelled" });
    expect((await get(IDS.customerA)).history).toHaveLength(2);
  });
  it("retains a historical customer's review rights after publication stops", async () => {
    const historical = randomUUID();
    // Partial in-memory historical fixture only: no real elapsed consultation or
    // payment is claimed. All triggers are restored before authenticated calls.
    await db.exec("ALTER TABLE public.bookings DISABLE TRIGGER USER");
    try {
      await db.query(
        "INSERT INTO public.bookings(id,user_id,tarotist_id,booking_date,booking_time,duration_min,price,party_size,status,payment_status,payment_environment,completed_at) VALUES($1,$2,$3,current_date-5,'10:00',30,30000,1,'completed','paid','live',now()-interval '4 days')",
        [historical, IDS.customerB, counselorId],
      );
    } finally {
      await db.exec("ALTER TABLE public.bookings ENABLE TRIGGER USER");
    }
    expect((await get()).active).toBe(false);
    const saved = await rpc<{ id: string }>(
      IDS.customerB,
      "save_booking_review",
      `${q(historical)},5,'공개 중단 이후에도 남기는 합성 후기'`,
    );
    expect(await rpc(IDS.customerB, "get_my_booking_review", q(historical))).toMatchObject({
      review: { id: saved.id, rating: 5 },
    });
    await expect(rpc(IDS.customerA, "get_my_booking_review", q(historical))).rejects.toThrow(
      "owner",
    );
    expect(
      await rpc(
        IDS.customerA,
        "reply_to_consultation_review",
        `${q(saved.id)},'기존 이용 고객의 후기 답글'`,
      ),
    ).toMatchObject({ saved: true });
  });
});
