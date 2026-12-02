// Real SQL + pgcrypto in PGlite. Auth claims/sessions below are explicit fixtures,
// not official Supabase Auth or independent-process/native PostgreSQL evidence.
// @vitest-environment node
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { beforeAll, afterAll, beforeEach, describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
let db: PGlite;
const key = "22".repeat(32),
  owner = "40000000-0000-4000-8000-000000000001",
  session = "40000000-0000-4000-8000-000000000002",
  other = "40000000-0000-4000-8000-000000000003",
  otherSession = "40000000-0000-4000-8000-000000000004";
const payload = (overrides: Record<string, unknown> = {}) => ({
  version: "naver-boundary-v1",
  action: "begin",
  issuedAt: Date.now(),
  stateHash: "a".repeat(64),
  browserHash: "b".repeat(64),
  sessionHash: "c".repeat(64),
  userId: null,
  sessionId: null,
  purpose: "sign_in",
  returnTo: "/mypage",
  ...overrides,
});
beforeAll(async () => {
  db = new PGlite({ extensions: { pgcrypto } });
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS; CREATE SCHEMA auth; CREATE SCHEMA private; CREATE SCHEMA extensions; CREATE EXTENSION pgcrypto WITH SCHEMA extensions;
    CREATE TABLE auth.sessions(id uuid PRIMARY KEY,user_id uuid NOT NULL);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.role',true),'') $$;
    CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT jsonb_build_object('session_id',nullif(current_setting('request.jwt.claim.session_id',true),'')) $$;
    GRANT USAGE ON SCHEMA auth TO anon,authenticated,service_role;
    INSERT INTO auth.sessions VALUES('${session}','${owner}'),('${otherSession}','${other}');`);
  await db.exec(
    readFileSync(
      resolve(process.cwd(), "supabase/migrations/20261031030000_naver_durable_boundary.sql"),
      "utf8",
    ),
  );
}, 60_000);
beforeEach(async () => {
  await db.exec(
    `TRUNCATE private.naver_boundary_states; DELETE FROM private.naver_boundary_keys; INSERT INTO private.naver_boundary_keys VALUES('naver-boundary-v1','${key}',true);`,
  );
});
afterAll(async () => {
  await db?.close();
});
async function call(
  data: Record<string, unknown>,
  opts: { role?: string; user?: string; session?: string; signature?: string } = {},
) {
  const text = JSON.stringify(data),
    sig =
      opts.signature ??
      createHmac("sha256", Buffer.from(key, "hex"))
        .update("action:naver-boundary-v1:" + text)
        .digest("hex");
  const role = opts.role ?? "anon";
  await db.exec(`BEGIN; SET LOCAL ROLE ${role};`);
  try {
    await db.query(
      "SELECT set_config('request.jwt.claim.role',$1,true),set_config('request.jwt.claim.sub',$2,true),set_config('request.jwt.claim.session_id',$3,true)",
      [role, opts.user ?? "", opts.session ?? ""],
    );
    const result = await db.query<{ result: { status: string } }>(
      "SELECT public.naver_boundary_action($1,$2) result",
      [text, sig],
    );
    await db.exec("COMMIT");
    return result.rows[0].result;
  } catch (error) {
    await db.exec("ROLLBACK");
    throw error;
  }
}
function existing(action = "consume", extra: Record<string, unknown> = {}) {
  const p = payload({ action, callbackKind: "code", ...extra });
  delete (p as Record<string, unknown>).purpose;
  delete (p as Record<string, unknown>).returnTo;
  if (action !== "consume") delete (p as Record<string, unknown>).callbackKind;
  return p;
}
describe("Naver SQL durable one-time boundary", () => {
  it("stores only hashed bindings and consumes the normal anonymous path once", async () => {
    expect((await call(payload())).status).toBe("PENDING_LOCAL_BOUNDARY_ONLY");
    expect(await call(existing())).toMatchObject({
      status: "CALLBACK_CONSUMED_NO_PROVIDER",
      purpose: "sign_in",
      returnTo: "/mypage",
    });
    expect((await call(existing())).status).toBe("INVALID_OR_USED");
    const columns = await db.query<{ column_name: string }>(
      "SELECT column_name FROM information_schema.columns WHERE table_schema='private' AND table_name='naver_boundary_states'",
    );
    expect(columns.rows.map((x) => x.column_name).join(" ")).not.toMatch(
      /token|code|profile|email|password/,
    );
  });
  it("allows only current caller/session linking and rejects forged user/session claims", async () => {
    const input = payload({ purpose: "link", userId: owner, sessionId: session });
    await expect(call(input)).rejects.toThrow(/NAVER_CALLER_INVALID/);
    await expect(
      call(input, { role: "authenticated", user: other, session: otherSession }),
    ).rejects.toThrow(/NAVER_CALLER_INVALID/);
    expect((await call(input, { role: "authenticated", user: owner, session })).status).toBe(
      "PENDING_LOCAL_BOUNDARY_ONLY",
    );
    expect(
      (
        await call(existing("consume", { userId: owner, sessionId: session }), {
          role: "authenticated",
          user: owner,
          session,
        })
      ).status,
    ).toBe("CALLBACK_CONSUMED_NO_PROVIDER");
  });
  it("burns a pending attempt on account/session switch rather than linking the new caller", async () => {
    await call(payload({ purpose: "link", userId: owner, sessionId: session }), {
      role: "authenticated",
      user: owner,
      session,
    });
    expect(
      (
        await call(existing("consume", { userId: other, sessionId: otherSession }), {
          role: "authenticated",
          user: other,
          session: otherSession,
        })
      ).status,
    ).toBe("INVALID_OR_USED");
    expect(
      (
        await call(existing("consume", { userId: owner, sessionId: session }), {
          role: "authenticated",
          user: owner,
          session,
        })
      ).status,
    ).toBe("INVALID_OR_USED");
    expect(
      (await db.query<{ outcome: string }>("SELECT outcome FROM private.naver_boundary_states"))
        .rows[0].outcome,
    ).toBe("account_changed");
  });
  it("rejects another browser without consuming the legitimate attempt", async () => {
    await call(payload());
    expect((await call(existing("consume", { browserHash: "d".repeat(64) }))).status).toBe(
      "INVALID_OR_USED",
    );
    expect((await call(existing())).status).toBe("CALLBACK_CONSUMED_NO_PROVIDER");
  });
  it("supersedes an old tab atomically; replay of an old begin cannot cancel the new tab", async () => {
    await call(payload());
    await call(payload({ stateHash: "d".repeat(64) }));
    expect((await call(payload())).status).toBe("INVALID_OR_USED");
    expect((await call(existing())).status).toBe("INVALID_OR_USED");
    expect((await call(existing("consume", { stateHash: "d".repeat(64) }))).status).toBe(
      "CALLBACK_CONSUMED_NO_PROVIDER",
    );
  });
  it("persists cancellation and never reopens a consumed or cancelled state", async () => {
    await call(payload());
    expect((await call(existing("cancel"))).status).toBe("CANCELLED");
    expect((await call(existing("status"))).status).toBe("INVALID_OR_USED");
    expect((await call(existing())).status).toBe("INVALID_OR_USED");
  });
  it("keeps a browser issuance limit in the database across handler instances", async () => {
    for (let index = 0; index < 64; index++)
      expect(
        (await call(payload({ stateHash: index.toString(16).padStart(64, "0") }))).status,
      ).toBe("PENDING_LOCAL_BOUNDARY_ONLY");
    expect((await call(payload({ stateHash: "e".repeat(64) }))).status).toBe("LIMITED");
    expect(
      (await call(existing("status", { stateHash: (63).toString(16).padStart(64, "0") }))).status,
    ).toBe("PENDING_LOCAL_BOUNDARY_ONLY");
  });
  it("uses database expiry, not caller-provided expiry or a process memory clock", async () => {
    await call(payload());
    await db.exec(
      "UPDATE private.naver_boundary_states SET expires_at=clock_timestamp()-interval '1 second'",
    );
    expect((await call(existing())).status).toBe("INVALID_OR_USED");
    expect(
      (await db.query<{ outcome: string }>("SELECT outcome FROM private.naver_boundary_states"))
        .rows[0].outcome,
    ).toBe("expired");
  });
  it.each(["invalid", "error"])(
    "burns the state for %s callback outcomes",
    async (callbackKind) => {
      await call(payload());
      expect((await call(existing("consume", { callbackKind }))).status).toBe(
        callbackKind === "error" ? "PROVIDER_REJECTED" : "INVALID_OR_USED",
      );
      expect((await call(existing())).status).toBe("INVALID_OR_USED");
    },
  );
  it("rejects stale signed actions and a missing/disabled dedicated key", async () => {
    await expect(call(payload({ issuedAt: Date.now() - 120000 }))).rejects.toThrow(
      /NAVER_BOUNDARY_INVALID/,
    );
    await db.exec("UPDATE private.naver_boundary_keys SET enabled=false");
    await expect(call(payload())).rejects.toThrow(/NAVER_BOUNDARY_DISABLED/);
  });
  it("rejects raw RPC forgery, service role and access to either private table", async () => {
    await expect(call(payload(), { signature: "0".repeat(64) })).rejects.toThrow(
      /NAVER_BOUNDARY_DENIED/,
    );
    await expect(call(payload(), { role: "service_role" })).rejects.toThrow(/permission denied/);
    for (const role of ["anon", "authenticated", "service_role"])
      for (const table of ["naver_boundary_keys", "naver_boundary_states"]) {
        await db.exec(`BEGIN; SET LOCAL ROLE ${role}`);
        try {
          await expect(db.query(`SELECT * FROM private.${table}`)).rejects.toThrow(
            /permission denied/,
          );
        } finally {
          await db.exec("ROLLBACK");
        }
      }
  });
  it("rejects a cryptographically authenticated but no-longer-live Auth session", async () => {
    await expect(
      call(
        payload({
          purpose: "link",
          userId: owner,
          sessionId: "40000000-0000-4000-8000-000000000099",
        }),
        { role: "authenticated", user: owner, session: "40000000-0000-4000-8000-000000000099" },
      ),
    ).rejects.toThrow(/NAVER_CALLER_INVALID/);
  });
  it.each([
    { purpose: "link" },
    { returnTo: "//evil.invalid" },
    { profile: { id: "synthetic" } },
    { callbackKind: "code" },
    { action: null },
  ])("rejects signed but invalid begin input %j", async (change) => {
    await expect(call(payload(change))).rejects.toThrow(/NAVER_/);
  });
});
