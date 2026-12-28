import { describe, expect, it } from "vitest";
import { staffLoginDestination, type StaffAccess } from "./staff-login";
const customer: StaffAccess = { admin: false, operations: false, counselor: false };
describe("staff login verified navigation", () => {
  it.each([
    [customer, "/mypage"],
    [{ ...customer, counselor: true }, "/counselor-dashboard"],
    [{ ...customer, operations: true }, "/ops/dashboard"],
    [{ ...customer, admin: true, operations: true }, "/admin"],
  ] as const)("selects a destination from current access only", (access, path) =>
    expect(staffLoginDestination(null, access)).toBe(path),
  );
  it.each([
    "https://outside.invalid/x",
    "//outside.invalid/x",
    "/login",
    "/staff-login",
    "/api/auth",
    "/admin",
    "/admin/support",
    "/ops/dashboard",
    "/counselor-profile",
    "/counselor-dashboard",
    "/tarotist-availability",
  ])("rejects unsafe or unauthorized customer return %s", (path) =>
    expect(staffLoginDestination(path, customer)).toBe("/mypage"),
  );
  it("preserves permitted queries and leaves record authorization to the destination", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    expect(staffLoginDestination(`/audio-notes?bookingId=${id}`, customer)).toBe(
      `/audio-notes?bookingId=${id}`,
    );
    expect(
      staffLoginDestination("/audio-notes?bookingId=bad&next=//outside.invalid", customer),
    ).toBe("/audio-notes");
    expect(
      staffLoginDestination("/tarotist-availability?date=2026-10-30", {
        ...customer,
        counselor: true,
      }),
    ).toBe("/tarotist-availability?date=2026-10-30");
    expect(
      staffLoginDestination("/admin/settlements?month=2026-10", { ...customer, admin: true }),
    ).toBe("/admin/settlements?month=2026-10");
  });
});
