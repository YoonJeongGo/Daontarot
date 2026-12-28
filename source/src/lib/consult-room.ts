import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";

const timestamp = z.string().refine((value) => Number.isFinite(Date.parse(value)));
const seq = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const message = z
  .object({
    seq: seq.positive(),
    mine: z.boolean(),
    body: z.string(),
    // PostgreSQL accepts every UUID bit pattern, including older UUID variants.
    nonce: z.guid(),
    sentAt: timestamp,
  })
  .transform((m) => ({ ...m, createdAt: m.sentAt }));
const page = z.object({
  bookingId: z.string().uuid(),
  role: z.enum(["customer", "teacher"]),
  mode: z.enum(["instant", "scheduled"]),
  counselorName: z.string(),
  stage: z.enum(["upcoming", "waiting", "active", "ended", "cancelled", "unpaid"]),
  serverTime: timestamp,
  opensAt: timestamp,
  endsAt: timestamp,
  joined: z.boolean(),
  peerJoined: z.boolean(),
  peerSeen: seq,
  messages: z.array(message).max(80),
  hasMore: z.boolean(),
});

export const validRoomId = (value: string) => z.string().uuid().safeParse(value).success;
export const ROOM_BODY_LIMIT = 2000;
export type RoomSnapshot = z.infer<typeof page> & { received: number };
export type RoomCommand =
  | { action: "join" | "finish" }
  | { action: "send"; body: string; nonce: string };
export type RoomAction = RoomCommand | { action: "read" | "seen" };
export type RoomParams = {
  _actor: string;
  _booking: string;
  _action: RoomAction["action"];
  _after: number;
  _seen: number;
  _nonce: string | null;
  _body: string | null;
};
export class RoomAccessError extends Error {}

// Scope the declaration to this RPC until the generated Supabase types are refreshed.
type RoomApi = {
  rpc(
    name: "consult_room",
    params: RoomParams,
  ): {
    abortSignal(signal: AbortSignal): PromiseLike<{
      data: unknown;
      status: number;
      error: { code?: string } | null;
    }>;
  };
};

export async function roomRequest(params: RoomParams, signal: AbortSignal) {
  const result = await (supabase as unknown as RoomApi)
    .rpc("consult_room", params)
    .abortSignal(signal);
  if (
    result.status === 401 ||
    result.status === 403 ||
    ["42501", "PGRST301", "PGRST302", "PGRST303"].includes(result.error?.code ?? "")
  ) {
    throw new RoomAccessError();
  }
  if (result.error) throw new Error("room_unavailable");
  return result.data;
}

// Each RPC returns an authoritative header plus the next ordered page, never a full
// replacement transcript. Reject a mismatched room/role before rendering any content.
export function appendRoomPage(
  bookingId: string,
  previous: RoomSnapshot | null,
  data: unknown,
): RoomSnapshot {
  const parsed = page.safeParse(data);
  if (
    !parsed.success ||
    parsed.data.bookingId !== bookingId ||
    (previous && parsed.data.role !== previous.role)
  )
    throw new RoomAccessError();
  const next = parsed.data;
  let cursor = previous?.messages.at(-1)?.seq ?? 0;
  for (const item of next.messages) {
    if (item.seq <= cursor) throw new Error("room_invalid_cursor");
    cursor = item.seq;
  }
  if (next.hasMore && !next.messages.length) throw new Error("room_empty_page");
  return {
    ...next,
    received: performance.now(),
    messages: previous
      ? next.messages.length
        ? previous.messages.concat(next.messages)
        : previous.messages
      : next.messages,
  };
}

export function remainingSeconds(room: RoomSnapshot, elapsedAt = performance.now()) {
  const target = room.stage === "upcoming" ? room.opensAt : room.endsAt;
  return Math.max(
    0,
    Math.ceil(
      (Date.parse(target) - Date.parse(room.serverTime) - Math.max(0, elapsedAt - room.received)) /
        1000,
    ),
  );
}

type Callbacks = {
  update: (value: RoomSnapshot) => void;
  denied: () => void;
  failed: (action: RoomAction["action"]) => void;
  settled: (command: RoomCommand, ok: boolean) => void;
};

// A single writer advances the cursor. Polling, Realtime and acknowledgments may
// all arrive during a send. Queue one explicit command and coalesce other reads.
export function createRoomSync(
  actor: string,
  booking: string,
  callbacks: Callbacks,
  request: typeof roomRequest = roomRequest,
) {
  let current: RoomSnapshot | null = null;
  let running = false;
  let stopped = false;
  let dirty = false;
  let pending: RoomCommand | null = null;
  let seen = 0;
  let target = 0;
  let active: AbortController | null = null;
  let writing = false;

  const pump = async () => {
    if (running || stopped) return;
    running = true;
    try {
      while (!stopped && (pending || dirty || target > seen)) {
        const command: RoomCommand | null = pending;
        pending = null;
        const op: RoomAction = command ?? { action: target > seen ? "seen" : "read" };
        dirty = false;
        const params: RoomParams = {
          _actor: actor,
          _booking: booking,
          _action: op.action,
          _after: current?.messages.at(-1)?.seq ?? 0,
          _seen: op.action === "seen" ? target : 0,
          _body: op.action === "send" ? op.body : null,
          _nonce: op.action === "send" ? op.nonce : null,
        };
        active = new AbortController();
        const controller = active;
        const timeout = window.setTimeout(() => controller.abort(), 12000);
        let ok = false;
        try {
          const data = await request(params, controller.signal);
          if (stopped) return;
          current = appendRoomPage(booking, current, data);
          if (op.action === "seen") seen = params._seen;
          callbacks.update(current);
          if (current.hasMore) dirty = true;
          ok = true;
        } catch (error) {
          if (stopped) return;
          if (error instanceof RoomAccessError) {
            stopped = true;
            current = null;
            pending = null;
            callbacks.denied();
            return;
          }
          callbacks.failed(op.action);
          // A lost write response is ambiguous. Re-read once without replaying it.
          if (command) dirty = true;
          else if (!pending) break;
        } finally {
          window.clearTimeout(timeout);
          active = null;
          if (command && !stopped) {
            writing = false;
            callbacks.settled(command, ok);
          }
        }
      }
    } finally {
      running = false;
    }
  };
  return {
    refresh() {
      dirty = true;
      void pump();
    },
    submit(command: RoomCommand) {
      if (stopped || writing || !current) return false;
      if (
        command.action === "join"
          ? current.stage !== "waiting" || current.joined
          : current.stage !== "active" ||
            (command.action === "finish" && current.role !== "teacher")
      )
        return false;
      if (
        command.action === "send" &&
        (!command.body.trim() ||
          command.body.length > ROOM_BODY_LIMIT ||
          !validRoomId(command.nonce))
      )
        return false;
      writing = true;
      pending = command;
      void pump();
      return true;
    },
    acknowledge(through: number) {
      if (
        !Number.isSafeInteger(through) ||
        through <= target ||
        through > (current?.messages.at(-1)?.seq ?? 0) ||
        document.visibilityState !== "visible"
      )
        return;
      target = through;
      void pump();
    },
    close() {
      stopped = true;
      pending = null;
      current = null;
      active?.abort();
    },
  };
}
