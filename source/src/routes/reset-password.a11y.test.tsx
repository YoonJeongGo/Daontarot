import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, act } from "@testing-library/react";
import { axe, toHaveNoViolations } from "jest-axe";
import { installRouteHarness, makeSupabaseClient } from "@/test/route-harness";

expect.extend(toHaveNoViolations);

// jsdom's `getComputedStyle` returns empty strings for Tailwind utilities,
// so axe's color-contrast rule can't be evaluated meaningfully here. The
// design-system contrast is verified separately.
const AXE_OPTIONS = {
  rules: {
    "color-contrast": { enabled: false },
  },
} as const;

vi.mock("@/lib/toast-dedupe", () => ({
  installToastDedupe: () => {},
  toast: { error: () => {}, success: () => {} },
}));

async function renderResetPassword() {
  const mod = await import("./reset-password");
  const Component = (mod.Route.options as { component: React.ComponentType }).component;
  return render(<Component />);
}

function pageMain(container: HTMLElement): HTMLElement {
  const main = container.querySelector("main");
  if (!main) throw new Error("<main> not found in /reset-password render");
  return main as HTMLElement;
}

describe("/reset-password accessibility (axe)", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ enabled: false }) }),
    );
    window.history.replaceState({}, "", "/reset-password");
  });

  it("has no detectable a11y violations after initialization with no session", async () => {
    installRouteHarness({
      reset: true,
      auth: { user: null },
      supabase: makeSupabaseClient(),
      search: {},
    });

    const { container } = await renderResetPassword();
    await act(async () => {});

    const results = await axe(pageMain(container), AXE_OPTIONS);
    expect(results).toHaveNoViolations();
  });

  it("has no detectable a11y violations when the link has expired", async () => {
    installRouteHarness({
      reset: true,
      auth: { user: null },
      supabase: makeSupabaseClient(),
      search: { err: "expired", desc: "Email link is invalid or has expired" },
    });

    const { container } = await renderResetPassword();
    await act(async () => {});

    const results = await axe(pageMain(container), AXE_OPTIONS);
    expect(results).toHaveNoViolations();
  });

  it("has no detectable a11y violations when the link was already used", async () => {
    installRouteHarness({
      reset: true,
      auth: { user: null },
      supabase: makeSupabaseClient(),
      search: { err: "used" },
    });

    const { container } = await renderResetPassword();
    await act(async () => {});

    const results = await axe(pageMain(container), AXE_OPTIONS);
    expect(results).toHaveNoViolations();
  });

  it("has no detectable a11y violations when the link is invalid", async () => {
    installRouteHarness({
      reset: true,
      auth: { user: null },
      supabase: makeSupabaseClient(),
      search: { err: "invalid" },
    });

    const { container } = await renderResetPassword();
    await act(async () => {});

    const results = await axe(pageMain(container), AXE_OPTIONS);
    expect(results).toHaveNoViolations();
  });
});
