// Local Playwright fixture. Run from project root with node --import tsx scripts/qa/paired-bridge.ts.
// The Node driver receives one JSON line on stdout and forwards allowed RPCs from intercepted
// requests. Never inject the token into a browser or configure this server as a public endpoint.
import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import { createBookingDb, IDS, migrationSql } from "../../src/test/db/booking-db";

const { customerA: customer, tarotist: teacher, tarotistId: counselor } = IDS;
const token = randomUUID();
const db = await createBookingDb();
// Same isolated PostgreSQL subset as the full Vitest discipline fixture. No external
// connection, credentials, production data, scheduler, Supabase auth or payments.
for (const file of [
  "20261026010000_payment_sandbox.sql",
  "20261026020000_availability_customer_blocks.sql",
  "20261026030000_reviews_presence_rankings.sql",
  "20261027010000_rank_cache_safeupdate.sql",
])
  await db.exec(migrationSql(file));
const notifications = migrationSql("20261028020000_reference_replies_notifications.sql");
await db.exec(
  notifications.slice(
    notifications.indexOf("ALTER TABLE public.notifications ADD COLUMN event_key"),
    notifications.indexOf("-- Closed vocabulary"),
  ),
);
for (const file of [
  "20261027090000_reference_inquiry_chat.sql",
  "20261029050000_reference_inquiry_inbox.sql",
  "20261029060000_reference_inquiry_purposes.sql",
  "20261029070000_reference_counselor_subscriptions.sql",
  "20261130010000_counselor_booking_option.sql",
  "20261201050000_chat_trial_appointments.sql",
  "20261224010000_consultation_rooms.sql",
  "20261224020000_consult_calls.sql",
  "20261224040000_teacher_inbox.sql",
  "20261225010000_teacher_discipline.sql",
  "20261225020000_consult_misses.sql",
  "20261225030000_moderation_directory.sql",
  "20261225040000_instant_trial_availability.sql",
  "20261230010000_cash_review.sql",
  "20261230020000_time_protection.sql",
  "20261230030000_voice_samples.sql",
])
  await db.exec(migrationSql(file));
await db.exec("UPDATE public.profiles SET phone='010-0000-0000'");

type Input = Record<string, unknown>;
async function params(req: IncomingMessage): Promise<Input> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 96 * 1024) throw Error("INVALID_SIZE");
    chunks.push(chunk);
  }
  const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (!data || typeof data !== "object" || Array.isArray(data)) throw Error("INVALID");
  return data;
}
// SQL text and parameter order are fixed. The HTTP client cannot name tables, select
// privileges, or execute arbitrary queries. PostgreSQL validates actor claims and RLS.
function invoke(actor: string, path: string, p: Input) {
  return db.transaction(async (tx) => {
    await tx.exec("SET LOCAL ROLE authenticated");
    await tx.query("SELECT set_config('request.jwt.claim.sub',$1,true)", [actor]);
    const json = async (sql: string, args: unknown[]) =>
      (await tx.query<{ result: unknown }>(sql, args)).rows[0].result;
    switch (path) {
      case "/rpc/instant_consult":
        return json("SELECT public.instant_consult($1,$2,$3,$4,$5,$6) AS result", [
          p._actor,
          p._action,
          p._counselor ?? null,
          p._request ?? null,
          p._lease ?? null,
          p._price ?? null,
        ]);
      case "/rpc/consult_room":
        return json("SELECT public.consult_room($1,$2,$3,$4,$5,$6,$7) AS result", [
          p._actor,
          p._booking,
          p._action,
          p._body ?? null,
          p._nonce ?? null,
          p._after ?? 0,
          p._seen ?? 0,
        ]);
      case "/rpc/report_booking_deposit":
        return (
          await tx.query("SELECT * FROM public.report_booking_deposit($1,$2,$3)", [
            p._booking_id,
            p._depositor_name,
            p._memo ?? null,
          ])
        ).rows;
      case "/rpc/review_cash_booking":
        return json(
          "SELECT public.review_cash_booking($1,$2,'verify',30000,'TEST-001',true) AS result",
          [actor, p._booking],
        );
      case "/rpc/consult_time_protection":
        return json("SELECT public.consult_time_protection($1,$2,$3,$4,$5) AS result", [
          p._actor,
          p._action,
          p._booking,
          p._issue ?? null,
          p._remedy ?? null,
        ]);
      case "/rpc/voice_match":
        return json("SELECT public.voice_match($1,$2,$3,$4) AS result", [
          p._actor,
          p._booking,
          p._revision ?? null,
          p._matches ?? null,
        ]);
      case "/rpc/list_voice_samples":
        return json("SELECT public.list_voice_samples($1) AS result", [p._counselors]);
      case "/rpc/consult_call":
        return json("SELECT public.consult_call($1,$2,$3,$4,$5,$6,$7) AS result", [
          p._actor,
          p._booking,
          p._action,
          p._call ?? null,
          p._kind ?? null,
          p._data ?? null,
          p._after ?? 0,
        ]);
      case "/rpc/consult_misses":
        if (p._action !== "mine") throw Error("AUTH");
        return json("SELECT public.consult_misses($1,'mine',_booking=>$2) AS result", [
          p._actor,
          p._booking,
        ]);
      case "/rpc/teacher_inbox_overview":
        return json("SELECT public.teacher_inbox_overview($1,$2) AS result", [
          p._counselor_id,
          p._booking_ids ?? [],
        ]);
      default:
        throw Error("UNSUPPORTED_RPC");
    }
  });
}

const server = createServer(async (req, res) => {
  const send = (status: number, data: unknown) => {
    res.writeHead(status, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    });
    res.end(JSON.stringify(data));
  };
  const name = req.headers["x-actor"];
  if (
    req.method !== "POST" ||
    req.headers["x-qa-token"] !== token ||
    !(name === "teacher" || name === "customer" || name === "admin")
  )
    return send(403, { code: "42501", message: "AUTH" });
  try {
    const body = await params(req);
    send(
      200,
      await invoke(
        name === "teacher" ? teacher : name === "admin" ? IDS.admin : customer,
        req.url ?? "",
        body,
      ),
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "INVALID";
    const code = error instanceof Error && "code" in error ? String(error.code) : "P0001";
    send(code === "42501" || message === "AUTH" ? 403 : 400, { code, message });
  }
});
server.listen(0, "127.0.0.1", () => {
  const address = server.address();
  if (!address || typeof address === "string") throw Error("Local test server failed");
  console.log(
    JSON.stringify({
      url: `http://127.0.0.1:${address.port}`,
      token,
      customer,
      teacher,
      counselor,
    }),
  );
});
const stop = () => server.close(() => void db.close());
process.once("SIGTERM", stop);
process.once("SIGINT", stop);
