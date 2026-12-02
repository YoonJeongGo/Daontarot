import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import {
  installRouteHarness,
  makeAuthModule,
  makeRouterModule,
  makeSupabaseClient,
} from "@/test/route-harness";

// Hoisted module-level mocks for the first test's static import.
vi.mock("@/lib/auth", () => makeAuthModule({ user: null }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: makeSupabaseClient(),
}));
vi.mock("@tanstack/react-router", () => makeRouterModule());

const tarotistFixture = {
  id: "t-1",
  slug: "daon",
  name: "다온",
  title: "타로 마스터",
  specialty: "연애",
  years: 10,
  rating: 4.9,
  reviews_count: 120,
  price_30min: 50000,
};

describe("/consult time-range filter", () => {
  async function setupAtTimeStep() {
    installRouteHarness({
      reset: true,
      auth: { user: null },
      supabase: makeSupabaseClient({
        tarotists: { list: [tarotistFixture] },
        // Match the intended catalogue explicitly; an empty availability list
        // means no bookable slots in the current product.
        tarotist_availability: {
          list: [0, 1, 2, 3, 4, 5, 6].flatMap((day_of_week) =>
            [8, 9, 10, 11, 13, 14, 15, 16, 19, 20, 21].map((hour) => ({
              day_of_week,
              start_time: `${hour}:00`,
              end_time: `${hour + 1}:00`,
              slot_duration_min: 60,
            })),
          ),
        },
      }),
    });
    const mod = await import("./consult");
    // Use the named export rather than reaching into TanStack's internal
    // `Route.options.component` shape.
    expect(typeof mod.ConsultPage).toBe("function");
    render(<mod.ConsultPage />);

    // Step 1: select the tarotist card.
    const card = await screen.findByRole("button", { name: /다온/ }, { timeout: 3000 });
    fireEvent.click(card);

    // Step 2: select tomorrow so wall-clock time cannot hide past slots. The grid carries a
    // stable `data-testid` so the test isn't coupled to Tailwind class names.
    const grid = await screen.findByTestId("consult-date-grid", undefined, { timeout: 3000 });
    const dateButtons = Array.from(grid.querySelectorAll<HTMLButtonElement>("button"));
    expect(dateButtons.length).toBe(7);
    fireEvent.click(dateButtons[1]);

    // Time inputs only render after a date is selected. Look them up by
    // their stable testids rather than DOM order.
    const timeFrom = (await screen.findByTestId("consult-time-from")) as HTMLInputElement;
    const timeTo = (await screen.findByTestId("consult-time-to")) as HTMLInputElement;
    return { timeFrom, timeTo };
  }

  it("includes boundary slots — 12:00–18:00 keeps 13–16, drops 11/19", async () => {
    const { timeFrom, timeTo } = await setupAtTimeStep();

    // Sanity: full list visible before filtering. The hardcoded slot list
    // includes 08, 09, 10, 11, 13, 14, 15, 16, 19, 20, 21.
    expect(screen.getByTestId("slot-11:00")).toBeInTheDocument();
    expect(screen.getByTestId("slot-13:00")).toBeInTheDocument();
    expect(screen.getByTestId("slot-19:00")).toBeInTheDocument();

    // Apply the 12:00–18:00 window. Boundaries are inclusive, but the
    // catalog has no exact 12:00/18:00 slot — so the assertion checks the
    // adjacent boundaries: 11:00 (one minute below 12:00) drops out, and
    // 19:00 (one hour above 18:00) drops out. 13–16 remain.
    fireEvent.change(timeFrom, { target: { value: "12:00" } });
    fireEvent.change(timeTo, { target: { value: "18:00" } });

    await waitFor(() => {
      expect(screen.queryByTestId("slot-10:00")).not.toBeInTheDocument();
      expect(screen.queryByTestId("slot-11:00")).not.toBeInTheDocument();
      expect(screen.getByTestId("slot-13:00")).toBeInTheDocument();
      expect(screen.getByTestId("slot-14:00")).toBeInTheDocument();
      expect(screen.getByTestId("slot-15:00")).toBeInTheDocument();
      expect(screen.getByTestId("slot-16:00")).toBeInTheDocument();
      expect(screen.queryByTestId("slot-19:00")).not.toBeInTheDocument();
      expect(screen.queryByTestId("slot-20:00")).not.toBeInTheDocument();
    });
  });

  it("normalizes single-digit availability hours before applying browser time filters", async () => {
    const { timeFrom, timeTo } = await setupAtTimeStep();
    // Availability includes raw 8:00/9:00 hours. Native time inputs accept
    // only padded values; invalid '9:00' input would silently become empty.
    expect(screen.getByTestId("slot-08:00")).toBeInTheDocument();
    expect(screen.getByTestId("slot-09:00")).toBeInTheDocument();
    fireEvent.change(timeFrom, { target: { value: "09:00" } });
    fireEvent.change(timeTo, { target: { value: "10:00" } });
    expect(timeFrom).toHaveValue("09:00");
    expect(timeTo).toHaveValue("10:00");
    await waitFor(() => {
      expect(screen.queryByTestId("slot-08:00")).not.toBeInTheDocument();
      expect(screen.getByTestId("slot-09:00")).toBeInTheDocument();
      expect(screen.getByTestId("slot-10:00")).toBeInTheDocument();
      expect(screen.queryByTestId("slot-11:00")).not.toBeInTheDocument();
      expect(screen.queryByTestId("slot-13:00")).not.toBeInTheDocument();
    });
    fireEvent.change(timeFrom, { target: { value: "10:00" } });
    await waitFor(() => {
      expect(screen.queryByTestId("slot-09:00")).not.toBeInTheDocument();
      expect(screen.getByTestId("slot-10:00")).toBeInTheDocument();
      expect(screen.queryByTestId("slot-11:00")).not.toBeInTheDocument();
    });
  });

  it("renders the empty-state message when no slots fall in the range", async () => {
    const { timeFrom, timeTo } = await setupAtTimeStep();

    // Pick a window that excludes every catalog slot (08–11, 13–16, 19–21).
    // 02:00–05:00 contains no offered slot, so the list collapses to empty.
    fireEvent.change(timeFrom, { target: { value: "02:00" } });
    fireEvent.change(timeTo, { target: { value: "05:00" } });

    await waitFor(() => {
      expect(screen.queryByTestId("slot-10:00")).not.toBeInTheDocument();
      expect(screen.queryByTestId("slot-13:00")).not.toBeInTheDocument();
      expect(screen.queryByTestId("slot-19:00")).not.toBeInTheDocument();
      const empty = screen.getByTestId("consult-no-slots");
      expect(empty).toBeInTheDocument();
      expect(empty).toHaveAttribute("role", "status");
    });
  });
});
