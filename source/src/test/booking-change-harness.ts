import { act, screen, within } from "@testing-library/react";
import { expect, vi } from "vitest";

/** A deterministic local response for the 10:00–12:00 availability fixtures. */
export function stubBookingChangeSlots(booked = false) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (!url.includes("/api/public/available-slots")) {
        throw new Error(`Unexpected fetch in booking-change test: ${url}`);
      }
      return new Response(
        JSON.stringify({
          slots: ["10:00", "10:30", "11:00", "11:30"].map((time) => ({
            time,
            available: !booked,
            past: false,
            booked,
          })),
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }),
  );
}

/** Exercise the confirmation/consent contract instead of bypassing the UI. */
export async function confirmBookingChange() {
  const dialog = await screen.findByRole("alertdialog");
  const agree = within(dialog).getByRole("checkbox");
  const proceed = within(dialog).getByRole("button", { name: "변경 진행" });
  expect(proceed).toBeDisabled();
  await act(async () => {
    agree.click();
  });
  expect(proceed).toBeEnabled();
  await act(async () => {
    proceed.click();
  });
}
