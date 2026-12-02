// PGlite + real pgcrypto/HMAC, with an explicit auth/storage schema substitute.
// This is NOT a Storage HTTP, real Auth-session, image-decoding or browser test.
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { beforeAll, afterAll, describe, expect, it } from "vitest";
import { asUser, createBookingDb, IDS, migrationSql } from "./booking-db";

let db: PGlite;
const key = randomBytes(32),
  quote = (s: string) => `'${s.replaceAll("'", "''")}'`;
const postId = "40000000-0000-4000-8000-000000000001";
type Claim = ReturnType<typeof claim>;
function claim(owner = IDS.customerA, purpose = "avatar", post: string | null = null) {
  return {
    owner,
    purpose,
    post,
    bucket: purpose === "avatar" ? "avatars" : "news-media",
    path: `${owner}/${purpose === "avatar" ? "avatar" : `${post}/image`}-${randomUUID()}-${randomUUID()}.png`,
    sha: "a".repeat(64),
    size: 100,
    expires: Math.floor(Date.now() / 1000) + 240,
  };
}
function sign(c: Claim, version = "v1") {
  return createHmac("sha256", key)
    .update(
      [
        version,
        c.owner,
        c.purpose,
        c.bucket,
        c.path,
        c.post ?? "",
        c.sha,
        String(c.size),
        String(c.expires),
      ].join("\n"),
    )
    .digest("hex");
}
function issue(c: Claim, actor = c.owner, signature = sign(c)) {
  return rpc(actor, "issue_media_upload", c, signature);
}
function confirm(c: Claim, signature = sign(c, "v1-confirm")) {
  return rpc(c.owner, "confirm_media_upload", c, signature);
}
async function rpc(actor: string, name: string, c: Claim, signature: string) {
  return (
    await asUser(
      db,
      actor,
      `SELECT public.${name}(${quote(c.purpose)},${quote(c.path)},${quote(c.sha)},${c.size},${c.expires},${quote(signature)},${c.post ? quote(c.post) : "null"}) AS result`,
    )
  ).rows[0];
}
function insert(
  c: Claim,
  metadata: object = { size: c.size, mimetype: "image/png" },
  actor = c.owner,
) {
  return asUser(
    db,
    actor,
    `INSERT INTO storage.objects(bucket_id,name,metadata) VALUES(${quote(c.bucket)},${quote(c.path)},${quote(JSON.stringify(metadata))}) RETURNING name`,
  );
}
async function grant(c: Claim) {
  return (
    await db.query<{ consumed_at: string | null; verified_at: string | null }>(
      `SELECT consumed_at,verified_at FROM private.media_upload_grants WHERE object_path=${quote(c.path)}`,
    )
  ).rows[0];
}
beforeAll(async () => {
  db = await createBookingDb({}, new PGlite({ extensions: { btree_gist, pgcrypto } }));
  await db.exec(`CREATE SCHEMA extensions; CREATE EXTENSION pgcrypto WITH SCHEMA extensions;
    ALTER TABLE storage.buckets ADD COLUMN name text;
    CREATE TABLE storage.objects(bucket_id text,name text,metadata jsonb DEFAULT '{}',PRIMARY KEY(bucket_id,name));
    CREATE FUNCTION storage.foldername(text) RETURNS text[] LANGUAGE sql IMMUTABLE AS $$ SELECT string_to_array($1,'/') $$;
    GRANT USAGE ON SCHEMA storage TO authenticated;
    GRANT ALL ON storage.objects TO authenticated; ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
    CREATE TABLE private.counselor_news(id uuid PRIMARY KEY,counselor_id uuid NOT NULL,author_id uuid NOT NULL,deleted_at timestamptz,hidden boolean NOT NULL DEFAULT false);
    INSERT INTO private.counselor_news(id,counselor_id,author_id) VALUES('${postId}','${IDS.tarotistId}','${IDS.tarotist}');
    INSERT INTO storage.objects VALUES('avatars','${IDS.customerA}/old.png','{"legacy":true}');
    UPDATE public.profiles SET avatar_url='${IDS.customerA}/old.png' WHERE user_id='${IDS.customerA}';`);
  await db.exec(migrationSql("20260803080633_d6c67529-ff8d-44fc-b2fe-99118142d379.sql"));
  await db.exec(migrationSql("20261028040000_reference_media.sql"));
  await db.exec(migrationSql("20261028110000_reference_media_capability.sql"));
  await db.exec(migrationSql("20261028120000_reference_media_attestations.sql"));
}, 60000);
afterAll(async () => {
  await db?.close();
});

