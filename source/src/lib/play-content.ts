import { z } from "zod";
import type { PlayState } from "./play-engine";
import choiceVersionOneSource from "./choice-content-v1.json?raw";

export const CHOICE_CONTENT_KEYS = [
  "relationship",
  "forest-story",
  "night-story",
  "small-luck",
] as const;
export const CHOICE_CONTENT_VERSION = 1 as const;
export const choiceContentKeySchema = z.enum(CHOICE_CONTENT_KEYS);
const choiceText = z.string().min(1).max(1000);
const choiceStepSchema = z
  .object({
    question: choiceText,
    options: z.tuple([choiceText, choiceText, choiceText]),
    reflections: z.tuple([choiceText, choiceText, choiceText]),
  })
  .strict();
export const choiceDefinitionSchema = z
  .object({
    description: choiceText,
    steps: z.tuple([choiceStepSchema, choiceStepSchema, choiceStepSchema]),
  })
  .strict();
export type ChoiceContent = z.infer<typeof choiceDefinitionSchema>;
const choiceVersionOne = z
  .object({
    version: z.literal(1),
    contents: z
      .object({
        relationship: choiceDefinitionSchema,
        "forest-story": choiceDefinitionSchema,
        "night-story": choiceDefinitionSchema,
        "small-luck": choiceDefinitionSchema,
      })
      .strict(),
  })
  .strict()
  .parse(JSON.parse(choiceVersionOneSource));
// Version one is immutable. A later authored revision gets a new snapshot;
// old sessions continue reading their saved version, never the current wording.
export const choiceContentVersions: Readonly<
  Record<number, Readonly<Record<string, ChoiceContent>>>
> = {
  1: choiceVersionOne.contents,
};
export type SavedChoice = {
  key: string;
  version: number;
  content: ChoiceContent;
  completed: boolean;
  result: string[];
};
export type PlayVideoOrigin = {
  videoId: string;
  publicationRevision: number;
  executionId: string;
  contentVersion: number;
  available: boolean;
  title: string | null;
};
export type PlayCatalogItem = {
  key: string;
  title: string;
  introduction: string;
  category: string;
  engine: "2048" | "tower" | "choice" | "questions" | "predictions" | "wishes" | "unavailable";
  sortOrder: number;
  availability?: string;
  enabled?: boolean;
  visible?: boolean;
  revision?: number;
};
export type PlaySession = {
  id: string;
  contentKey: string;
  state: PlayState;
  revision: number;
  createdAt: string;
  updatedAt: string;
  choice?: SavedChoice | null;
  videoOrigin?: PlayVideoOrigin | null;
};
const uuid = z.string().uuid();
export const playCallerSchema = z.object({ expectedActorId: uuid.optional() }).strict();
const tile = z
  .number()
  .int()
  .min(0)
  .max(1048576)
  .refine((n) => n === 0 || (n >= 2 && (n & (n - 1)) === 0));
export const playStateSchema = z.union([
  z
    .object({
      board: z.array(tile).length(16),
      score: z.number().int().min(0).max(2147483647),
      status: z.enum(["playing", "won", "over"]),
    })
    .strict(),
  z
    .object({
      blocks: z
        .array(
          z
            .object({ left: z.number().min(0).max(100), width: z.number().min(0.1).max(100) })
            .strict()
            .refine((b) => b.left + b.width <= 100.01),
        )
        .min(1)
        .max(101),
      status: z.enum(["playing", "over"]),
    })
    .strict(),
  z.object({ answers: z.array(z.number().int().min(0).max(2)).max(3) }).strict(),
]);
export const playSaveSchema = z
  .object({
    id: uuid.nullable(),
    key: z.string().regex(/^[a-z0-9-]{2,40}$/),
    state: playStateSchema,
    revision: z.number().int().min(0),
    requestId: uuid,
    expectedActorId: uuid.optional(),
  })
  .strict();
export const playGetSchema = playCallerSchema.extend({ id: uuid });
export const playDeleteSchema = z
  .object({
    id: uuid,
    revision: z.number().int().min(1),
    requestId: uuid,
    expectedActorId: uuid.optional(),
  })
  .strict();
export const playCatalogSaveSchema = z
  .object({
    key: z.string().min(2).max(40),
    title: z.string().trim().min(1).max(40),
    introduction: z.string().trim().min(1).max(180),
    enabled: z.boolean(),
    visible: z.boolean(),
    sortOrder: z.number().int().min(0).max(100),
    revision: z.number().int().min(1),
    reason: z.string().trim().min(5).max(500),
    requestId: uuid,
  })
  .strict();
// Authored, deterministic choices. These do not infer another person's thoughts,
// predict a future event, or invoke an AI provider. Content uses one shared engine.
export const choiceContent: Record<string, ChoiceContent> = choiceVersionOne.contents;

