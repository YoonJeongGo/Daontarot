// PGlite with real HMAC/pgcrypto. Auth and Storage operation/schema are explicit
// substitutes; actual Auth/Storage HTTP/browser proof belongs to the local suite.
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { beforeAll, afterAll, describe, expect, it } from "vitest";
import { asUser, createBookingDb, IDS, migrationSql } from "./booking-db";
import type { NewsDetail, NewsPost } from "@/lib/news";
let db: PGlite;
const key = randomBytes(32),
  q = (s: string) => `'${s.replaceAll("'", "''")}'`,
  uuid = () => q(randomUUID());
type Attachment = { id: string; revision: number };
async function rpc<T>(actor: string | null, name: string, args = ""): Promise<T> {
  return (
    (await asUser(db, actor, `SELECT public.${name}(${args}) result`)).rows[0] as { result: T }
  ).result;
}
const createPost = () =>
  rpc<NewsPost>(
    IDS.tarotist,
    "news_save_post",
    `null,${q(IDS.tarotistId)},'첨부 합성 소식','합성 본문',0,${uuid()}`,
  );
const get = async (post: string) =>
  (await rpc<NewsDetail>(IDS.tarotist, "news_get_post", `${q(post)},1,true`)).post;
const publish = async (post: string, action = "publish") => {
  const p = await get(post);
  return rpc(
    IDS.tarotist,
    "news_set_publication",
    `${q(post)},${q(action)},${p.revision},${p.publicationRevision},${uuid()}`,
  );
};
const list = (post: string, actor: string | null = null, manage = false) =>
  rpc<{ items: { id: string }[] }>(actor, "news_media_list", `${q(post)},${manage}`);
const resolve = (post: string, id: string, actor: string | null = null, manage = false) =>
  rpc(actor, "news_media_resolve", `${q(post)},${q(id)},${manage}`);
