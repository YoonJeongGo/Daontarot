// @vitest-environment node
import { PGlite } from "@electric-sql/pglite";
import { beforeAll, afterAll, describe, it, expect } from "vitest";
import { migrationSql } from "./db/booking-db";

// Storage RLS subset only; actual Storage HTTP is a separate local integration check.
let db: PGlite;
const owner = "10000000-0000-4000-8000-000000000001";
const other = "10000000-0000-4000-8000-000000000002";
async function asOwner(sql: string) {
  await db.exec(`SET ROLE authenticated; SET request.jwt.claim.sub='${owner}'`);
  try {
    return await db.query(sql);
  } finally {
    await db.exec("RESET ROLE");
  }
}
beforeAll(async () => {
  db = new PGlite();
  await db.exec(`CREATE ROLE authenticated; CREATE SCHEMA auth; CREATE SCHEMA storage;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT current_setting('request.jwt.claim.sub')::uuid $$;
    CREATE FUNCTION storage.foldername(text) RETURNS text[] LANGUAGE sql IMMUTABLE AS $$ SELECT string_to_array($1,'/') $$;
    CREATE TABLE storage.objects(bucket_id text,name text,metadata jsonb DEFAULT '{}',PRIMARY KEY(bucket_id,name));
    GRANT USAGE ON SCHEMA storage,auth TO authenticated;
    GRANT ALL ON storage.objects TO authenticated; ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
    INSERT INTO storage.objects VALUES ('avatars','${owner}/existing.png','{"preserved":true}'),('avatars','${other}/existing.png','{}');`);
  await db.exec(migrationSql("20260803080633_d6c67529-ff8d-44fc-b2fe-99118142d379.sql"));
  await db.exec(migrationSql("20261028040000_reference_media.sql"));
}, 60_000);
afterAll(async () => {
  await db?.close();
});
describe("final photo namespace has no caller upload bypass", () => {
  it("rejects direct INSERT even under the historical own-folder permissive policy", async () => {
    await expect(
      asOwner(
        `INSERT INTO storage.objects(bucket_id,name) VALUES ('avatars','${owner}/unchecked.png')`,
      ),
    ).rejects.toThrow();
    expect(
      (await db.query("SELECT * FROM storage.objects WHERE name LIKE '%unchecked%'")).rows,
    ).toHaveLength(0);
  });
  it("prevents overwriting a pre-existing owned file while preserving owner reads", async () => {
    expect((await asOwner("UPDATE storage.objects SET metadata='{}' RETURNING name")).rows).toEqual(
      [],
    );
    expect((await asOwner("SELECT metadata FROM storage.objects")).rows).toEqual([
      { metadata: { preserved: true } },
    ]);
    expect((await db.query("SELECT * FROM storage.objects")).rows).toHaveLength(2);
  });
  it("preserves owned cleanup without granting foreign reads or deletion", async () => {
    expect(
      (
        await asOwner(
          `DELETE FROM storage.objects WHERE name='${other}/existing.png' RETURNING name`,
        )
      ).rows,
    ).toEqual([]);
    expect(
      (
        await asOwner(
          `DELETE FROM storage.objects WHERE name='${owner}/existing.png' RETURNING name`,
        )
      ).rows,
    ).toHaveLength(1);
    expect((await db.query("SELECT name FROM storage.objects")).rows).toEqual([
      { name: `${other}/existing.png` },
    ]);
  });
});