describe("one-use caller-owned media attestation", () => {
  it("starts disabled without provisioning any key and denies direct ledger/key access", async () => {
    expect(
      (await asUser(db, IDS.customerA, "SELECT public.avatar_upload_capability() AS result"))
        .rows[0],
    ).toEqual({ result: { available: false } });
    expect(
      (await db.query("SELECT count(*)::int AS count FROM private.media_attestation_keys")).rows[0],
    ).toEqual({ count: 0 });
    await expect(issue(claim())).rejects.toThrow(/ATTESTATION_INVALID/);
    for (const table of ["media_attestation_keys", "media_upload_grants"])
      for (const actor of [IDS.customerA, IDS.admin, IDS.ops])
        await expect(asUser(db, actor, `SELECT * FROM private.${table}`)).rejects.toThrow(
          /permission denied/,
        );
    // Ephemeral unit-fixture key only; no file, actual database or app setting.
    await db.query(
      "INSERT INTO private.media_attestation_keys(singleton,secret_hex,enabled) VALUES(true,$1,true)",
      [key.toString("hex")],
    );
    expect(
      (await asUser(db, IDS.customerA, "SELECT public.avatar_upload_capability() AS result"))
        .rows[0],
    ).toEqual({ result: { available: true } });
  });
  it("binds signature to actor, purpose, exact random path, hash, size and short expiry", async () => {
    const c = claim(),
      signature = sign(c);
    await expect(issue(c, IDS.customerB)).rejects.toThrow(/TARGET_FORBIDDEN/);
    await expect(
      issue({ ...c, path: c.path.replace(IDS.customerA, IDS.customerB) }),
    ).rejects.toThrow(/TARGET_FORBIDDEN/);
    await expect(issue({ ...c, path: `${c.owner}/avatar-a.png` })).rejects.toThrow(
      /TARGET_FORBIDDEN/,
    );
    await expect(issue({ ...c, sha: "b".repeat(64) }, c.owner, signature)).rejects.toThrow(
      /ATTESTATION_INVALID/,
    );
    await expect(issue({ ...c, size: 101 }, c.owner, signature)).rejects.toThrow(
      /ATTESTATION_INVALID/,
    );
    await expect(issue({ ...c, expires: c.expires + 1 }, c.owner, signature)).rejects.toThrow(
      /ATTESTATION_INVALID/,
    );
    await expect(issue({ ...c, expires: Math.floor(Date.now() / 1000) - 1 })).rejects.toThrow(
      /ATTESTATION_INVALID/,
    );
    await expect(issue({ ...c, expires: Math.floor(Date.now() / 1000) + 1000 })).rejects.toThrow(
      /ATTESTATION_INVALID/,
    );
    await expect(issue(c, c.owner, "0".repeat(64))).rejects.toThrow(/ATTESTATION_INVALID/);
    expect(await issue(c)).toEqual({ result: { issued: true } });
    expect(await issue(c)).toEqual({ result: { issued: true } });
  });
  it("rejects fabricated metadata/direct writes and restores grants after the Storage permission probe rollback", async () => {
    const c = claim();
    await issue(c);
    await expect(insert(claim())).rejects.toThrow(/UPLOAD_NOT_ALLOWED/);
    await expect(
      insert(c, { size: 100, mimetype: "image/svg+xml", verified: true }),
    ).rejects.toThrow(/UPLOAD_NOT_ALLOWED/);
    await expect(insert(c, { size: 101, mimetype: "image/png" })).rejects.toThrow(
      /UPLOAD_NOT_ALLOWED/,
    );
    await expect(insert(c, {}, IDS.customerB)).rejects.toThrow(/UPLOAD_NOT_ALLOWED/);
    await db.exec("BEGIN; SAVEPOINT permission_probe");
    try {
      await db.exec(
        `SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub','${c.owner}',true)`,
      );
      await db.query(
        `INSERT INTO storage.objects(bucket_id,name,metadata) VALUES(${quote(c.bucket)},${quote(c.path)},'{"contentLength":100,"mimetype":"image/png"}')`,
      );
      await db.exec("RESET ROLE");
      expect((await grant(c)).consumed_at).not.toBeNull();
      await db.exec("ROLLBACK TO permission_probe");
      expect((await grant(c)).consumed_at).toBeNull();
      await db.exec("COMMIT");
    } catch (error) {
      await db.exec("ROLLBACK");
      throw error;
    }
    expect((await insert(c)).rows).toEqual([{ name: c.path }]);
    expect(await grant(c)).toMatchObject({ verified_at: null });
    expect((await grant(c)).consumed_at).not.toBeNull();
    await expect(confirm(c, sign(c))).rejects.toThrow(/CONFIRMATION_INVALID/);
    await expect(
      asUser(
        db,
        c.owner,
        `UPDATE public.profiles SET avatar_url=${quote(c.path)} WHERE user_id=${quote(c.owner)}`,
      ),
    ).rejects.toThrow(/AVATAR_UNVERIFIED/);
    expect(await confirm(c)).toEqual({ result: { verified: true } });
    expect(await confirm(c)).toEqual({ result: { verified: true } });
    expect(
      (
        await asUser(
          db,
          c.owner,
          `UPDATE public.profiles SET avatar_url=${quote(c.path)} WHERE user_id=${quote(c.owner)} RETURNING avatar_url`,
        )
      ).rows,
    ).toEqual([{ avatar_url: c.path }]);
  });
  it("does not accept upload authorization as readback confirmation or incomplete metadata", async () => {
    const c = claim();
    await issue(c);
    await insert(c, { contentLength: 100, mimetype: "image/png" });
    await expect(confirm(c)).rejects.toThrow(/CONFIRMATION_INVALID/);
    expect((await grant(c)).verified_at).toBeNull();
    await expect(
      asUser(
        db,
        c.owner,
        `SELECT private.media_upload_verified('${c.owner}','avatar',${quote(c.path)},null)`,
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(
      asUser(db, c.owner, `SELECT private.media_signature_valid('x','${"0".repeat(64)}')`),
    ).rejects.toThrow(/permission denied/);
  });
  it("blocks overwrite, signature reissue and grant reuse even after owned deletion", async () => {
    const c = claim();
    await issue(c);
    await insert(c);
    await confirm(c);
    expect(
      (
        await asUser(
          db,
          c.owner,
          `UPDATE storage.objects SET metadata='{}' WHERE name=${quote(c.path)} RETURNING name`,
        )
      ).rows,
    ).toEqual([]);
    expect(
      (await asUser(db, IDS.customerB, `SELECT * FROM storage.objects WHERE name=${quote(c.path)}`))
        .rows,
    ).toEqual([]);
    expect(
      (
        await asUser(
          db,
          IDS.customerB,
          `DELETE FROM storage.objects WHERE name=${quote(c.path)} RETURNING name`,
        )
      ).rows,
    ).toEqual([]);
    expect(
      (
        await asUser(
          db,
          c.owner,
          `DELETE FROM storage.objects WHERE name=${quote(c.path)} RETURNING name`,
        )
      ).rows,
    ).toHaveLength(1);
    await expect(insert(c)).rejects.toThrow(/UPLOAD_NOT_ALLOWED/);
    await expect(issue(c)).rejects.toThrow(/GRANT_REUSED/);
    await expect(confirm(c)).rejects.toThrow(/CONFIRMATION_INVALID/);
    await expect(
      asUser(
        db,
        c.owner,
        `UPDATE public.profiles SET avatar_url=${quote(c.path)} WHERE user_id=${quote(c.owner)}`,
      ),
    ).rejects.toThrow(/AVATAR_UNVERIFIED/);
  });
  it("preserves legacy object reads/cleanup and unrelated profile edits", async () => {
    expect(
      (
        await asUser(
          db,
          IDS.customerA,
          `SELECT metadata FROM storage.objects WHERE name='${IDS.customerA}/old.png'`,
        )
      ).rows,
    ).toEqual([{ metadata: { legacy: true } }]);
    expect(
      (
        await asUser(
          db,
          IDS.customerA,
          `UPDATE public.profiles SET display_name='합성 프로필' WHERE user_id='${IDS.customerA}' RETURNING display_name`,
        )
      ).rows,
    ).toEqual([{ display_name: "합성 프로필" }]);
    expect(
      (
        await asUser(
          db,
          IDS.customerA,
          `UPDATE public.profiles SET avatar_url=null WHERE user_id='${IDS.customerA}' RETURNING avatar_url`,
        )
      ).rows,
    ).toEqual([{ avatar_url: null }]);
  });
  it("news grants require the current owning active counselor and exact undeleted post", async () => {
    const c = claim(IDS.tarotist, "news", postId);
    for (const owner of [IDS.customerA, IDS.admin, IDS.unrelatedTarotist])
      await expect(issue(claim(owner, "news", postId))).rejects.toThrow(/TARGET_FORBIDDEN/);
    await expect(issue(claim(IDS.tarotist, "news", randomUUID()))).rejects.toThrow(
      /TARGET_FORBIDDEN/,
    );
    await issue(c);
    await insert(c);
    await confirm(c);
    expect(
      (
        await asUser(
          db,
          IDS.tarotist,
          `UPDATE storage.objects SET metadata='{}' WHERE name=${quote(c.path)} RETURNING name`,
        )
      ).rows,
    ).toEqual([]);
    const pending = claim(IDS.tarotist, "news", postId);
    await issue(pending);
    await db.exec(`UPDATE private.counselor_news SET hidden=true WHERE id='${postId}'`);
    await expect(insert(pending)).rejects.toThrow(/UPLOAD_NOT_ALLOWED/);
    await expect(confirm(c)).rejects.toThrow(/TARGET_FORBIDDEN/);
    await db.exec(`UPDATE private.counselor_news SET hidden=false WHERE id='${postId}'`);
  });
  it("revoked capability prevents pending storage writes and no expiry refresh can revive a grant", async () => {
    const c = claim();
    await issue(c);
    await db.exec("UPDATE private.media_attestation_keys SET enabled=false");
    await expect(insert(c)).rejects.toThrow(/UPLOAD_NOT_ALLOWED/);
    await expect(issue(claim())).rejects.toThrow(/ATTESTATION_INVALID/);
    expect(
      (await asUser(db, c.owner, "SELECT public.avatar_upload_capability() AS result")).rows[0],
    ).toEqual({ result: { available: false } });
    await db.exec("UPDATE private.media_attestation_keys SET enabled=true");
    await db.exec(
      `UPDATE private.media_upload_grants SET expires_at=now()-interval '1 second' WHERE object_path=${quote(c.path)}`,
    );
    await expect(insert(c)).rejects.toThrow(/UPLOAD_NOT_ALLOWED/);
    await expect(issue({ ...c, expires: c.expires + 1 })).rejects.toThrow(/GRANT_REUSED/);
  });
});

describe("pinned Storage internal commit compatibility", () => {
  beforeAll(async () => {
    await db.exec(`CREATE ROLE supabase_storage_admin LOGIN;
      GRANT service_role TO supabase_storage_admin;
      GRANT USAGE ON SCHEMA storage TO service_role;
      GRANT ALL ON storage.objects TO service_role;
      ALTER TABLE storage.objects ADD COLUMN owner_id text DEFAULT auth.uid()::text;
      CREATE FUNCTION storage.allow_only_operation(_expected text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT COALESCE(current_setting('storage.operation',true) IN(_expected,'storage.'||_expected),false) $$;`);
    await db.exec(migrationSql("20261028140000_reference_media_storage_compat.sql"));
  });
  async function internalInsert(
    c: Claim,
    {
      session = "supabase_storage_admin",
      role = "service_role",
      operation = "storage.object.upload",
      method = "POST",
      owner = c.owner,
      metadata = { size: c.size, mimetype: "image/png" } as object,
    } = {},
  ) {
    await db.exec(
      `BEGIN; SET LOCAL SESSION AUTHORIZATION ${session}; SET LOCAL ROLE ${role}; SET LOCAL request.jwt.claim.sub=''; SET LOCAL request.jwt.claim.role='${role}'; SET LOCAL request.method='${method}'; SET LOCAL storage.operation='${operation}'`,
    );
    try {
      const result = await db.query(
        `INSERT INTO storage.objects(bucket_id,name,metadata,owner_id) VALUES(${quote(c.bucket)},${quote(c.path)},${quote(JSON.stringify(metadata))},${quote(owner)}) RETURNING name`,
      );
      await db.exec("COMMIT");
      return result;
    } catch (error) {
      await db.exec("ROLLBACK");
      throw error;
    } finally {
      // PGlite does not restore its startup session identity via RESET SESSION
      // AUTHORIZATION; explicitly restore the fixture connection after each case.
      await db.exec("SET SESSION AUTHORIZATION postgres; RESET ROLE");
    }
  }
  it("allows only pinned internal storage final commit with exact owner and measured metadata", async () => {
    const c = claim();
    await issue(c);
    expect((await internalInsert(c)).rows).toEqual([{ name: c.path }]);
    expect(
      (await db.query("SELECT session_user,current_user,current_setting('role') AS role")).rows,
    ).toEqual([{ session_user: "postgres", current_user: "postgres", role: "none" }]);
    expect((await grant(c)).consumed_at).not.toBeNull();
    expect((await grant(c)).verified_at).toBeNull();
    await confirm(c);
    expect((await grant(c)).verified_at).not.toBeNull();
    await expect(internalInsert(c)).rejects.toThrow(/GRANT_EXPIRED_OR_USED/);
  });
  it("does not trust service_role through another database session or missing/wrong owner", async () => {
    const c = claim();
    await issue(c);
    await expect(internalInsert(c, { session: "postgres" })).rejects.toThrow(/CALLER_REQUIRED/);
    await expect(internalInsert(c, { owner: IDS.customerB })).rejects.toThrow(/OWNER_MISMATCH/);
    await expect(internalInsert(c, { owner: "" })).rejects.toThrow(/OWNER_MISMATCH/);
    expect((await grant(c)).consumed_at).toBeNull();
  });
  it("requires the exact upload operation, POST and full final size/MIME", async () => {
    const c = claim();
    await issue(c);
    await expect(internalInsert(c, { operation: "storage.object.copy" })).rejects.toThrow(
      /CALLER_REQUIRED/,
    );
    await expect(internalInsert(c, { method: "GET" })).rejects.toThrow(/CALLER_REQUIRED/);
    await expect(
      internalInsert(c, { metadata: { contentLength: c.size, mimetype: "image/png" } }),
    ).rejects.toThrow(/METADATA_MISMATCH/);
    await expect(
      internalInsert(c, { metadata: { size: c.size + 1, mimetype: "image/png" } }),
    ).rejects.toThrow(/METADATA_MISMATCH/);
    await expect(
      internalInsert(c, { metadata: { size: c.size, mimetype: "image/svg+xml" } }),
    ).rejects.toThrow(/METADATA_MISMATCH/);
    expect((await grant(c)).consumed_at).toBeNull();
  });
  it("keeps caller probes strict and independently checks internal news post visibility", async () => {
    const c = claim();
    await issue(c);
    await expect(insert(c, { mimetype: "image/png" })).rejects.toThrow(/METADATA_MISMATCH/);
    expect((await insert(c, { contentLength: c.size, mimetype: "image/png" })).rows).toHaveLength(
      1,
    );
    const news = claim(IDS.tarotist, "news", postId);
    await issue(news);
    await db.exec(`UPDATE private.counselor_news SET hidden=true WHERE id='${postId}'`);
    await expect(internalInsert(news)).rejects.toThrow(/OWNER_MISMATCH/);
    await db.exec(`UPDATE private.counselor_news SET hidden=false WHERE id='${postId}'`);
    expect((await internalInsert(news)).rows).toHaveLength(1);
  });
});

describe("avatar upload request replay and atomic profile link", () => {
  beforeAll(async () => {
    await db.exec(migrationSql("20261027030000_reference_support.sql"));
    await db.exec(migrationSql("20261028150000_reference_avatar_requests.sql"));
  });
  const source = "c".repeat(64);
  async function prepared(owner = IDS.customerA) {
    const c = claim(owner);
    await issue(c);
    await insert(c);
    await confirm(c);
    return c;
  }
  async function requestAvatar(id: string, sha = source, actor = IDS.customerA) {
    return (
      await asUser(db, actor, `SELECT public.avatar_upload_request('${id}',${quote(sha)}) result`)
    ).rows[0];
  }
  async function commitAvatar(id: string, c: Claim, sha = source, actor = c.owner) {
    return (
      await asUser(
        db,
        actor,
        `SELECT public.avatar_upload_commit('${id}',${quote(sha)},${quote(c.path)}) result`,
      )
    ).rows[0];
  }
  async function profile(owner = IDS.customerA) {
    return (
      await db.query<{ avatar_url: string | null }>(
        `SELECT avatar_url FROM public.profiles WHERE user_id='${owner}'`,
      )
    ).rows[0];
  }
  it("returns no cached work before commit and replays one completed verified upload", async () => {
    const id = randomUUID();
    expect(await requestAvatar(id)).toEqual({ result: null });
    const c = await prepared();
    const expected = { result: { ok: true, path: c.path } };
    expect(await commitAvatar(id, c)).toEqual(expected);
    expect(await requestAvatar(id)).toEqual(expected);
    expect(await commitAvatar(id, c)).toEqual(expected);
    expect(await profile()).toEqual({ avatar_url: c.path });
    expect(
      (
        await db.query(
          `SELECT count(*)::int n FROM private.support_requests WHERE request_id='${id}'`,
        )
      ).rows,
    ).toEqual([{ n: 1 }]);
  });
  it("selects one path for duplicate prepared requests and never links their second path", async () => {
    const id = randomUUID(),
      first = await prepared(),
      second = await prepared();
    expect(await requestAvatar(id)).toEqual({ result: null });
    expect(await commitAvatar(id, first)).toEqual({ result: { ok: true, path: first.path } });
    expect(await commitAvatar(id, second)).toEqual({ result: { ok: true, path: first.path } });
    expect(await profile()).toEqual({ avatar_url: first.path });
    // Only the application can clean its second new object through Storage HTTP.
    expect(
      (await db.query(`SELECT name FROM storage.objects WHERE name=${quote(second.path)}`)).rows,
    ).toHaveLength(1);
  });
  it("rejects changed-source reuse without altering the current photo", async () => {
    const id = randomUUID(),
      c = await prepared();
    await commitAvatar(id, c);
    await expect(requestAvatar(id, "d".repeat(64))).rejects.toThrow(/REQUEST_CONFLICT/);
    await expect(commitAvatar(id, c, "d".repeat(64))).rejects.toThrow(/REQUEST_CONFLICT/);
    expect(await profile()).toEqual({ avatar_url: c.path });
  });
  it("does not restore a stale cached path after a subsequent successful request", async () => {
    const id = randomUUID(),
      old = await prepared(),
      next = await prepared();
    await commitAvatar(id, old);
    await commitAvatar(randomUUID(), next);
    await expect(requestAvatar(id)).rejects.toThrow(/AVATAR_REQUEST_CONFLICT/);
    await expect(commitAvatar(id, old)).rejects.toThrow(/AVATAR_REQUEST_CONFLICT/);
    expect(await profile()).toEqual({ avatar_url: next.path });
  });
  it("rejects absent/unverified/foreign paths without writing response or profile", async () => {
    const before = await profile(),
      id = randomUUID(),
      unverified = claim();
    await issue(unverified);
    await insert(unverified);
    await expect(commitAvatar(id, unverified)).rejects.toThrow(/AVATAR_UNVERIFIED/);
    const foreign = await prepared(IDS.customerB);
    await expect(commitAvatar(id, foreign, source, IDS.customerA)).rejects.toThrow(
      /AVATAR_UNVERIFIED/,
    );
    expect(await requestAvatar(id)).toEqual({ result: null });
    expect(await profile()).toEqual(before);
  });
  it("does not report success when the authenticated profile row is missing", async () => {
    const c = await prepared(IDS.customerB),
      id = randomUUID();
    await db.exec(`DELETE FROM public.profiles WHERE user_id='${IDS.customerB}'`);
    await expect(commitAvatar(id, c)).rejects.toThrow(/PROFILE_REQUIRED/);
    expect(await requestAvatar(id, source, IDS.customerB)).toEqual({ result: null });
  });
});
