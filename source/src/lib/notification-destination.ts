// Only destinations owned by these protected routes. No arbitrary redirect payloads.
export function notificationDestination(value: unknown): string | null {
  if (typeof value !== "string") return null;
  if (value === "/counselor-apply" || value === "/counselor-profile") return value;
  return /^\/(news|questions|community\/post|counselor-events|trial-deals)\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(
    value,
  )
    ? value
    : null;
}
