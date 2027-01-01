import { useCommunityLoad } from "./use-community-load";
import { safeReadError } from "./request-feedback";
import { questionError } from "./questions";

// Only defined notices may replace the safe transport fallback.
const safeQuestionReadMessages = new Set([
  questionError("QNA_NOT_FOUND"),
  questionError("QNA_INVALID"),
]);

function safeQuestionReadError(error: unknown) {
  return error instanceof Error && safeQuestionReadMessages.has(error.message)
    ? error.message
    : safeReadError(error, "질문을 불러오지 못했어요. 잠시 후 다시 시도해 주세요.");
}

/** Refresh question data without temporarily unmounting editors.
 * Account/resource key changes still mask old data synchronously; rejected reads
 * remove it. Editor drafts live outside the fetched-data branch. */
export function useQuestionsLoad<T>(
  key: string,
  enabled: boolean,
  loader: () => Promise<T>,
  listen = true,
) {
  return useCommunityLoad(key, enabled, loader, listen, true, safeQuestionReadError);
}
