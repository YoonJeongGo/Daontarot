import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createBookingDb, IDS, migrationSql } from "./booking-db";
import type { FortuneRecord } from "@/lib/fortune";
let db: PGlite;
beforeEach(async () => {
  db = await createBookingDb();
  await db.exec(migrationSql("20261029030000_reference_fortune_records.sql"));
});
afterEach(async () => {
  await db?.close();
});
const literal = (value: unknown) => "'" + JSON.stringify(value).replaceAll("'", "''") + "'::jsonb";
const base = {
  label: "개인 입력",
  calendar: "solar",
  people: [{ birthDate: "2000-02-29", birthTime: null, sex: "unspecified" }],
  relationship: null,
  consent: true,
};
async function rpc<T>(actor: string | null, query: string): Promise<T> {
  return ((await asUser(db, actor, `SELECT ${query} value`)).rows[0] as { value: T }).value;
}
const save = (
  actor = IDS.customerA,
  input: unknown = base,
  id: string | null = null,
  revision = 0,
  request = "40000000-0000-4000-8000-000000000001",
  kind = "daily",
) =>
  rpc<{ record: FortuneRecord; actorId: string; duplicate: boolean }>(
    actor,
    `public.fortune_record_save(${id ? "'" + id + "'" : "NULL"},'${kind}',${literal(input)},${revision},'${request}')`,
  );
describe("fortune SQL subset (official Auth checked separately)", () => {
  it("saves/reads/edits both kinds without a fabricated result and without exposing birth data in lists", async () => {
    const created = await save();
    expect(created.record).toMatchObject({
      kind: "daily",
      input: base,
      resultStatus: "calculation_unavailable",
      result: null,
      revision: 1,
    });
    const listed = await rpc<{ actorId: string; items: unknown[] }>(
      IDS.customerA,
      "public.fortune_record_list('daily')",
    );
    expect(listed.items).toHaveLength(1);
    expect(JSON.stringify(listed)).not.toContain("2000-02-29");
    expect(
      await rpc(IDS.customerA, `public.fortune_record_get('${created.record.id}')`),
    ).toMatchObject({ actorId: IDS.customerA, record: created.record });
    const changed = await save(
      IDS.customerA,
      { ...base, label: "수정", people: [{ ...base.people[0], birthTime: "23:59" }] },
      created.record.id,
      1,
      "40000000-0000-4000-8000-000000000002",
    );
    expect(changed.record.revision).toBe(2);
    const pair = await save(
      IDS.customerA,
      { ...base, people: [base.people[0], base.people[0]], relationship: "friend" },
      null,
      0,
      "40000000-0000-4000-8000-000000000003",
      "compatibility",
    );
    expect(pair.record.input.people).toHaveLength(2);
    expect(pair.record.result).toBeNull();
  });
  it("only the owner can read/update/delete, including against administrator and service-role shortcuts", async () => {
    const { record } = await save();
    for (const actor of [IDS.customerB, IDS.tarotist, IDS.unrelatedTarotist, IDS.admin, IDS.ops]) {
      expect(await rpc(actor, "public.fortune_record_list('daily')")).toMatchObject({ items: [] });
      await expect(rpc(actor, `public.fortune_record_get('${record.id}')`)).rejects.toThrow(
        /NOT_FOUND/,
      );
      await expect(save(actor, base, record.id, 1)).rejects.toThrow(/NOT_FOUND/);
      await expect(
        rpc(
          actor,
          `public.fortune_record_delete('${record.id}',1,'40000000-0000-4000-8000-000000000005')`,
        ),
      ).rejects.toThrow(/NOT_FOUND/);
      await expect(asUser(db, actor, "SELECT * FROM private.fortune_records")).rejects.toThrow(
        /permission denied/,
      );
    }
    await expect(rpc(null, "public.fortune_record_list('daily')")).rejects.toThrow(
      /permission denied/,
    );
    expect(
      (
        await db.query(
          "SELECT has_function_privilege('service_role','public.fortune_record_get(uuid)','EXECUTE') allowed",
        )
      ).rows,
    ).toEqual([{ allowed: false }]);
  });
  it("checks solar calendar/date/time/consent and rejects forged output at the database boundary", async () => {
    const invalid: unknown[] = [
      null,
      { ...base, calendar: "lunar" },
      { ...base, calendar: null },
      { ...base, consent: false },
      { ...base, result: "가짜 해석" },
      { ...base, people: [{ ...base.people[0], birthDate: "2001-02-29" }] },
      { ...base, people: [{ ...base.people[0], birthDate: "9999-01-01" }] },
      { ...base, people: [{ ...base.people[0], birthTime: "24:00" }] },
      { ...base, people: [{ ...base.people[0], sex: null }] },
    ];
    for (const input of invalid)
      await expect(save(IDS.customerA, input)).rejects.toThrow(/INVALID/);
    expect((await db.query("SELECT count(*)::int n FROM private.fortune_records")).rows).toEqual([
      { n: 0 },
    ]);
  });
  it("deduplicates save retries, rejects stale changes and removes input hashes when deleted without resurrecting data", async () => {
    const first = await save();
    expect((await save()).duplicate).toBe(true);
    await expect(save(IDS.customerA, { ...base, label: "다른 입력" })).rejects.toThrow(
      /REQUEST_CONFLICT/,
    );
    const updated = await save(
      IDS.customerA,
      { ...base, label: "새 기록 이름" },
      first.record.id,
      1,
      "40000000-0000-4000-8000-000000000002",
    );
    await expect(
      save(IDS.customerA, base, first.record.id, 1, "40000000-0000-4000-8000-000000000003"),
    ).rejects.toThrow(/CONFLICT/);
    await expect(
      rpc(
        IDS.customerA,
        `public.fortune_record_delete('${first.record.id}',1,'40000000-0000-4000-8000-000000000004')`,
      ),
    ).rejects.toThrow(/CONFLICT/);
    const erase = `public.fortune_record_delete('${updated.record.id}',2,'40000000-0000-4000-8000-000000000004')`;
    expect(await rpc(IDS.customerA, erase)).toMatchObject({ deleted: true, duplicate: false });
    expect(await rpc(IDS.customerA, erase)).toMatchObject({ deleted: true, duplicate: true });
    await expect(save()).rejects.toThrow(/DELETED/);
    await expect(
      rpc(IDS.customerA, `public.fortune_record_get('${first.record.id}')`),
    ).rejects.toThrow(/NOT_FOUND/);
    expect((await db.query("SELECT count(*)::int n FROM private.fortune_records")).rows).toEqual([
      { n: 0 },
    ]);
    expect(
      (
        await db.query(
          "SELECT payload_hash FROM private.fortune_record_requests WHERE action='save'",
        )
      ).rows.every((r) => (r as { payload_hash: unknown }).payload_hash === null),
    ).toBe(true);
  });
});
