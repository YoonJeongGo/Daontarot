// Real migration SQL in a partial PGlite fixture, not official Supabase/Auth proof.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createBookingDb, IDS, migrationSql } from "./booking-db";

let db: PGlite;
beforeEach(async () => {
  db = await createBookingDb();
  await db.exec(migrationSql("20261027030000_reference_support.sql"));
  await db.exec(migrationSql("20261027040000_reference_support_guards.sql"));
});
afterEach(async () => {
  await db?.close();
});
const q = (value: string) => `'${value.replaceAll("'", "''")}'`;
async function rpc<T = Record<string, unknown>>(
  user: string | null,
  name: string,
  args = "",
): Promise<T> {
  const result = await asUser(db, user, `SELECT public.${name}(${args}) value`);
  return (result.rows[0] as { value: T }).value;
}
const create = (user: string, requestId = randomUUID()) =>
  rpc<{ ticketId: string; page: number }>(
    user,
    "support_create_ticket",
    `'account','합성 제목','합성 문의',${q(requestId)}`,
  );
const save = (id: string | null = null, revision = 0, version = "1") =>
  rpc<{ documentId: string; revision: number }>(
    IDS.admin,
    "support_save_document",
    `${id ? q(id) : "NULL"},'policy','terms','합성 정책','합성 검증 내용',${q(version)},${revision},${q(randomUUID())}`,
  );
const publishArgs = (
  id: string,
  publicationRevision: number,
  publish = true,
  requestId = randomUUID(),
  revision = 1,
) => `${q(id)},${revision},${publish},true,${q(requestId)},${publicationRevision}`;
const publish = (
  id: string,
  publicationRevision: number,
  published = true,
  requestId = randomUUID(),
  revision = 1,
) =>
  rpc(
    IDS.admin,
    "support_publish_document",
    publishArgs(id, publicationRevision, published, requestId, revision),
  );

