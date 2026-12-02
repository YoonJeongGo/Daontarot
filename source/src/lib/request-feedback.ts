export const AUTHENTICATION_REQUIRED_MESSAGE = "다시 로그인해 주세요.";

/** Only the locally defined authentication notice may replace a safe fallback. */
export function safeReadError(error: unknown, fallback: string) {
  return error instanceof Error && error.message === AUTHENTICATION_REQUIRED_MESSAGE
    ? AUTHENTICATION_REQUIRED_MESSAGE
    : fallback;
}
