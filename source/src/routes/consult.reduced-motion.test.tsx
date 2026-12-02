import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { installRouteHarness, makeSupabaseClient } from "@/test/route-harness";

/**
 * Regression coverage for the `prefers-reduced-motion: reduce` branch of the
 * `/consult` auto-selection flow.
 *
 * Manual VoiceOver/NVDA/JAWS QA still owns final sign-off (see
 * `docs/a11y/screen-reader-checklist.md`), but the DOM-level invariants below
 * — scroll behavior, focus target, aria-live announcement — are stable and
 * worth pinning down automatically so we catch regressions without launching
 * a real screen reader.
 */

const tarotistFixture = {
  id: "20000000-0000-4000-8000-000000000001",
  slug: "daon",
  name: "다온",
  title: "타로 마스터",
  specialty: "연애",
  years: 10,
  rating: 4.9,
  reviews_count: 120,
  price_30min: 50000,
};

// Sibling tarotists used to prove focus stays on the prefilled card and
// the live region never announces a different name.
const otherTarotistFixtures = [
  {
    id: "20000000-0000-4000-8000-000000000002",
    slug: "noon",
    name: "누온",
    title: "별자리 상담",
    specialty: "직업",
    years: 5,
    rating: 4.7,
    reviews_count: 40,
    price_30min: 40000,
  },
  {
    id: "20000000-0000-4000-8000-000000000003",
    slug: "saon",
    name: "사온",
    title: "사주 상담",
    specialty: "재물",
    years: 8,
    rating: 4.8,
    reviews_count: 80,
    price_30min: 45000,
  },
];

type MatchMediaMock = ReturnType<typeof vi.fn>;

