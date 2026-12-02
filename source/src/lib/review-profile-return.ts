import { resolveLoginRedirect } from "./login-redirect";

export function reviewProfileReturn(value: unknown, counselorId: string | null) {
  if (!counselorId || typeof value !== "string") return undefined;
  const safe = resolveLoginRedirect(value);
  return safe?.split("?", 1)[0] === `/counselors/${counselorId}` ? safe : undefined;
}
