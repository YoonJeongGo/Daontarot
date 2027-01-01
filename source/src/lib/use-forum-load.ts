import { useCommunityLoad } from "./use-community-load";
import { safeForumReadError } from "./forum-feedback";

/** Refresh public/read-only forum data without temporarily unmounting editors.
 * Account/resource key changes still mask old data synchronously; rejected reads
 * remove it. Editor drafts live outside the fetched-data branch. */
export function useForumLoad<T>(
  key: string,
  enabled: boolean,
  loader: () => Promise<T>,
  listen = true,
  errorMessage: (error: unknown) => string = safeForumReadError,
) {
  return useCommunityLoad(key, enabled, loader, listen, true, errorMessage);
}
