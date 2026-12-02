import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import postgres from "postgres";
import { createNativeBookingDb, actorBegin } from "./native-db";
import { IDS, migrationSql, seedBooking } from "../db/booking-db";
import {
  issueSandboxOrder,
  receiveDepositCallback,
  recoverSandboxQueue,
  type SandboxOrder,
  type SandboxStore,
} from "../../server/payment-sandbox-core";
import { LocalSimulatorProvider } from "../../server/payment-sandbox-provider";

// Executed ONLY as a separately bundled child process. No Supabase server,
// HTTP provider or production environment is substituted by this fixture.
const cfg = {
  projectRef: "local-native-payment-restart",
  environment: "simulation",
  merchantId: "local-simulator",
};
const base = path.resolve(process.cwd(), "../.local/integration-2026-10-26");
const [mode, resultDirectory] = process.argv.slice(2);
const directory = path.resolve(resultDirectory ?? "");
if (
  !["stage", "recover"].includes(mode) ||
  !directory.startsWith(path.join(base, "payment-restart") + path.sep)
)
  throw Error("invalid_restart_fixture_arguments");
const manifestPath = path.join(directory, "manifest.json");
type Manifest = { database: string; orderId: string; bookingId: string; firstPid: number };
let httpCalls = 0;
globalThis.fetch = async () => {
  httpCalls++;
  throw Error("external_http_forbidden_in_restart_fixture");
};

function storeFor(sql: ReturnType<typeof postgres>): SandboxStore {
  return {
    async call<T>(action: string, id: string | null, payload: Record<string, unknown> = {}) {
      const rows =
        await sql`SELECT payment_sandbox_backend(${action},${id},${sql.json({ ...payload, ...cfg } as never)}::jsonb) AS result`;
      return rows[0].result as T;
    },
  };
}

// Reconnect to the exact persisted fixture DB after the creator process died.
// Independently repeat the native cluster identity gates; never accept a URL.
async function reconnect(database: string) {
  assert.match(database, /^daon_test_payment_restart_[a-f0-9]{12}$/);
  const ref = JSON.parse(
    fs
      .readFileSync(path.join(base, "native-pg17-connection-reference.json"), "utf8")
      .replace(/^\uFEFF/, ""),
  );
  assert.equal(ref.host, "127.0.0.1");
  assert.equal(ref.port, 54426);
  assert.equal(ref.database, "daon_integration_20261026");
  assert.equal(ref.username, "daon_local_admin");
  assert.equal(path.dirname(path.resolve(ref.passwordFile)), base);
  const sql = postgres({
    host: ref.host,
    port: ref.port,
    database,
    username: ref.username,
    password: fs
      .readFileSync(ref.passwordFile, "utf8")
      .replace(/^\uFEFF/, "")
      .trim(),
    max: 1,
    prepare: false,
    connect_timeout: 5,
    idle_timeout: 0,
    onnotice: () => {},
  });
  try {
    const [identity] =
      await sql`SELECT current_database() AS db,current_setting('listen_addresses') AS bind,current_setting('data_directory') AS directory`;
    assert.equal(identity.db, database);
    assert.equal(identity.bind, "127.0.0.1");
    assert.equal(path.resolve(identity.directory), path.resolve(ref.clusterDirectory));
    return sql;
  } catch (error) {
    await sql.end({ timeout: 5 });
    throw error;
  }
}

async function stage() {
  const fixture = await createNativeBookingDb("payment_restart");
  await fixture.db.exec(migrationSql("20261026010000_payment_sandbox.sql"));
  await fixture.sql
    .unsafe(
      `UPDATE private.payment_sandbox_config SET enabled=true,project_ref='${cfg.projectRef}';
    INSERT INTO private.payment_sandbox_users VALUES('${IDS.customerA}'); UPDATE tarotists SET price_30min=50000;`,
    )
    .simple();
  const bookingId = "30000000-0000-4000-9000-000000000901";
  await seedBooking(fixture.db, {
    id: bookingId,
    booking_date: "2099-04-01",
    price: 50000,
    party_size: 1,
  });
  const actor = fixture.connect();
  await actorBegin(actor, IDS.customerA);
  const order = (await actor`SELECT payment_sandbox_begin(${bookingId}) AS result`)[0]
    .result as SandboxOrder;
  await actor`COMMIT`;
  const store = storeFor(fixture.sql);
  const provider = new LocalSimulatorProvider(store);
  await issueSandboxOrder(store, provider, order.order_id);
  const event = await store.call("sim_inject", order.order_id, { scenario: "deposit" });
  const manifest: Manifest = {
    database: fixture.database,
    orderId: order.order_id,
    bookingId,
    firstPid: process.pid,
  };
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  const stoppingStore: SandboxStore = {
    async call<T>(action: string, id: string | null, payload: Record<string, unknown> = {}) {
      const result = await store.call<T>(action, id, payload);
      if (action === "claim" && result) {
        // Both receive and claim were committed by real independent SQL calls.
        // Parent terminates this process here, BEFORE provider GET/application.
        assert.equal(httpCalls, 0);
        process.send?.({ checkpoint: "durable_receipt_and_lease", pid: process.pid });
        await new Promise<void>(() => {});
      }
      return result;
    },
  };
  await receiveDepositCallback(stoppingStore, provider, event);
  throw Error("restart_checkpoint_was_not_terminated");
}

