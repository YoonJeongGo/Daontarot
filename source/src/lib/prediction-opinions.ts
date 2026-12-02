import { z } from "zod";

export const opinionChoices = {
  matched: "맞았다고 봐요",
  partly: "일부 맞았다고 봐요",
  different: "다르게 봐요",
  unclear: "판단하기 어려워요",
} as const;
export type OpinionChoice = keyof typeof opinionChoices;
export const opinionVersion = "trial-20261030-v1" as const;
export type PredictionOpinions = {
  postId: string;
  optionsVersion: typeof opinionVersion;
  opensAt: string;
  closesAt: string;
  serverNow: string;
  phase: "pending" | "open" | "closed";
  canWrite: boolean;
  canCancel: boolean;
  total: number;
  counts: Record<OpinionChoice, number>;
  authorChoice: OpinionChoice | null;
  own: null | {
    id: string;
    choice: OpinionChoice;
    revision: number;
    cancelled: boolean;
    hidden: boolean;
    authorSelf: boolean;
    updatedAt: string;
  };
};
export type OpinionAdminRow = {
  id: string;
  postId: string;
  postTitle: string;
  choice: OpinionChoice;
  authorSelf: boolean;
  hidden: boolean;
  cancelled: boolean;
  revision: number;
  updatedAt: string;
  postVisible: boolean;
  lastReason: string | null;
};
export type OpinionAuditRow = {
  action: "create" | "edit" | "cancel" | "restore" | "moderate_hide" | "moderate_restore";
  previousChoice: OpinionChoice | null;
  nextChoice: OpinionChoice | null;
  reason: string | null;
  createdAt: string;
};
export const opinionGetSchema = z.object({ postId: z.string().uuid() }).strict();
export const opinionSaveSchema = opinionGetSchema
  .extend({
    choice: z.enum(["matched", "partly", "different", "unclear"]).nullable(),
    cancel: z.boolean(),
    optionsVersion: z.literal(opinionVersion),
    revision: z.number().int().min(0),
    requestId: z.string().uuid(),
  })
  .strict()
  .refine((value) => (value.cancel ? value.choice === null : value.choice !== null));
export const opinionModerateSchema = z
  .object({
    id: z.string().uuid(),
    hidden: z.boolean(),
    reason: z.string().trim().min(5).max(500),
    revision: z.number().int().min(1),
    requestId: z.string().uuid(),
  })
  .strict();
export function opinionNotice(message: string) {
  if (message.includes("NOT_OPEN")) return "대상 날짜가 끝난 뒤 의견을 남길 수 있어요.";
  if (message.includes("CLOSED")) return "의견 기간이 끝났어요.";
  if (message.includes("HIDDEN")) return "숨겨진 의견은 변경할 수 없어요.";
  if (message.includes("CONFLICT")) return "다른 변경이 있어요. 최신 의견을 확인해 주세요.";
  if (message.includes("NOT_FOUND") || message.includes("FORBIDDEN"))
    return "이 의견을 보거나 변경할 수 없어요.";
  if (message.includes("AUTH_REQUIRED")) return "로그인 후 이용해 주세요.";
  return "의견을 처리하지 못했어요. 다시 확인해 주세요.";
}
export function opinionDate(value: string) {
  return new Intl.DateTimeFormat("ko-KR", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(value));
}