describe("reference support guard SQL", () => {
  it("REF-SUPPORT-WHITESPACE: rejects direct RPC tab/newline-only required text without partial records", async () => {
    const blank = q("\t\n\r  ");
    await expect(
      rpc(
        IDS.customerA,
        "support_create_ticket",
        `'account',${blank},'합성 본문',${q(randomUUID())}`,
      ),
    ).rejects.toThrow(/nonblank/);
    await expect(
      rpc(
        IDS.customerA,
        "support_create_ticket",
        `'account','합성 제목',${blank},${q(randomUUID())}`,
      ),
    ).rejects.toThrow(/nonblank/);
    expect(
      (await db.query("SELECT count(*)::int total FROM private.support_tickets")).rows[0],
    ).toEqual({ total: 0 });
    const ticket = await create(IDS.customerA);
    await expect(
      rpc(
        IDS.customerA,
        "support_send_message",
        `${q(ticket.ticketId)},${blank},${q(randomUUID())}`,
      ),
    ).rejects.toThrow(/nonblank/);
    for (const field of ["category", "title", "body", "version"]) {
      const value = {
        category: "general",
        title: "합성 제목",
        body: "합성 본문",
        version: "1",
        [field]: "\t\n\r  ",
      };
      await expect(
        rpc(
          IDS.admin,
          "support_save_document",
          `NULL,'faq',${q(value.category)},${q(value.title)},${q(value.body)},${q(value.version)},0,${q(randomUUID())}`,
        ),
      ).rejects.toThrow(/nonblank/);
    }
    expect(
      (await db.query("SELECT count(*)::int total FROM private.support_documents")).rows[0],
    ).toEqual({ total: 0 });
    expect(
      (await db.query("SELECT count(*)::int total FROM private.support_messages")).rows[0],
    ).toEqual({ total: 1 });
  });
  it.each([
    { user: IDS.customerA, limit: 30, label: "customer" },
    { user: IDS.admin, limit: 120, label: "admin" },
  ])(
    "REF-SUPPORT-CAP-$label: counts new-ticket messages in the same hourly limit and preserves retries",
    async ({ user, limit }) => {
      const requestId = randomUUID();
      const ticket = await create(user, requestId);
      for (let n = 1; n < limit; n++)
        await rpc(
          user,
          "support_send_message",
          `${q(ticket.ticketId)},'합성 후속',${q(randomUUID())}`,
        );
      await expect(create(user)).rejects.toThrow("SUPPORT_RATE_LIMIT");
      expect(await create(user, requestId)).toEqual(ticket);
      expect(
        (
          await db.query(
            "SELECT count(*)::int total FROM private.support_messages WHERE author_id=$1",
            [user],
          )
        ).rows[0],
      ).toEqual({ total: limit });
      expect(
        (
          await db.query(
            "SELECT count(*)::int total FROM private.support_tickets WHERE owner_id=$1",
            [user],
          )
        ).rows[0],
      ).toEqual({ total: 1 });
      await expect(create(IDS.customerB)).resolves.toMatchObject({ page: 1 });
    },
  );

  it("REF-SUPPORT-PUBLICATION-CAS: rejects stale publish and unpublish independently of unchanged content revision", async () => {
    const document = await save();
    expect(
      await rpc(IDS.admin, "support_get_document", `${q(document.documentId)},true`),
    ).toMatchObject({ document: { revision: 1, publicationRevision: 0 } });
    expect(await publish(document.documentId, 0)).toMatchObject({
      published: true,
      revision: 1,
      publicationRevision: 1,
    });
    await expect(publish(document.documentId, 0, false)).rejects.toThrow("SUPPORT_CONFLICT");
    expect(await rpc(null, "support_get_document", q(document.documentId))).toMatchObject({
      document: { revision: 1, publicationRevision: 1 },
    });
    expect(await publish(document.documentId, 1, false)).toMatchObject({
      published: false,
      revision: 1,
      publicationRevision: 2,
    });
    await expect(publish(document.documentId, 1, true)).rejects.toThrow("SUPPORT_CONFLICT");
    await expect(rpc(null, "support_get_document", q(document.documentId))).rejects.toThrow(
      "SUPPORT_NOT_FOUND",
    );
    await save(document.documentId, 1, "2");
    await expect(publish(document.documentId, 2, true, randomUUID(), 1)).rejects.toThrow(
      "SUPPORT_CONFLICT",
    );
    expect(await publish(document.documentId, 2, true, randomUUID(), 2)).toMatchObject({
      published: true,
      revision: 2,
      publicationRevision: 3,
    });
  });

  it("REF-SUPPORT-PUBLICATION-RETRY: replays lost success without restoring an obsolete public state", async () => {
    const document = await save();
    const requestId = randomUUID();
    const first = await publish(document.documentId, 0, true, requestId);
    expect(await publish(document.documentId, 0, true, requestId)).toEqual(first);
    await publish(document.documentId, 1, false);
    expect(await publish(document.documentId, 0, true, requestId)).toEqual(first);
    await expect(publish(document.documentId, 2, true, requestId)).rejects.toThrow(
      "SUPPORT_REQUEST_CONFLICT",
    );
    expect(
      await rpc(IDS.admin, "support_get_document", `${q(document.documentId)},true`),
    ).toMatchObject({ document: { publicationRevision: 2, publishedRevision: null } });
    expect(
      (
        await db.query(
          "SELECT count(*)::int total FROM private.support_events WHERE document_id=$1 AND action IN ('document_published','document_unpublished')",
          [document.documentId],
        )
      ).rows[0],
    ).toEqual({ total: 2 });
  });

  it("REF-SUPPORT-GUARD-ACL: requires the new publication argument and keeps DB authorization/private ACLs", async () => {
    const document = await save();
    const args = publishArgs(document.documentId, 0);
    for (const user of [IDS.customerA, IDS.customerB, IDS.tarotist, IDS.unrelatedTarotist, IDS.ops])
      await expect(rpc(user, "support_publish_document", args)).rejects.toThrow(
        "SUPPORT_FORBIDDEN",
      );
    await expect(rpc(null, "support_publish_document", args)).rejects.toThrow(/permission denied/);
    await expect(
      rpc(
        IDS.admin,
        "support_publish_document",
        `${q(document.documentId)},1,true,true,${q(randomUUID())}`,
      ),
    ).rejects.toThrow(/does not exist/);
    await expect(
      rpc(
        IDS.admin,
        "support_publish_document",
        `${q(document.documentId)},1,true,true,${q(randomUUID())},NULL`,
      ),
    ).rejects.toThrow("SUPPORT_INVALID");
    const acl = await db.query<{
      oldGone: boolean;
      newAllowed: boolean;
      anonDenied: boolean;
      serviceDenied: boolean;
    }>(`SELECT
      to_regprocedure('public.support_publish_document(uuid,integer,boolean,boolean,uuid)') IS NULL AS "oldGone",
      has_function_privilege('authenticated','public.support_publish_document(uuid,integer,boolean,boolean,uuid,integer)','EXECUTE') AS "newAllowed",
      NOT has_function_privilege('anon','public.support_publish_document(uuid,integer,boolean,boolean,uuid,integer)','EXECUTE') AS "anonDenied",
      NOT has_function_privilege('service_role','public.support_publish_document(uuid,integer,boolean,boolean,uuid,integer)','EXECUTE') AS "serviceDenied"`);
    expect(acl.rows[0]).toEqual({
      oldGone: true,
      newAllowed: true,
      anonDenied: true,
      serviceDenied: true,
    });
    await expect(asUser(db, IDS.admin, "SELECT * FROM private.support_documents")).rejects.toThrow(
      /permission denied/,
    );
    await expect(
      rpc(null, "support_create_ticket", `'account','합성 제목','합성 본문',${q(randomUUID())}`),
    ).rejects.toThrow(/permission denied/);
  });
});
