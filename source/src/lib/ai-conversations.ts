import { z } from "zod";
export const AI_PERSONAS = {
  mind: { title: "마음 정리", introduction: "느낌과 생각을 차분히 정리해요." },
  daily: { title: "생활 정리", introduction: "오늘 할 일과 작은 선택을 함께 정리해요." },
} as const;
export type AiPersona = keyof typeof AI_PERSONAS;
const uuid = z.string().uuid();
export const aiRoomCreateSchema = z
  .object({
    persona: z.enum(["mind", "daily"]),
    title: z.string().trim().min(1).max(100),
    requestId: uuid,
  })
  .strict();
export const aiPageSchema = z
  .object({ page: z.number().int().min(1).max(10000).default(1) })
  .strict();
export const aiRoomGetSchema = aiPageSchema.extend({ id: uuid });
export const aiTurnSchema = z
  .object({
    roomId: uuid,
    body: z.string().trim().min(1).max(2000),
    revision: z.number().int().min(1),
    requestId: uuid,
  })
  .strict();
export const aiRequestSchema = z.object({ roomId: uuid, requestId: uuid }).strict();
export const aiRoomDeleteSchema = z.object({ id: uuid, requestId: uuid }).strict();
export type AiRoom = {
  id: string;
  persona: AiPersona;
  title: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
};
export type AiMessage = {
  seq: number;
  role: "user" | "assistant";
  body: string;
  createdAt: string;
  requestId: string;
  status: "running" | "unknown" | "completed" | "failed" | "cancelled";
};
export type AiRoomDetail = {
  room: AiRoom;
  messages: AiMessage[];
  total: number;
  page: number;
  size: number;
  pendingRequest: string | null;
};
export function aiNotice(code: string) {
  if (code.includes("UNAVAILABLE")) return "지금은 AI 답변을 받을 수 없어요.";
  if (code.includes("RATE_LIMIT")) return "오늘 이용할 수 있는 대화 횟수를 확인해 주세요.";
  if (code.includes("RUNNING") || code.includes("UNKNOWN"))
    return "응답 결과를 확인 중이에요. 같은 내용을 다시 보내지 않아요.";
  if (code.includes("CONFLICT")) return "대화가 변경됐어요. 새로 불러온 뒤 확인해 주세요.";
  if (code.includes("NOT_FOUND") || code.includes("DELETED")) return "대화가 없거나 볼 수 없어요.";
  return "답변을 받지 못했어요. 이 요청은 자동으로 다시 보내지 않아요.";
}
