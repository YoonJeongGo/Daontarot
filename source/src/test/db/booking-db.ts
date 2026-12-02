import { PGlite } from "@electric-sql/pglite";
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export const IDS = {
  customerA: "10000000-0000-4000-8000-000000000001",
  customerB: "10000000-0000-4000-8000-000000000002",
  tarotist: "10000000-0000-4000-8000-000000000003",
  unrelatedTarotist: "10000000-0000-4000-8000-000000000004",
  admin: "10000000-0000-4000-8000-000000000005",
  ops: "10000000-0000-4000-8000-000000000006",
  tarotistId: "20000000-0000-4000-8000-000000000001",
  otherTarotistId: "20000000-0000-4000-8000-000000000002",
  booking: "30000000-0000-4000-8000-000000000001",
};
export const migrationSql = (file: string) =>
  readFileSync(resolve(process.cwd(), "supabase/migrations", file), "utf8");
export function functionSql(file: string, name: string) {
  const sql = migrationSql(file);
  const replaced = sql.indexOf(`CREATE OR REPLACE FUNCTION ${name}(`);
  const start = replaced >= 0 ? replaced : sql.indexOf(`CREATE FUNCTION ${name}(`);
  if (start < 0) throw new Error(`Missing function ${name}`);
  const tail = sql.slice(start);
  const tag = tail.match(/\$(?:function)?\$/)?.[0];
  if (!tag) throw new Error(`Missing body for ${name}`);
  const first = tail.indexOf(tag);
  return tail.slice(0, tail.indexOf(tag, first + tag.length) + tag.length + 1);
}