export function sameChoiceContent(left: ChoiceContent, right: ChoiceContent): boolean {
  return (
    left.description === right.description &&
    left.steps.length === right.steps.length &&
    left.steps.every(
      (step, index) =>
        step.question === right.steps[index].question &&
        step.options.every((option, choice) => option === right.steps[index].options[choice]) &&
        step.reflections.every(
          (result, choice) => result === right.steps[index].reflections[choice],
        ),
    )
  );
}
export function choiceResult(key: string, answers: number[], version = CHOICE_CONTENT_VERSION) {
  const content = choiceContentVersions[version]?.[key];
  return content
    ? answers.map((answer, i) => content.steps[i]?.reflections[answer]).filter(Boolean)
    : [];
}
export const choiceStateSchema = z
  .object({ answers: z.array(z.number().int().min(0).max(2)).max(3) })
  .strict();
export const videoChoiceSaveSchema = z
  .object({
    id: uuid.nullable(),
    key: choiceContentKeySchema,
    state: choiceStateSchema,
    revision: z.number().int().min(0).max(2147483647),
    requestId: uuid,
    videoId: uuid,
    videoPublicationRevision: z.number().int().min(1).max(2147483647),
    contentVersion: z.literal(CHOICE_CONTENT_VERSION),
    executionId: uuid,
  })
  .strict()
  .superRefine((value, ctx) => {
    if ((value.id === null && value.revision !== 0) || (value.id !== null && value.revision === 0))
      ctx.addIssue({ code: "custom", path: ["revision"], message: "기록 버전을 확인해 주세요." });
  });
export const savedChoiceSchema = z
  .object({
    key: choiceContentKeySchema,
    version: z.number().int().min(1),
    content: choiceDefinitionSchema,
    completed: z.boolean(),
    result: z.array(choiceText).max(3),
  })
  .strict();
export const playVideoOriginSchema = z
  .object({
    videoId: uuid,
    publicationRevision: z.number().int().min(1),
    executionId: uuid,
    contentVersion: z.number().int().min(1),
    available: z.boolean(),
    title: z.string().min(1).max(80).nullable(),
  })
  .strict();
export const playSessionSchema = z
  .object({
    id: uuid,
    contentKey: z.string().regex(/^[a-z0-9-]{2,40}$/),
    state: playStateSchema,
    revision: z.number().int().min(1),
    createdAt: z.string(),
    updatedAt: z.string(),
    choice: savedChoiceSchema.nullable().optional(),
    videoOrigin: playVideoOriginSchema.nullable().optional(),
  })
  .strict()
  .superRefine((session, ctx) => {
    const choice = session.choice,
      origin = session.videoOrigin;
    if (origin && (!choice || origin.contentVersion !== choice.version))
      ctx.addIssue({ code: "custom", message: "선택 기록의 버전을 확인해 주세요." });
    if (!choice) return;
    const answers = "answers" in session.state ? session.state.answers : null;
    if (
      !answers ||
      session.contentKey !== choice.key ||
      choice.completed !== (answers.length === choice.content.steps.length) ||
      JSON.stringify(choice.result) !==
        JSON.stringify(
          answers.map((answer, index) => choice.content.steps[index].reflections[answer]),
        )
    )
      ctx.addIssue({ code: "custom", message: "선택 기록의 결과를 확인해 주세요." });
    const known = choiceContentVersions[choice.version]?.[choice.key];
    if (known && !sameChoiceContent(known, choice.content))
      ctx.addIssue({ code: "custom", message: "선택 기록의 내용을 확인해 주세요." });
  });
export function playNotice(message: string) {
  if (/SUPPORT_AUTH_REQUIRED|JWT|session|token/i.test(message))
    return "다시 로그인한 뒤 이용해 주세요.";
  if (/FORBIDDEN|permission denied/i.test(message)) return "이 작업을 할 권한이 없습니다.";
  if (/CONFLICT|VERSION|EXECUTION_USED|LINK_CHANGED/.test(message))
    return "다른 곳에서 기록이 바뀌었습니다. 내 기록을 다시 열어 주세요.";
  if (/NOT_FOUND|DELETED/.test(message)) return "기록을 찾을 수 없습니다. 내 기록을 확인해 주세요.";
  if (/UNAVAILABLE/.test(message))
    return "지금은 이 콘텐츠를 이용할 수 없습니다. 기존 기록은 내 기록에서 삭제할 수 있어요.";
  if (/RECORD_LIMIT/.test(message))
    return "기록은 100개까지 저장할 수 있어요. 필요 없는 기록을 삭제해 주세요.";
  if (/INVALID/.test(message)) return "입력 내용을 확인해 주세요.";
  return "처리하지 못했습니다. 현재 내용은 유지됩니다. 다시 시도해 주세요.";
}
