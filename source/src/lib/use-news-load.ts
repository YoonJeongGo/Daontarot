import { useCommunityLoad } from "./use-community-load";
import { safeReadError } from "./request-feedback";

const newsReadError = (error: unknown) =>
  safeReadError(
    error,
    "소식을 확인하지 못했습니다. 게시 상태나 연결을 확인하고 다시 불러와 주세요.",
  );

export function useNewsLoad<T>(
  key: string,
  enabled: boolean,
  loader: () => Promise<T>,
  listen = true,
) {
  return useCommunityLoad(key, enabled, loader, listen, true, newsReadError);
}