function installMatchMedia(reduceMotion: boolean): MatchMediaMock {
  const fn = vi.fn((query: string) => ({
    matches: reduceMotion && query.includes("prefers-reduced-motion: reduce"),
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: fn,
  });
  return fn;
}

async function renderConsultWithPrefill() {
  // The route subscribes to a Supabase realtime channel for app_settings.
  // The harness's default Supabase mock doesn't expose `.channel`, so we
  // patch the instance with a minimal no-op subscription before importing.
  const supabase = makeSupabaseClient({
    tarotists: {
      list: [tarotistFixture, ...otherTarotistFixtures],
    },
  }) as unknown as Record<string, unknown>;
  supabase.channel = () => {
    const ch: Record<string, unknown> = {};
    ch.on = () => ch;
    ch.subscribe = () => ch;
    return ch;
  };
  supabase.removeChannel = () => {};
  installRouteHarness({
    reset: true,
    auth: { user: null },
    supabase: supabase as ReturnType<typeof makeSupabaseClient>,
    search: { tarotistId: tarotistFixture.id },
  });
  const mod = await import("./consult");
  render(<mod.ConsultPage />);
  return await screen.findByRole("button", { name: /다온 타로 선생님 선택/ }, { timeout: 3000 });
}

describe("/consult auto-focus respects prefers-reduced-motion", () => {
  let scrollSpy: ReturnType<typeof vi.spyOn>;
  let focusSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    // Capture every scrollIntoView / focus invocation so we can inspect the
    // exact `behavior` flag the route picked. The setup file installs a
    // no-op stub on the prototype, which is enough to spy on.
    scrollSpy = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
    focusSpy = vi.spyOn(HTMLElement.prototype, "focus");
  });

  afterEach(() => {
    scrollSpy.mockRestore();
    focusSpy.mockRestore();
  });

  it("uses scroll behavior 'auto' when reduce-motion is ON", async () => {
    installMatchMedia(true);
    const card = await renderConsultWithPrefill();

    // Wait for the post-render auto-focus rAF to flush.
    await waitFor(() => {
      expect(scrollSpy).toHaveBeenCalled();
    });

    // The card itself must be the scroll/focus target — not some ancestor.
    const scrollCalls = scrollSpy.mock.calls.filter(
      (_: unknown, i: number) => scrollSpy.mock.instances[i] === card,
    );
    expect(scrollCalls.length).toBeGreaterThan(0);
    // EVERY scroll on the card must be immediate, never animated.
    for (const [opts] of scrollCalls) {
      expect(opts).toMatchObject({ behavior: "auto", block: "center" });
    }

    // Focus must still land on the same card (preventScroll: true so the
    // browser doesn't double-scroll on top of our explicit scrollIntoView).
    const focusCalls = focusSpy.mock.calls.filter(
      (_: unknown, i: number) => focusSpy.mock.instances[i] === card,
    );
    expect(focusCalls.length).toBeGreaterThan(0);
    expect(focusCalls.at(-1)?.[0]).toMatchObject({ preventScroll: true });

    // aria-live region announces the auto-selection exactly as it would for
    // the non-reduced-motion path — order/content is identical.
    const live = await screen.findByRole("status");
    await waitFor(() => {
      expect(live).toHaveTextContent(/다온 타로 선생님이 자동으로 선택되어/);
    });
  });

  it("uses scroll behavior 'smooth' when reduce-motion is OFF (control)", async () => {
    installMatchMedia(false);
    const card = await renderConsultWithPrefill();

    await waitFor(() => {
      expect(scrollSpy).toHaveBeenCalled();
    });

    const scrollCalls = scrollSpy.mock.calls.filter(
      (_: unknown, i: number) => scrollSpy.mock.instances[i] === card,
    );
    expect(scrollCalls.length).toBeGreaterThan(0);
    for (const [opts] of scrollCalls) {
      expect(opts).toMatchObject({ behavior: "smooth", block: "center" });
    }

    // Focus + announcement happen identically regardless of motion setting.
    const focusCalls = focusSpy.mock.calls.filter(
      (_: unknown, i: number) => focusSpy.mock.instances[i] === card,
    );
    expect(focusCalls.length).toBeGreaterThan(0);

    const live = await screen.findByRole("status");
    await waitFor(() => {
      expect(live).toHaveTextContent(/다온 타로 선생님이 자동으로 선택되어/);
    });
  });

  it("announces exactly once and only focuses the prefilled card (reduce-motion ON)", async () => {
    installMatchMedia(true);
    const card = await renderConsultWithPrefill();

    // Sibling cards must also be present so we can prove they are NEVER
    // the scroll/focus target during auto-selection.
    const otherCards = await Promise.all(
      otherTarotistFixtures.map((t) =>
        screen.findByRole("button", {
          name: new RegExp(`${t.name} 타로 선생님 선택`),
        }),
      ),
    );

    // Wait for the post-render auto-focus rAF to flush.
    await waitFor(() => {
      expect(scrollSpy).toHaveBeenCalled();
    });

    // Give React/rAF a couple of extra ticks; if the effect were to fire
    // twice (e.g. on the [tarotists] dependency re-running), the second
    // call would land in this window.
    await new Promise((r) => setTimeout(r, 50));
    await new Promise((r) => requestAnimationFrame(() => r(null)));

    // 1) Focus only ever moves to the prefilled card — never to a sibling.
    for (const other of otherCards) {
      const stray = focusSpy.mock.instances.some((inst: unknown) => inst === other);
      expect(stray).toBe(false);
      const strayScroll = scrollSpy.mock.instances.some((inst: unknown) => inst === other);
      expect(strayScroll).toBe(false);
    }

    // 2) The prefilled card is focused at least once and the LAST focus
    //    target overall is that same card (no later effect steals focus).
    const cardFocusCount = focusSpy.mock.instances.filter((inst: unknown) => inst === card).length;
    expect(cardFocusCount).toBeGreaterThanOrEqual(1);
    expect(focusSpy.mock.instances.at(-1)).toBe(card);

    // 3) aria-live announcement contains the prefilled name exactly once.
    //    The route reuses a single live region (role="status") and replaces
    //    its text — so we assert the final text and that no sibling name
    //    ever appeared in it during the run.
    const live = await screen.findByRole("status");
    await waitFor(() => {
      expect(live).toHaveTextContent(/다온 타로 선생님이 자동으로 선택되어/);
    });
    const liveText = live.textContent ?? "";
    const matches = liveText.match(/타로 선생님이 자동으로 선택되어/g) ?? [];
    expect(matches.length).toBe(1);
    for (const other of otherTarotistFixtures) {
      expect(liveText).not.toContain(other.name);
    }
  });

  it("announces exactly once and only focuses the prefilled card (reduce-motion OFF / smooth)", async () => {
    installMatchMedia(false);
    const card = await renderConsultWithPrefill();

    const otherCards = await Promise.all(
      otherTarotistFixtures.map((t) =>
        screen.findByRole("button", {
          name: new RegExp(`${t.name} 타로 선생님 선택`),
        }),
      ),
    );

    await waitFor(() => {
      expect(scrollSpy).toHaveBeenCalled();
    });

    // Allow potential duplicate effect runs to settle.
    await new Promise((r) => setTimeout(r, 50));
    await new Promise((r) => requestAnimationFrame(() => r(null)));

    // 1) Sibling cards must never be a scroll/focus target.
    for (const other of otherCards) {
      const strayFocus = focusSpy.mock.instances.some((inst: unknown) => inst === other);
      expect(strayFocus).toBe(false);
      const strayScroll = scrollSpy.mock.instances.some((inst: unknown) => inst === other);
      expect(strayScroll).toBe(false);
    }

    // 2) Prefilled card receives focus, and remains the LAST focus target.
    const cardFocusCount = focusSpy.mock.instances.filter((inst: unknown) => inst === card).length;
    expect(cardFocusCount).toBeGreaterThanOrEqual(1);
    expect(focusSpy.mock.instances.at(-1)).toBe(card);

    // 3) Smooth-scroll path must use behavior: "smooth" on the prefill card.
    const cardScrollCalls = scrollSpy.mock.calls.filter(
      (_: unknown, i: number) => scrollSpy.mock.instances[i] === card,
    );
    expect(cardScrollCalls.length).toBeGreaterThan(0);
    for (const [opts] of cardScrollCalls) {
      expect(opts).toMatchObject({ behavior: "smooth", block: "center" });
    }

    // 4) aria-live announces the prefill exactly once, no sibling names leak.
    const live = await screen.findByRole("status");
    await waitFor(() => {
      expect(live).toHaveTextContent(/다온 타로 선생님이 자동으로 선택되어/);
    });
    const liveText = live.textContent ?? "";
    const matches = liveText.match(/타로 선생님이 자동으로 선택되어/g) ?? [];
    expect(matches.length).toBe(1);
    for (const other of otherTarotistFixtures) {
      expect(liveText).not.toContain(other.name);
    }
  });
});
