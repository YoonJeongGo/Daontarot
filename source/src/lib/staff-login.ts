import { resolveLoginRedirect } from "./login-redirect";

export type StaffAccess = { admin: boolean; operations: boolean; counselor: boolean };
const counselorPaths = new Set([
  "/counselor-dashboard",
  "/counselor-profile",
  "/counselor-bookings",
  "/counselor-news",
  "/counselor-trial-deals",
  "/counselor-alerts",
  "/tarotist-availability",
  "/settlements",
]);

/** A navigation hint only. Every destination retains its own server/RLS checks. */
export function staffLoginDestination(value: string | null | undefined, access: StaffAccess) {
  const fallback = access.admin
    ? "/admin"
    : access.operations
      ? "/ops/dashboard"
      : access.counselor
        ? "/counselor-dashboard"
        : "/mypage";
  if (!value) return fallback;
  const target = resolveLoginRedirect(value);
  if (!target) return fallback;
  const pathname = new URL(target, "https://staff-return.invalid").pathname;
  if ((pathname === "/admin" || pathname.startsWith("/admin/")) && !access.admin) return fallback;
  if (pathname.startsWith("/ops/") && !access.operations) return fallback;
  if (counselorPaths.has(pathname) && !access.admin && !access.counselor) return fallback;
  return target;
}
