import { AUTHENTICATION_REQUIRED_MESSAGE } from "./request-feedback";

export const forumNotices = {
  missing: "글을 볼 수 없습니다. 삭제되었거나 공개가 중단되었을 수 있습니다.",
  forbidden: "이 작업을 할 권한이 없습니다.",
  conflict: "다른 변경이 먼저 저장되었습니다. 최신 내용을 불러와 확인해 주세요.",
  limited: "요청이 많습니다. 잠시 후 다시 시도해 주세요.",
  blocked: "숨겨진 글은 게시할 수 없습니다.",
  invalid: "입력 내용을 확인해 주세요.",
  unavailable: "글을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.",
};
export function forumRpcNotice(code: string) {
  if (/AUTH_REQUIRED/.test(code)) return AUTHENTICATION_REQUIRED_MESSAGE;
  if (/FORBIDDEN/.test(code)) return forumNotices.forbidden;
  if (/CONFLICT/.test(code)) return forumNotices.conflict;
  if (/RATE_LIMIT/.test(code)) return forumNotices.limited;
  if (/NOT_FOUND/.test(code)) return forumNotices.missing;
  if (/PUBLICATION_BLOCKED/.test(code)) return forumNotices.blocked;
  if (/INVALID/.test(code)) return forumNotices.invalid;
  return forumNotices.unavailable;
}
const allowed = new Set<string>([AUTHENTICATION_REQUIRED_MESSAGE, ...Object.values(forumNotices)]);
/** Only exact locally authored notices cross the reader boundary. */
export function safeForumReadError(error: unknown) {
  return error instanceof Error && allowed.has(error.message)
    ? error.message
    : forumNotices.unavailable;
}
