import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import postgres from "postgres";
import type { PGlite } from "@electric-sql/pglite";
import { createBookingDb } from "../db/booking-db";

// Only the separately prepared, disposable loopback cluster is accepted.
// This is real PostgreSQL with synthetic Auth/Storage scaffolding, NOT Supabase.
export async function createNativeBookingDb(
  label: string,
  options: { hardened?: boolean; withCreationNotifications?: boolean } = {},
) {
  const local = path.resolve(process.cwd(), "../.local/integration-2026-10-26");
  const ref = JSON.parse(
    fs
      .readFileSync(path.join(local, "native-pg17-connection-reference.json"), "utf8")
      .replace(/^\uFEFF/, ""),
  );
  if (
    ref.host !== "127.0.0.1" ||
    ref.port !== 54426 ||
    ref.database !== "daon_integration_20261026" ||
    ref.username !== "daon_local_admin" ||
    !/^[-a-z0-9_]+$/.test(label)
  )
    throw Error("native_target_not_isolated");
  const secretFile = path.resolve(ref.passwordFile);
  if (path.dirname(secretFile) !== local) throw Error("secret_path_outside_fixture");
  const password = fs
    .readFileSync(secretFile, "utf8")
    .replace(/^\uFEFF/, "")
    .trim();
  const config = {
    host: ref.host,
    port: ref.port,
    username: ref.username,
    password,
    prepare: false,
    max: 1,
    idle_timeout: 0,
    connect_timeout: 5,
    onnotice: () => {},
  };
  const admin = postgres({ ...config, database: ref.database });
  const identity =
    await admin`SELECT current_database() AS db, current_setting('listen_addresses') AS bind, current_setting('data_directory') AS directory`;
  if (
    identity[0]?.db !== ref.database ||
    identity[0]?.bind !== "127.0.0.1" ||
    path.resolve(String(identity[0]?.directory)) !== path.resolve(ref.clusterDirectory)
  ) {
    await admin.end();
    throw Error("native_cluster_identity_mismatch");
  }
  const database = `daon_test_${label}_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  await admin.unsafe(`CREATE DATABASE "${database}"`);
  await admin.end();
  const clients: ReturnType<typeof postgres>[] = [];
  const connect = () => {
    const client = postgres({ ...config, database });
    clients.push(client);
    return client;
  };
  const sql = connect();
  const adapter = {
    exec: async (query: string) => {
      const roles =
        "CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;";
      const safeRoles =
        "DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon; END IF; IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated; END IF; IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role BYPASSRLS; END IF; END $$;";
      await sql.unsafe(query.replace(roles, () => safeRoles)).simple();
      return [];
    },
    query: async (query: string, params: unknown[] = []) => ({
      rows: [...(await sql.unsafe(query, params as never[]))],
    }),
    close: async () => {
      await Promise.all(clients.map((c) => c.end({ timeout: 5 })));
    },
  } as unknown as PGlite;
  try {
    await createBookingDb(options, adapter);
  } catch (error) {
    await adapter.close();
    throw error;
  }
  return { db: adapter, sql, connect, database, close: () => adapter.close() };
}
export async function actorBegin(sql: ReturnType<typeof postgres>, id: string) {
  if (!/^[0-9a-f-]{36}$/.test(id)) throw Error("invalid_synthetic_actor");
  await sql
    .unsafe(
      `BEGIN; SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub','${id}',true)`,
    )
    .simple();
}
