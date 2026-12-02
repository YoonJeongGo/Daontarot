import { AUTHENTICATION_REQUIRED_MESSAGE } from "./request-feedback";

export const intentCommentNotices = {
  authentication: AUTHENTICATION_REQUIRED_MESSAGE,
  forbidden: "이 댓글을 변경할 권한이 없어요.",
  unavailable: "이 내용을 확인하거나 댓글을 변경할 수 없어요.",
  conflict: "다른 변경이 있어요. 최신 내용을 확인해 주세요.",
  "request-conflict": "이전 요청과 내용이 달라요. 최신 상태를 확인해 주세요.",
  invalid: "입력 내용을 확인해 주세요.",
  "rate-limit": "작성 가능한 횟수를 모두 사용했어요.",
  unknown: "처리 결과를 확인하지 못했어요. 같은 요청으로 다시 확인해 주세요.",
} as const;
export type IntentCommentFailure = keyof typeof intentCommentNotices;

const raisedMessages: Readonly<Record<string, Exclude<IntentCommentFailure, "unknown">>> = {
  SUPPORT_AUTH_REQUIRED: "authentication",
  SUPPORT_INVALID: "invalid",
  SUPPORT_REQUEST_CONFLICT: "request-conflict",
  INTENT_INVALID: "invalid",
  INTENT_NOT_FOUND: "unavailable",
  INTENT_FORBIDDEN: "forbidden",
  INTENT_CONFLICT: "conflict",
  INTENT_RATE_LIMIT: "rate-limit",
};

export function intentCommentRpcNotice(error: unknown): string {
  if (error && typeof error === "object" && "code" in error && "message" in error) {
    const { code, message } = error;
    if (code === "P0001" && typeof message === "string" && Object.hasOwn(raisedMessages, message))
      return intentCommentNotices[raisedMessages[message]];
  }
  return intentCommentNotices.unknown;
}

// Only fixed notices emitted by this boundary (or existing Auth middleware) are
// classifications. An arbitrary diagnostic or transport error proves no refusal.
export function classifyIntentCommentFailure(error: unknown): IntentCommentFailure {
  if (typeof Response !== "undefined" && error instanceof Response && error.status === 401)
    return "authentication";
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  for (const kind of Object.keys(intentCommentNotices) as IntentCommentFailure[])
    if (message === intentCommentNotices[kind]) return kind;
  return "unknown";
}

export function safeIntentCommentError(error: unknown): string {
  return intentCommentNotices[classifyIntentCommentFailure(error)];
}

export function parseIntentCommentInput<T>(
  schema: { parse(value: unknown): T },
  value: unknown,
): T {
  try {
    return schema.parse(value);
  } catch {
    throw new Error(intentCommentNotices.invalid);
  }
}

export async function callIntentComment<T>(
  client: unknown,
  name: "intent_comment" | "intent_get",
  args: Record<string, unknown>,
  validate: (value: unknown) => T,
): Promise<T> {
  let response: { data: unknown; error: unknown };
  try {
    response = await (
      client as {
        rpc(
          name: string,
          args: Record<string, unknown>,
        ): PromiseLike<{ data: unknown; error: unknown }>;
      }
    ).rpc(name, args);
  } catch {
    throw new Error(intentCommentNotices.unknown);
  }
  if (!response || typeof response !== "object") throw new Error(intentCommentNotices.unknown);
  if (response.error) throw new Error(intentCommentRpcNotice(response.error));
  try {
    return validate(response.data);
  } catch {
    // A write can commit before a malformed/lost response. Keep it unresolved.
    throw new Error(intentCommentNotices.unknown);
  }
}