// Deliberate, isolated subset bootstrap. auth.uid(), auth.users and storage bucket
// metadata below are test substitutes for Supabase services. Production table,
// policy and function SQL is read from the indicated historical files; no seed
// identities, scheduler, network, production dump or connection URL is used.
export async function createBookingDb(
  { hardened = true, withCreationNotifications = false } = {},
  providedDb?: PGlite,
) {
  const db = providedDb ?? new PGlite({ extensions: { btree_gist } });
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA auth; CREATE SCHEMA private; CREATE SCHEMA storage;
    CREATE TABLE auth.users(id uuid PRIMARY KEY, email text, raw_user_meta_data jsonb DEFAULT '{}');
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
      SELECT NULLIF(current_setting('request.jwt.claim.sub', true),'')::uuid $$;
    GRANT USAGE ON SCHEMA public,auth,private TO anon,authenticated,service_role;
    GRANT EXECUTE ON FUNCTION auth.uid() TO anon,authenticated,service_role;
    CREATE TABLE storage.buckets(id text PRIMARY KEY, public boolean DEFAULT true,file_size_limit bigint,allowed_mime_types text[]);
    INSERT INTO storage.buckets(id) VALUES ('avatars');`);
  await db.exec(
    migrationSql("20260419050435_29a8d236-b441-468f-8726-a2abc79ac19a.sql").split("-- 7.")[0],
  );
  await db.exec(migrationSql("20260428104413_e837f1c2-e3b1-4279-a27c-1c451cfdd108.sql"));
  await db.exec(
    migrationSql("20260428104455_0c94f5dd-97e3-4dd1-930c-afa614da078a.sql").split("-- 5)")[0],
  );
  await db.exec("ALTER TYPE public.app_role ADD VALUE 'ops_viewer'");
  await db.exec(
    functionSql("20260505220739_2682a784-8d87-4e59-a1a6-f0b33f220e60.sql", "private.has_role"),
  );
  await db.exec(migrationSql("20260505005137_6d183900-84e8-4082-a2ce-0b121e9a0c63.sql"));
  await db.exec(`ALTER TABLE public.tarotists ADD COLUMN user_id uuid;
    ALTER TABLE public.profiles ADD COLUMN phone text, ADD COLUMN kakao_id text, ADD COLUMN nickname text;
    ALTER TABLE public.bookings ADD COLUMN pending_reschedule_date date, ADD COLUMN pending_reschedule_time time,
      ADD COLUMN reschedule_requested_at timestamptz, ADD COLUMN reschedule_status text,
      ADD COLUMN party_size integer NOT NULL DEFAULT 1 CHECK(party_size BETWEEN 1 AND 6),
      ADD COLUMN refund_amount integer, ADD COLUMN refund_policy_applied text, ADD COLUMN cancelled_at timestamptz,
      ADD COLUMN contact_phone text, ADD COLUMN auto_cancelled_at timestamptz, ADD COLUMN cancel_reason text,
      ADD COLUMN due_soon_notified_at timestamptz, ADD COLUMN overdue_notified_at timestamptz,
      ADD COLUMN payment_due_at timestamptz DEFAULT now() + interval '24 hours',
      ADD COLUMN payment_provider text, ADD COLUMN payment_order_id text, ADD COLUMN payment_key text,
      ADD COLUMN payment_method_detail text, ADD COLUMN payment_receipt_url text;
    CREATE TABLE public.ops_dashboard_events(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),event_type text,occurred_at timestamptz);
    CREATE TABLE public.role_permissions(role public.app_role,permission text,PRIMARY KEY(role,permission));
    INSERT INTO public.role_permissions VALUES ('admin','ops.view'),('ops_viewer','ops.view');
    ALTER TABLE public.role_permissions ENABLE ROW LEVEL SECURITY;`);
  await db.exec(
    migrationSql("20260905112448_f170538c-b054-4722-a715-62d99f7cd350.sql").split(
      "CREATE OR REPLACE FUNCTION public.set_booking_payment_status",
    )[0],
  );
  await db.exec(migrationSql("20260802133540_b8754be4-4441-4042-82bd-50dab4b1242b.sql"));
  await db.exec(
    functionSql(
      "20260905091039_a3ae2d95-eeb0-4311-9db5-d0bcb1785987.sql",
      "public.enforce_booking_price",
    ),
  );
  await db.exec(migrationSql("20260803095439_490ad398-02f9-4c34-9c22-b0be7ef58ed9.sql"));
  await db.exec(migrationSql("20260510011100_a22932fa-c348-4280-bacd-ce48774c02be.sql"));
  await db.exec(migrationSql("20260918145519_faf6b0a5-c6b0-4941-851c-ed9379d94c73.sql"));
  await db.exec(
    functionSql(
      "20260927004115_54425556-86ca-4a88-9be6-291eefb4f868.sql",
      "public.notify_booking_status_change",
    ),
  );
  await db.exec(migrationSql("20260917102357_5a7980a9-89f8-49b2-8fc2-dddfb798e23b.sql"));
  await db.exec(
    functionSql(
      "20260505220739_2682a784-8d87-4e59-a1a6-f0b33f220e60.sql",
      "private.get_booked_slots",
    ),
  );
  await db.exec(migrationSql("20260608115837_35edf89b-10bf-459b-a938-f26fb6bef0e0.sql"));
  await db.exec(migrationSql("20260908100348_8e5cef49-068b-4cdf-8f2e-76913f5dc023.sql"));
  if (withCreationNotifications) {
    await db.exec(migrationSql("20260907094356_723f3c94-8d8f-4c1d-89ba-8f51cb8bd613.sql"));
    await db.exec(migrationSql("20260909094244_c7013a13-209d-4988-90b8-1d73cacd4598.sql"));
    await db.exec(migrationSql("20260914080836_8ab36342-8a4f-4e29-8d15-43aac38f23b6.sql"));
  }
  await db.exec(
    functionSql(
      "20260905112448_f170538c-b054-4722-a715-62d99f7cd350.sql",
      "public.get_booking_ops_stats",
    ),
  );
  await db.exec(
    functionSql(
      "20260905112448_f170538c-b054-4722-a715-62d99f7cd350.sql",
      "public.list_booking_ops_rows",
    ),
  );
  await db.exec(
    readFileSync(resolve(process.cwd(), "drizzle/migrations/0000_migration.sql"), "utf8"),
  );
  await db.exec(
    readFileSync(
      resolve(process.cwd(), "drizzle/migrations/0002_minimize_guarded_rpc_execution.sql"),
      "utf8",
    ),
  );
  await db.exec("SELECT set_config('app.test_fixture','daon-synthetic-v1',false)");

  await db.exec(`GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO authenticated;
    GRANT SELECT ON public.tarotists,public.tarotist_availability TO anon;
    GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
    INSERT INTO auth.users(id,email) VALUES ${Object.values(IDS)
      .slice(0, 6)
      .map((id, i) => `('${id}','synthetic-${i}@example.invalid')`)
      .join(",")};
    INSERT INTO public.user_roles(user_id,role) VALUES ('${IDS.admin}','admin'),('${IDS.ops}','ops_viewer');
    INSERT INTO public.tarotists(id,user_id,slug,name,title,specialty,price_30min) VALUES
      ('${IDS.tarotistId}','${IDS.tarotist}','fixture-a','합성 상담사 A','테스트','테스트',30000),
      ('${IDS.otherTarotistId}','${IDS.unrelatedTarotist}','fixture-b','합성 상담사 B','테스트','테스트',30000);
    INSERT INTO public.tarotist_availability(tarotist_id,day_of_week,start_time,end_time)
      SELECT t.id,d,'09:00','18:00' FROM public.tarotists t CROSS JOIN generate_series(0,6) d;`);
  if (hardened) await db.exec(migrationSql("20261025010000_booking_integrity.sql"));
  return db;
}
export async function asUser(db: PGlite, userId: string | null, sql: string) {
  await db.exec(
    `BEGIN; SET LOCAL ROLE ${userId ? "authenticated" : "anon"}; SELECT set_config('request.jwt.claim.sub','${userId ?? ""}',true)`,
  );
  try {
    const result = await db.query(sql);
    await db.exec("COMMIT");
    return result;
  } catch (error) {
    await db.exec("ROLLBACK");
    throw error;
  }
}
export async function seedBooking(db: PGlite, overrides: Record<string, unknown> = {}) {
  const values = {
    id: IDS.booking,
    user_id: IDS.customerA,
    tarotist_id: IDS.tarotistId,
    booking_date: "2099-01-05",
    booking_time: "10:00",
    price: 60000,
    party_size: 2,
    duration_min: 30,
    status: "pending_payment",
    contact_phone: "010-0000-0000",
    ...overrides,
  };
  const entries = Object.entries(values);
  await db.query(
    `INSERT INTO public.bookings (${entries.map(([key]) => key).join(",")}) VALUES (${entries.map((_, i) => `$${i + 1}`).join(",")})`,
    entries.map(([, value]) => value),
  );
  return values.id;
}
