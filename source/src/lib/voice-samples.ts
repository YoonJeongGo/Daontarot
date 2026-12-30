import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import { bookingClient } from "./booking-contracts";

export const prompts = [
  { id: "love", label: "연애", question: "헤어진 지 한 달 됐는데, 제가 먼저 연락해도 될까요?" },
  {
    id: "career",
    label: "진로",
    question: "첫 직장에서 계속 일할지, 새로운 일을 시작할지 고민돼요.",
  },
  {
    id: "friend",
    label: "관계",
    question: "친한 친구와 멀어진 것 같아요. 어떻게 말을 꺼내면 좋을까요?",
  },
] as const;
export type Topic = (typeof prompts)[number]["id"];
export const reply = z
  .string()
  .trim()
  .refine((text) => Array.from(text).length >= 10 && Array.from(text).length <= 160)
  .refine((text) => !/[<>@\p{Cc}]|https?:\/\/|www\.|(?:[0-9][- .]*){8}/iu.test(text));
const answers = z
  .object({ love: reply.optional(), career: reply.optional(), friend: reply.optional() })
  .strict();
export type Answers = z.infer<typeof answers>;
const id = z.string().uuid();
const rev = z.number().int().nonnegative();
const publicReply = z
  .object({
    counselorId: id,
    answers,
    summary: z
      .object({ total: rev.min(5), matched: rev })
      .strict()
      .refine((x) => x.matched <= x.total)
      .nullable(),
  })
  .strict();
const managed = z
  .object({ actorId: id, counselorId: id, revision: rev, canWrite: z.boolean(), answers })
  .strict();
export type ManagedReplies = z.infer<typeof managed>;
const vote = z
  .object({
    actorId: id,
    bookingId: id,
    state: z.enum(["unavailable", "ready", "done"]),
    revision: rev.optional(),
  })
  .strict();

export class VoiceError extends Error {}
function invalid() {
  return new VoiceError("응답을 확인하지 못했어요. 다시 불러와 주세요.");
}
async function rpc(name: string, args: Record<string, unknown>) {
  const { data, error } = await bookingClient(supabase).rpc(name, args);
  if (error) {
    if (error.message === "AUTH")
      throw new VoiceError("로그인한 계정과 수정 권한을 확인해 주세요.");
    if (error.message === "CHANGED")
      throw new VoiceError("다른 기기에서 내용이 바뀌었어요. 최신 내용을 확인해 주세요.");
    throw invalid();
  }
  return data;
}
export async function publicReplies(ids: string[]) {
  const rows = z
    .array(publicReply)
    .max(3)
    .parse(await rpc("list_voice_samples", { _counselors: ids }));
  if (
    rows.some((row) => !ids.includes(row.counselorId)) ||
    new Set(rows.map((row) => row.counselorId)).size !== rows.length
  )
    throw invalid();
  return rows;
}
export async function manageReplies(
  actorId: string,
  counselorId: string,
  save?: { revision: number; answers: Answers },
) {
  const row = managed.parse(
    await rpc("manage_voice_samples", {
      _actor: actorId,
      _counselor: counselorId,
      ...(save ? { _revision: save.revision, _answers: answers.parse(save.answers) } : {}),
    }),
  );
  if (row.actorId !== actorId || row.counselorId !== counselorId) throw invalid();
  return row;
}
export async function voiceMatch(
  actorId: string,
  bookingId: string,
  choice?: { revision: number; matches: boolean },
) {
  const row = vote.parse(
    await rpc("voice_match", {
      _actor: actorId,
      _booking: bookingId,
      ...(choice ? { _revision: choice.revision, _matches: choice.matches } : {}),
    }),
  );
  if (
    row.actorId !== actorId ||
    row.bookingId !== bookingId ||
    (row.state !== "unavailable" && !row.revision) ||
    (choice && (row.state !== "done" || choice.revision !== row.revision))
  )
    throw invalid();
  return row;
}