async function recover() {
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as Manifest;
  assert.notEqual(process.pid, manifest.firstPid);
  const sql = await reconnect(manifest.database);
  const started = Date.now();
  try {
    const store = storeFor(sql);
    const provider = new LocalSimulatorProvider(store);
    const [before] = await sql`SELECT b.payment_status,b.status,o.lease_until>now() AS leased,
      (SELECT count(*)::int FROM payment_sandbox_events WHERE order_id=o.order_id AND state='pending') AS pending
      FROM bookings b JOIN payment_sandbox_orders o ON o.booking_id=b.id WHERE o.order_id=${manifest.orderId}`;
    assert.deepEqual(before, {
      payment_status: "unpaid",
      status: "pending_payment",
      leased: true,
      pending: 1,
    });
    assert.equal((await recoverSandboxQueue(store, provider)).inspected, 0);
    // Wait for the real 30-second lease. Do not shorten it or rewrite DB clocks.
    while (
      (
        await sql`SELECT lease_until>now() AS leased FROM payment_sandbox_orders WHERE order_id=${manifest.orderId}`
      )[0].leased
    ) {
      assert.ok(Date.now() - started < 35_000, "real_lease_did_not_expire");
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal((await recoverSandboxQueue(store, provider)).inspected, 1);
    const [after] =
      await sql`SELECT b.payment_status,b.status,b.paid_at,o.provider_status,o.version,
      (SELECT count(*)::int FROM payment_sandbox_events WHERE order_id=o.order_id AND state='processed') AS processed,
      (SELECT count(*)::int FROM notifications WHERE booking_id=b.id AND type='payment_sandbox') AS notifications
      FROM bookings b JOIN payment_sandbox_orders o ON o.booking_id=b.id WHERE o.order_id=${manifest.orderId}`;
    assert.equal(after.payment_status, "paid");
    assert.equal(after.status, "confirmed");
    assert.equal(after.provider_status, "DONE");
    assert.ok(after.paid_at);
    assert.equal(after.processed, 1);
    assert.equal(after.notifications, 1);
    const order = await store.call<SandboxOrder>("get", manifest.orderId);
    const payment = await provider.lookup(order);
    // Reconstruct the same private callback without writing secret to evidence.
    await receiveDepositCallback(store, provider, {
      orderId: order.order_id,
      transactionKey: payment.lastTransactionKey,
      status: payment.status,
      createdAt: new Date().toISOString(),
      secret: payment.secret,
    });
    await recoverSandboxQueue(store, provider);
    const [duplicate] = await sql`SELECT o.version,
      (SELECT count(*)::int FROM payment_sandbox_events WHERE order_id=o.order_id) AS receipts,
      (SELECT count(*)::int FROM notifications WHERE booking_id=o.booking_id AND type='payment_sandbox') AS notifications
      FROM payment_sandbox_orders o WHERE o.order_id=${manifest.orderId}`;
    assert.deepEqual(duplicate, { version: after.version, receipts: 1, notifications: 1 });
    assert.equal(httpCalls, 0);
    fs.writeFileSync(
      path.join(directory, "recovery.json"),
      JSON.stringify(
        {
          layer:
            "real Node termination/restart + native PostgreSQL + local simulator; not Supabase or Toss",
          database: manifest.database,
          firstPid: manifest.firstPid,
          recoveryPid: process.pid,
          leaseWaitMs: Date.now() - started,
          observedDurableBefore: before,
          after: { ...after, paid_at: String(after.paid_at) },
          duplicate,
          externalHttpCalls: httpCalls,
          result: "PASS",
        },
        null,
        2,
      ),
    );
  } finally {
    await sql.end({ timeout: 5 });
  }
}

void (mode === "stage" ? stage() : recover()).catch((error: unknown) => {
  // These are fixture assertions; never print database connection parameters.
  process.stderr.write(
    error instanceof Error ? `${error.name}: ${error.message}\n` : "restart_worker_failed\n",
  );
  process.exit(1);
});
