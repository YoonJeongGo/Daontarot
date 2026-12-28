// @vitest-environment node
import { PGlite } from "@electric-sql/pglite";
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { it, expect } from "vitest";
import { asUser, createBookingDb, IDS, migrationSql } from "./booking-db";

it("keeps legacy data offline, closes direct access and preserves both human-service catalogs", async () => {
  const db = new PGlite({ extensions: { btree_gist, pgcrypto } });
  try {
    await createBookingDb({}, db);
    await db.exec("CREATE SCHEMA extensions; CREATE EXTENSION pgcrypto WITH SCHEMA extensions");
    for (const name of [
      "20261025040000_ai_request_guard",
      "20261026040000_tarot_history",
      "20261027030000_reference_support",
      "20261027040000_reference_support_guards",
      "20261028030000_reference_content_flows",
      "20261028160000_reference_ai_conversations",
    ])
      await db.exec(migrationSql(name + ".sql"));
    await db.exec(`INSERT INTO public.tarot_readings(user_id,question,cards) VALUES ('${IDS.customerA}','fixture','[]');
      INSERT INTO private.ai_rooms(owner_id,persona,title,create_request) VALUES ('${IDS.customerA}','mind','fixture',gen_random_uuid());
      UPDATE private.ai_conversation_settings SET enabled=true;
      GRANT ALL ON public.tarot_readings TO authenticated;`);
    await db.exec(migrationSql("20261228010000_retire_ai.sql"));
    const permissions = await db.query<{ ok: boolean }>(`
      SELECT NOT has_function_privilege(actor,p.oid,'EXECUTE') AS ok
      FROM pg_proc p CROSS JOIN unnest(ARRAY['anon','authenticated','service_role']) AS r(actor)
      WHERE p.pronamespace='public'::regnamespace AND (p.proname ~ '^ai_' OR p.proname LIKE '%tarot_request'
      OR p.proname IN ('list_own_tarot_history','delete_own_tarot_reading'))`);
    expect(permissions.rows).toHaveLength(39);
    expect(permissions.rows.every((r) => r.ok)).toBe(true);
    await expect(asUser(db, IDS.customerA, "select * from tarot_readings")).rejects.toThrow(
      /permission denied/,
    );
    expect((await db.query("select title from private.ai_rooms")).rows).toEqual([
      { title: "fixture" },
    ]);
    expect((await db.query("select question from public.tarot_readings")).rows).toEqual([
      { question: "fixture" },
    ]);
    for (const [actor, manage] of [
      [IDS.admin, true],
      [IDS.customerA, false],
    ] as const) {
      const data = JSON.stringify(
        (await asUser(db, actor, `SELECT play_catalog_list(${manage})`)).rows,
      );
      expect(data).toContain("relationship");
      expect(data).not.toMatch(/ai-reflection|ai-companion/);
    }
    await expect(asUser(db, IDS.customerA, "SELECT play_catalog_list(true)")).rejects.toThrow();
  } finally {
    await db.close();
  }
}, 60000);
