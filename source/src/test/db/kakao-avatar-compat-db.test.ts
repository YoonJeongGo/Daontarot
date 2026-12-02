// Actual migration SQL in PGlite with explicit Auth/Storage substitutes.
// This is not a provider login, official Supabase Auth, or Storage HTTP test.
import { PGlite } from "@electric-sql/pglite";
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createBookingDb, IDS, migrationSql } from "./booking-db";

let db: PGlite;
const custom = `${IDS.customerA}/avatar-owned-before-login.png`;
const legacyProvider = "https://provider.example.invalid/legacy.jpg";
const quote = (value: string) => `'${value.replaceAll("'", "''")}'`;

beforeAll(async () => {
  db = await createBookingDb({}, new PGlite({ extensions: { btree_gist, pgcrypto } }));
  await db.exec(`
    CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
      SELECT nullif(current_setting('request.jwt.claim.role',true),'') $$;
    CREATE SCHEMA extensions;
    CREATE EXTENSION pgcrypto WITH SCHEMA extensions;
    ALTER TABLE storage.buckets ADD COLUMN name text;
    CREATE TABLE storage.objects(bucket_id text,name text,metadata jsonb DEFAULT '{}',PRIMARY KEY(bucket_id,name));
    CREATE FUNCTION storage.foldername(text) RETURNS text[] LANGUAGE sql IMMUTABLE AS $$ SELECT string_to_array($1,'/') $$;
    GRANT USAGE ON SCHEMA storage TO authenticated;
    GRANT ALL ON storage.objects TO authenticated;
    ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
    CREATE TABLE private.counselor_news(id uuid PRIMARY KEY,counselor_id uuid NOT NULL,author_id uuid NOT NULL,deleted_at timestamptz,hidden boolean NOT NULL DEFAULT false);
    UPDATE public.profiles SET avatar_url=${quote(custom)} WHERE user_id='${IDS.customerA}';
    UPDATE public.profiles SET avatar_url=${quote(legacyProvider)} WHERE user_id='${IDS.customerB}';
  `);
  await db.exec(migrationSql("20260614001553_d6bd3e4e-63d5-4230-ad5e-f214f069b558.sql"));
  await db.exec(migrationSql("20261025020000_kakao_oauth_hardening.sql"));
  await db.exec(migrationSql("20260803080633_d6c67529-ff8d-44fc-b2fe-99118142d379.sql"));
  await db.exec(migrationSql("20261028040000_reference_media.sql"));
  await db.exec(migrationSql("20261028110000_reference_media_capability.sql"));
  await db.exec(migrationSql("20261028120000_reference_media_attestations.sql"));
}, 60_000);

afterAll(async () => {
  await db?.close();
});

async function asRole(role: "service_role" | "authenticated", sql: string, actor = IDS.customerA) {
  await db.exec(`BEGIN; SET LOCAL ROLE ${role};
    SELECT set_config('request.jwt.claim.role','${role}',true);
    SELECT set_config('request.jwt.claim.sub','${role === "authenticated" ? actor : ""}',true);`);
  try {
    const result = await db.query(sql);
    await db.exec("COMMIT");
    return result;
  } catch (error) {
    await db.exec("ROLLBACK");
    throw error;
  }
}

async function profile(userId: string) {
  return (
    await db.query(
      "SELECT kakao_id,nickname,display_name,avatar_url FROM public.profiles WHERE user_id=$1",
      [userId],
    )
  ).rows[0];
}

describe("Kakao identity refresh alongside the unchanged SQL126 avatar trigger", () => {
  it.each([
    { name: "custom uploaded path", userId: IDS.customerA, kakaoId: "12345", avatar: custom },
    {
      name: "legacy provider URL",
      userId: IDS.customerB,
      kakaoId: "12346",
      avatar: legacyProvider,
    },
    { name: "no existing avatar", userId: IDS.tarotist, kakaoId: "12347", avatar: null },
  ])(
    "allows the non-photo callback update and preserves $name",
    async ({ userId, kakaoId, avatar }) => {
      const result = await asRole(
        "service_role",
        `UPDATE public.profiles
      SET kakao_id='${kakaoId}',nickname='새 합성 이름',display_name='새 합성 이름'
      WHERE user_id='${userId}' RETURNING user_id,avatar_url,auth.uid() AS actor`,
      );
      expect(result.rows).toEqual([{ user_id: userId, avatar_url: avatar, actor: null }]);
      expect(await profile(userId)).toEqual({
        kakao_id: kakaoId,
        nickname: "새 합성 이름",
        display_name: "새 합성 이름",
        avatar_url: avatar,
      });
    },
  );

  it.each([
    { role: "service_role" as const, avatar: "https://provider.example.invalid/new.jpg" },
    { role: "authenticated" as const, avatar: "https://provider.example.invalid/new.jpg" },
    { role: "service_role" as const, avatar: `${IDS.customerA}/unverified.png` },
    { role: "authenticated" as const, avatar: `${IDS.customerA}/unverified.png` },
  ])("still rejects an unverified avatar for $role: $avatar", async ({ role, avatar }) => {
    const before = await profile(IDS.customerA);
    await expect(
      asRole(
        role,
        `UPDATE public.profiles
      SET display_name='must roll back',avatar_url=${quote(avatar)}
      WHERE user_id='${IDS.customerA}'`,
      ),
    ).rejects.toMatchObject({
      code: "42501",
      message: "MEDIA_AVATAR_UNVERIFIED",
    });
    expect(await profile(IDS.customerA)).toEqual(before);
  });

  it("keeps a new Auth-triggered profile empty even when provider metadata contains a photo", async () => {
    const userId = "90000000-0000-4000-8000-000000000001";
    await db.query("INSERT INTO auth.users(id,email,raw_user_meta_data) VALUES($1,$2,$3::jsonb)", [
      userId,
      "new-kakao@example.invalid",
      JSON.stringify({ avatar_url: "https://provider.example.invalid/new.jpg" }),
    ]);
    expect(await profile(userId)).toMatchObject({ avatar_url: null });
    const saved = await asRole(
      "service_role",
      `UPDATE public.profiles
      SET kakao_id='12348',nickname='신규 합성 이름',display_name='신규 합성 이름'
      WHERE user_id='${userId}' RETURNING user_id,avatar_url`,
    );
    expect(saved.rows).toEqual([{ user_id: userId, avatar_url: null }]);
    expect(await profile(userId)).toMatchObject({ kakao_id: "12348", avatar_url: null });
  });
});
