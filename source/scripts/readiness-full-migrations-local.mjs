import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import postgres from "postgres";
import { sourceFingerprint } from "./source-fingerprint.mjs";

// Diagnostic only: original migrations, fresh database, no fake Supabase services.
// A BLOCKED receipt is expected on a plain PostgreSQL cluster and exits with 2.
const source = path.resolve(import.meta.dirname, "..");
const local = path.resolve(source, "../.local/integration-2026-10-26");
const reference = JSON.parse(
  fs
    .readFileSync(path.join(local, "native-pg17-connection-reference.json"), "utf8")
    .replace(/^\uFEFF/, ""),
);
if (
  reference.host !== "127.0.0.1" ||
  reference.port !== 54426 ||
  reference.database !== "daon_integration_20261026" ||
  reference.username !== "daon_local_admin" ||
  path.dirname(path.resolve(reference.passwordFile)) !== local
)
  throw Error("native_target_not_isolated");
const configuration = {
  host: reference.host,
  port: reference.port,
  username: reference.username,
  password: fs
    .readFileSync(reference.passwordFile, "utf8")
    .replace(/^\uFEFF/, "")
    .trim(),
  prepare: false,
  max: 1,
  connect_timeout: 5,
  onnotice: () => {},
};
const manifest = (directory) =>
  fs
    .readdirSync(path.join(source, directory))
    .filter((name) => name.endsWith(".sql"))
    .sort()
    .map((name) => ({
      file: `${directory}/${name}`,
      sha256: crypto
        .createHash("sha256")
        .update(fs.readFileSync(path.join(source, directory, name)))
        .digest("hex"),
    }));
const supabase = manifest("supabase/migrations");
const drizzle = manifest("drizzle/migrations");
const startedAt = new Date().toISOString();
const sourceHashBefore = sourceFingerprint(source);
const admin = postgres({ ...configuration, database: reference.database });
const identity =
  await admin`SELECT current_database() db,current_setting('listen_addresses') bind,current_setting('data_directory') directory`;
if (
  identity[0]?.db !== reference.database ||
  identity[0]?.bind !== "127.0.0.1" ||
  path.resolve(String(identity[0]?.directory)) !== path.resolve(reference.clusterDirectory)
) {
  await admin.end();
  throw Error("native_cluster_identity_mismatch");
}
const database = `daon_test_full_replay_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
await admin.unsafe(`CREATE DATABASE "${database}" TEMPLATE template0`);
await admin.end();
const sql = postgres({ ...configuration, database });
const receipt = {
  startedAt,
  sourceHashBefore,
  layer:
    "Native PostgreSQL 17; blank database; no Auth/Storage/Realtime/cron scaffolding; not Supabase",
  database,
  target: { host: "127.0.0.1", port: 54426 },
  syntheticScaffolding: false,
  clusterRolesPreexisting: ["anon", "authenticated", "service_role"],
  phaseOrder:
    "Supabase filenames ascending; Drizzle deferred until Supabase succeeds and lineage is reviewed",
  supabaseCount: supabase.length,
  drizzleCount: drizzle.length,
  migrations: { supabase, drizzle },
  applied: [],
  attempted: [],
  failed: null,
  status: "NOT_RUN",
  drizzleStatus: "NOT_RUN",
  externalCalls: 0,
  productionConnections: 0,
};
try {
  await sql.unsafe("SET statement_timeout='15s'; SET lock_timeout='3s'").simple();
  receipt.services = [
    ...(await sql`SELECT name,installed_version,default_version FROM pg_available_extensions WHERE name IN ('pg_cron','pg_net','pgcrypto','btree_gist','supabase_vault') ORDER BY name`),
  ];
  for (const migration of supabase) {
    receipt.attempted.push(migration.file);
    await sql`BEGIN`;
    try {
      await sql.unsafe(fs.readFileSync(path.join(source, migration.file), "utf8")).simple();
      await sql`COMMIT`;
      receipt.applied.push(migration.file);
    } catch (error) {
      await sql`ROLLBACK`;
      // No SQL source, parameters, server detail or secret-bearing stack in receipt.
      receipt.failed = {
        file: migration.file,
        sqlstate: typeof error.code === "string" ? error.code : "unknown",
        message: String(error.message)
          .replace(/[\r\n]+/g, " ")
          .slice(0, 300),
        position: error.position ?? null,
        transaction: "rolled back; no partial statements from this file retained",
      };
      receipt.status = "BLOCKED";
      break;
    }
  }
  if (!receipt.failed) receipt.status = "SUPABASE_SQL_APPLIED_DRIZZLE_LINEAGE_NOT_RUN";
} finally {
  await sql.end({ timeout: 5 });
  receipt.finishedAt = new Date().toISOString();
  receipt.sourceHashAfter = sourceFingerprint(source);
  receipt.codeUnchanged = receipt.sourceHashBefore === receipt.sourceHashAfter;
  receipt.exitCode = receipt.failed ? 2 : 0;
  const output = path.join(local, `full-migration-replay-${startedAt.replace(/[:.]/g, "-")}.json`);
  fs.writeFileSync(output, JSON.stringify(receipt, null, 2));
  console.log(
    JSON.stringify(
      {
        status: receipt.status,
        supabaseCount: receipt.supabaseCount,
        drizzleCount: receipt.drizzleCount,
        attemptedCount: receipt.attempted.length,
        appliedCount: receipt.applied.length,
        failed: receipt.failed,
        evidence: output,
      },
      null,
      2,
    ),
  );
  process.exitCode = receipt.exitCode;
}
