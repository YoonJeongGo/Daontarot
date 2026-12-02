// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const customer = "40000000-0000-4000-8000-000000000001";
const stateHash = "a".repeat(64);
const browserHash = "b".repeat(64);
const readMigration = (name: string) =>
  readFileSync(resolve(process.cwd(), "supabase/migrations", name), "utf8");
let db: PGlite;

// Real PostgreSQL/WASM execution of the migration and historical profile RLS.
// auth.uid()/role() are local claims fixtures, not a live Supabase Auth server.
beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA auth;
    CREATE TABLE auth.users (id uuid PRIMARY KEY, email text, raw_user_meta_data jsonb DEFAULT '{}');
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
      SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
      SELECT nullif(current_setting('request.jwt.claim.role', true), '') $$;
    GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
  `);
  const initial = readMigration("20260419050435_29a8d236-b441-468f-8726-a2abc79ac19a.sql");
  await db.exec(initial.slice(0, initial.indexOf("-- 4.")));
  await db.exec(readMigration("20260614001553_d6bd3e4e-63d5-4230-ad5e-f214f069b558.sql"));
  await db.exec(`GRANT SELECT, INSERT, UPDATE, DELETE ON public.profiles TO authenticated;
    GRANT ALL ON public.profiles TO service_role;
    INSERT INTO auth.users(id,email) VALUES ('${customer}','synthetic@example.invalid');`);
  await db.exec(readMigration("20261025020000_kakao_oauth_hardening.sql"));
}, 60_000);

afterAll(async () => {
  await db?.close();
});
beforeEach(async () => {
  await db.exec(
    "DELETE FROM private.kakao_oauth_requests; UPDATE public.profiles SET kakao_id=NULL;",
  );
});

async function asRole(role: "anon" | "authenticated" | "service_role", sql: string) {
  await db.exec(`BEGIN; SET LOCAL ROLE ${role};
    SELECT set_config('request.jwt.claim.role','${role}',true);
    SELECT set_config('request.jwt.claim.sub','${role === "authenticated" ? customer : ""}',true);`);
  try {
    const result = await db.query(sql);
    await db.exec("COMMIT");
    return result;
  } catch (error) {
    await db.exec("ROLLBACK");
    throw error;
  }
}

const begin = () =>
  asRole(
    "service_role",
    `SELECT public.begin_kakao_oauth('${stateHash}','${browserHash}','/mypage')`,
  );
const consume = (binding = browserHash) =>
  asRole(
    "service_role",
    `SELECT public.consume_kakao_oauth('${stateHash}','${binding}') AS destination`,
  );

describe("Kakao OAuth PostgreSQL state and profile permissions", () => {
  it("does not allow an authenticated caller to change identity through a definer-owned helper", async () => {
    await db.exec(
      `CREATE FUNCTION public.synthetic_profile_helper() RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$ UPDATE public.profiles SET kakao_id='12345' WHERE user_id=auth.uid() $$`,
    );
    try {
      await expect(
        asRole("authenticated", "SELECT public.synthetic_profile_helper()"),
      ).rejects.toThrow(/kakao_identity_is_server_managed/);
    } finally {
      await db.exec("DROP FUNCTION public.synthetic_profile_helper()");
    }
  });
  it("stores only hashes, enforces browser binding, and consumes exactly once", async () => {
    await begin();
    const saved = await db.query(
      "SELECT state_hash,browser_hash,redirect_path FROM private.kakao_oauth_requests",
    );
    expect(saved.rows).toEqual([
      { state_hash: stateHash, browser_hash: browserHash, redirect_path: "/mypage" },
    ]);
    expect((await consume("c".repeat(64))).rows).toEqual([{ destination: null }]);
    expect((await consume()).rows).toEqual([{ destination: "/mypage" }]);
    expect((await consume()).rows).toEqual([{ destination: null }]);
    expect((await db.query("SELECT * FROM private.kakao_oauth_requests")).rows).toEqual([]);
  });

  it("rejects expired state and clears expired rows on the next issue", async () => {
    await begin();
    await db.exec(
      "UPDATE private.kakao_oauth_requests SET expires_at=clock_timestamp()-interval '1 second'",
    );
    expect((await consume()).rows).toEqual([{ destination: null }]);
    await begin();
    expect((await consume()).rows).toEqual([{ destination: "/mypage" }]);
  });

  it.each(["anon", "authenticated"] as const)(
    "denies %s state RPC and direct table access",
    async (role) => {
      await expect(
        asRole(role, `SELECT public.begin_kakao_oauth('${stateHash}','${browserHash}','/mypage')`),
      ).rejects.toThrow(/permission denied/);
      await expect(
        asRole(role, `SELECT public.consume_kakao_oauth('${stateHash}','${browserHash}')`),
      ).rejects.toThrow(/permission denied/);
      await expect(asRole(role, "SELECT * FROM private.kakao_oauth_requests")).rejects.toThrow(
        /permission denied/,
      );
    },
  );

  it("denies raw state table access even to the service role", async () => {
    await expect(
      asRole("service_role", "SELECT * FROM private.kakao_oauth_requests"),
    ).rejects.toThrow(/permission denied/);
  });

  it("checks the server JWT role inside the definer RPC in addition to EXECUTE grants", async () => {
    await db.exec(
      "GRANT EXECUTE ON FUNCTION public.begin_kakao_oauth(text,text,text) TO authenticated",
    );
    try {
      await expect(
        asRole(
          "authenticated",
          `SELECT public.begin_kakao_oauth('${stateHash}','${browserHash}','/mypage')`,
        ),
      ).rejects.toThrow(/server_authentication_only/);
    } finally {
      await db.exec(
        "REVOKE EXECUTE ON FUNCTION public.begin_kakao_oauth(text,text,text) FROM authenticated",
      );
    }
  });

  it("allows owner display-name edits but denies inserting or changing Kakao identity", async () => {
    const update = await asRole(
      "authenticated",
      `UPDATE public.profiles SET display_name='합성 변경' WHERE user_id='${customer}' RETURNING display_name`,
    );
    expect(update.rows).toEqual([{ display_name: "합성 변경" }]);
    await expect(
      asRole(
        "authenticated",
        `UPDATE public.profiles SET kakao_id='12345' WHERE user_id='${customer}'`,
      ),
    ).rejects.toThrow(/kakao_identity_is_server_managed/);
    await asRole(
      "service_role",
      `UPDATE public.profiles SET kakao_id='12345' WHERE user_id='${customer}'`,
    );
    expect((await db.query("SELECT kakao_id FROM public.profiles")).rows).toEqual([
      { kakao_id: "12345" },
    ]);
    await expect(
      asRole(
        "authenticated",
        `UPDATE public.profiles SET kakao_id=NULL WHERE user_id='${customer}'`,
      ),
    ).rejects.toThrow(/kakao_identity_is_server_managed/);
    await asRole("authenticated", `DELETE FROM public.profiles WHERE user_id='${customer}'`);
    await expect(
      asRole(
        "authenticated",
        `INSERT INTO public.profiles(user_id,kakao_id) VALUES ('${customer}','12345')`,
      ),
    ).rejects.toThrow(/kakao_identity_is_server_managed/);
    await asRole(
      "authenticated",
      `INSERT INTO public.profiles(user_id,display_name) VALUES ('${customer}','합성 복원')`,
    );
  });
});