async function operation(actor: string | null, op: string, sql: string) {
  await db.exec(`SELECT set_config('storage.operation',${q(op)},false)`);
  try {
    return await asUser(db, actor, sql);
  } finally {
    await db.exec("SELECT set_config('storage.operation','',false)");
  }
}
async function artifact(post: string, confirmed = true, returning = false) {
  const object = `${IDS.tarotist}/${post}/image-${randomUUID()}-${randomUUID()}.png`,
    hash = "a".repeat(64),
    expires = Math.floor(Date.now() / 1000) + 240;
  const claim = (version: string) =>
    createHmac("sha256", key)
      .update(
        [
          version,
          IDS.tarotist,
          "news",
          "news-media",
          object,
          post,
          hash,
          "100",
          String(expires),
        ].join("\n"),
      )
      .digest("hex");
  const args = `'news',${q(object)},${q(hash)},100,${expires}`;
  await rpc(IDS.tarotist, "issue_media_upload", `${args},${q(claim("v1"))},${q(post)}`);
  await operation(
    IDS.tarotist,
    "storage.object.upload",
    `INSERT INTO storage.objects(bucket_id,name,metadata) VALUES('news-media',${q(object)},'{"size":100,"mimetype":"image/png"}')${returning ? " RETURNING name" : ""}`,
  );
  if (confirmed)
    await rpc(IDS.tarotist, "confirm_media_upload", `${args},${q(claim("v1-confirm"))},${q(post)}`);
  return { object, hash, request: uuid(), post };
}
async function attach(
  a: Awaited<ReturnType<typeof artifact>>,
  revision?: number,
  actor = IDS.tarotist,
) {
  return rpc<Attachment>(
    actor,
    "news_media_register",
    `${q(a.post)},${revision ?? (await get(a.post)).revision},${a.request},${q(a.hash)},${q(a.object)},'image/png',100,${q(a.hash)}`,
  );
}
beforeAll(async () => {
  db = await createBookingDb({}, new PGlite({ extensions: { btree_gist, pgcrypto } }));
  await db.exec(`CREATE SCHEMA extensions;CREATE EXTENSION pgcrypto WITH SCHEMA extensions;
    ALTER TABLE storage.buckets ADD COLUMN name text;
    CREATE TABLE storage.objects(bucket_id text,name text,owner_id text,metadata jsonb DEFAULT '{}',PRIMARY KEY(bucket_id,name));
    CREATE FUNCTION storage.foldername(text) RETURNS text[] LANGUAGE sql IMMUTABLE AS $$ SELECT string_to_array($1,'/') $$;
    CREATE FUNCTION storage.allow_only_operation(text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT COALESCE(regexp_replace(current_setting('storage.operation',true),'^storage\\.','')=regexp_replace($1,'^storage\\.',''),false) $$;
    CREATE FUNCTION storage.allow_any_operation(text[]) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT COALESCE(bool_or(storage.allow_only_operation(x)),false) FROM unnest($1)x $$;
    GRANT USAGE ON SCHEMA storage TO anon,authenticated;GRANT SELECT ON storage.objects TO anon;GRANT ALL ON storage.objects TO authenticated;ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;`);
  for (const file of [
    "20261027030000_reference_support.sql",
    "20261027040000_reference_support_guards.sql",
    "20261027080000_reference_counselor_news.sql",
    "20260803080633_d6c67529-ff8d-44fc-b2fe-99118142d379.sql",
    "20261028040000_reference_media.sql",
    "20261028110000_reference_media_capability.sql",
    "20261028120000_reference_media_attestations.sql",
    "20261028130000_reference_news_media.sql",
    "20261028140000_reference_media_storage_compat.sql",
  ])
    try {
      await db.exec(migrationSql(file));
    } catch (error) {
      const cause = error as {
        message: string;
        position?: string;
        internalPosition?: string;
        where?: string;
      };
      throw new Error(
        `${file}: ${cause.message} position=${cause.position} internal=${cause.internalPosition} context=${cause.where}`,
      );
    }
  await db.query(
    "INSERT INTO private.media_attestation_keys(singleton,secret_hex,enabled) VALUES(true,$1,true)",
    [key.toString("hex")],
  );
}, 60000);
afterAll(async () => {
  await db?.close();
});
describe("news verified attachment lifecycle", () => {
  it("reorders exactly the saved attachment set with owner CAS, retry and public snapshot isolation", async () => {
    const post = await createPost(),
      a = await attach(await artifact(post.id)),
      b = await attach(await artifact(post.id));
    await publish(post.id);
    const request = uuid(),
      args = `${q(post.id)},ARRAY[${q(b.id)},${q(a.id)}]::uuid[],${b.revision},${request}`;
    for (const actor of [IDS.customerA, IDS.unrelatedTarotist, IDS.admin])
      await expect(rpc(actor, "news_media_reorder", args)).rejects.toThrow(/FORBIDDEN/);
    await expect(
      rpc(
        IDS.tarotist,
        "news_media_reorder",
        `${q(post.id)},ARRAY[${q(a.id)},${q(a.id)}]::uuid[],${b.revision},${uuid()}`,
      ),
    ).rejects.toThrow(/INVALID/);
    await expect(
      rpc(
        IDS.tarotist,
        "news_media_reorder",
        `${q(post.id)},ARRAY[${q(a.id)}]::uuid[],${b.revision},${uuid()}`,
      ),
    ).rejects.toThrow(/INVALID/);
    await expect(
      rpc(
        IDS.tarotist,
        "news_media_reorder",
        `${q(post.id)},ARRAY[${q(a.id)},${uuid()}]::uuid[],${b.revision},${uuid()}`,
      ),
    ).rejects.toThrow(/INVALID/);
    const saved = await rpc(IDS.tarotist, "news_media_reorder", args);
    expect(await rpc(IDS.tarotist, "news_media_reorder", args)).toEqual(saved);
    expect((await list(post.id, IDS.tarotist, true)).items.map((x) => x.id)).toEqual([b.id, a.id]);
    expect((await list(post.id)).items.map((x) => x.id)).toEqual([a.id, b.id]);
    await expect(
      rpc(
        IDS.tarotist,
        "news_media_reorder",
        `${q(post.id)},ARRAY[${q(a.id)},${q(b.id)}]::uuid[],${b.revision},${uuid()}`,
      ),
    ).rejects.toThrow(/CONFLICT/);
    await publish(post.id);
    expect((await list(post.id)).items.map((x) => x.id)).toEqual([b.id, a.id]);
    await expect(list(randomUUID(), null)).rejects.toThrow(/NOT_FOUND/);
    await expect(resolve(post.id, randomUUID(), null)).rejects.toThrow(/NOT_FOUND/);
  });
  it("requires owned saved draft and verified hash confirmation before linking; retry is single attachment", async () => {
    const p = await createPost(),
      a = await artifact(p.id, false);
    await expect(attach(a)).rejects.toThrow(/UNVERIFIED/);
    await expect(attach(a, 1, IDS.customerA)).rejects.toThrow(/FORBIDDEN/);
    const b = await artifact(p.id),
      first = await attach(b);
    expect(await attach(b, 1)).toEqual(first);
    expect((await list(p.id, IDS.tarotist, true)).items).toHaveLength(1);
    for (const actor of [null, IDS.customerA, IDS.unrelatedTarotist, IDS.ops])
      await expect(list(p.id, actor, true)).rejects.toThrow(/NOT_FOUND/);
    await expect(list(p.id)).rejects.toThrow(/NOT_FOUND/);
  });
  it("publishes a media snapshot, keeps edited draft attachments private and synchronizes remove/republish", async () => {
    const p = await createPost(),
      a = await artifact(p.id),
      first = await attach(a);
    await publish(p.id);
    expect((await list(p.id)).items.map((x) => x.id)).toEqual([first.id]);
    const b = await artifact(p.id),
      second = await attach(b);
    expect((await list(p.id)).items.map((x) => x.id)).toEqual([first.id]);
    await expect(resolve(p.id, second.id)).rejects.toThrow(/NOT_FOUND/);
    await rpc(
      IDS.tarotist,
      "news_media_remove",
      `${q(p.id)},${q(first.id)},${second.revision},${uuid()}`,
    );
    expect((await list(p.id)).items.map((x) => x.id)).toEqual([first.id]);
    expect((await list(p.id, IDS.tarotist, true)).items.map((x) => x.id)).toEqual([second.id]);
    await publish(p.id);
    expect((await list(p.id)).items.map((x) => x.id)).toEqual([second.id]);
    await expect(resolve(p.id, first.id)).rejects.toThrow(/NOT_FOUND/);
  });
  it("denies long-lived signing, listing, overwrite and attached physical deletion while allowing current downloads", async () => {
    const p = await createPost(),
      a = await artifact(p.id);
    // Caller upload+RETURNING is intentionally outside the read allowlist.
    // Pinned Storage v1.81.0 probes without RETURNING and commits via its own
    // internal service session; this is a rejection check, not that HTTP proof.
    await expect(artifact(p.id, false, true)).rejects.toThrow(
      /News attachment current visibility required/,
    );
    await attach(a);
    await publish(p.id);
    const query = `SELECT name FROM storage.objects WHERE name=${q(a.object)}`;
    expect((await operation(null, "storage.object.get_authenticated", query)).rows).toHaveLength(1);
    for (const actor of [null, IDS.customerA, IDS.tarotist])
      for (const op of [
        "storage.object.sign",
        "storage.object.sign_many",
        "storage.render.image_sign",
        "storage.object.list",
        "storage.object.copy",
        "",
      ])
        expect((await operation(actor, op, query)).rows).toHaveLength(0);
    expect(
      (
        await operation(
          IDS.tarotist,
          "storage.object.delete_many",
          `DELETE FROM storage.objects WHERE name=${q(a.object)} RETURNING name`,
        )
      ).rows,
    ).toHaveLength(0);
    expect(
      (
        await operation(
          IDS.tarotist,
          "storage.object.upload_update",
          `UPDATE storage.objects SET metadata='{}' WHERE name=${q(a.object)} RETURNING name`,
        )
      ).rows,
    ).toHaveLength(0);
  });
  it("allows only own unattached cleanup and limits drafts to three with stale CAS protection", async () => {
    const p = await createPost(),
      orphan = await artifact(p.id);
    expect(
      (
        await operation(
          IDS.customerA,
          "storage.object.delete_many",
          `DELETE FROM storage.objects WHERE name=${q(orphan.object)} RETURNING name`,
        )
      ).rows,
    ).toHaveLength(0);
    expect(
      (
        await operation(
          IDS.tarotist,
          "storage.object.delete_many",
          `DELETE FROM storage.objects WHERE name=${q(orphan.object)} RETURNING name`,
        )
      ).rows,
    ).toHaveLength(1);
    const a = await artifact(p.id);
    await attach(a);
    const b = await artifact(p.id);
    await expect(attach(b, 1)).rejects.toThrow(/CONFLICT/);
    await attach(b);
    await attach(await artifact(p.id));
    await expect(attach(await artifact(p.id))).rejects.toThrow(/LIMIT/);
    expect((await list(p.id, IDS.tarotist, true)).items).toHaveLength(3);
  });
  it("hides file metadata and bytes after moderation, unpublication or deletion without changing saved originals", async () => {
    const p = await createPost(),
      a = await artifact(p.id),
      file = await attach(a);
    await publish(p.id);
    await db.exec(
      `UPDATE private.counselor_news SET hidden=true,publication_revision=publication_revision+1 WHERE id=${q(p.id)}`,
    );
    await expect(resolve(p.id, file.id)).rejects.toThrow(/NOT_FOUND/);
    expect(
      (
        await operation(
          null,
          "object.get_authenticated",
          `SELECT name FROM storage.objects WHERE name=${q(a.object)}`,
        )
      ).rows,
    ).toHaveLength(0);
    expect((await list(p.id, IDS.tarotist, true)).items).toHaveLength(1);
    await db.exec(`UPDATE private.counselor_news SET hidden=false WHERE id=${q(p.id)}`);
    await publish(p.id, "unpublish");
    await expect(list(p.id)).rejects.toThrow(/NOT_FOUND/);
    await publish(p.id);
    await publish(p.id, "delete");
    await expect(resolve(p.id, file.id, IDS.tarotist, true)).rejects.toThrow(/NOT_FOUND/);
    expect(
      (
        await operation(
          IDS.tarotist,
          "object.get_authenticated",
          `SELECT name FROM storage.objects WHERE name=${q(a.object)}`,
        )
      ).rows,
    ).toHaveLength(0);
    expect(
      (await db.query(`SELECT metadata FROM storage.objects WHERE name=${q(a.object)}`)).rows,
    ).toEqual([{ metadata: { size: 100, mimetype: "image/png" } }]);
  });
});
