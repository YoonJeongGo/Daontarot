import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, act } from "@testing-library/react";
import { axe, toHaveNoViolations } from "jest-axe";
import { installRouteHarness, makeSupabaseClient, makeRouterModule } from "@/test/route-harness";

expect.extend(toHaveNoViolations);

// jest-axe expects a real color-contrast computation; jsdom's `getComputedStyle`
// returns empty strings for Tailwind utility classes, so the color-contrast
// rule can't meaningfully evaluate the tokens. We disable it here and rely on
// the design-system's contrast checks already documented in mem/design.
const AXE_OPTIONS = {
  rules: {
    "color-contrast": { enabled: false },
  },
} as const;

// Silence Toaster / SiteHeader supabase calls — the route harness supplies a
// default noop client, but we make setup explicit for readability.
vi.mock("@/lib/toast-dedupe", () => ({
  installToastDedupe: () => {},
  toast: { error: () => {}, success: () => {} },
}));

async function renderLogin() {
  vi.doMock("@tanstack/react-router", async () => {
    const router = await makeRouterModule();
    return {
      ...router,
      useRouter: () => ({
        invalidate: () => {},
        options: { parseSearch: router.defaultParseSearch },
      }),
    };
  });
  const mod = await import("./login");
  const LoginComponent = (mod.Route.options as { component: React.ComponentType }).component;
  return render(<LoginComponent />);
}

// The login screen wraps its content in <main>. We scope axe to that region
// so shared SiteHeader / SiteFooter markup (audited separately) doesn't leak
// into this suite.
function loginMain(container: HTMLElement): HTMLElement {
  const main = container.querySelector("main");
  if (!main) throw new Error("<main> not found in /login render");
  return main as HTMLElement;
}

describe("/login accessibility (axe)", () => {
  beforeEach(() => {
    // Reset the window URL between tests so `URLSearchParams` reads the
    // scenario we set up (kakao_error, etc.).
    window.history.replaceState({}, "", "/login");
  });

  it("has no detectable a11y violations in the default (idle) state", async () => {
    installRouteHarness({
      reset: true,
      auth: { user: null },
      supabase: makeSupabaseClient(),
    });

    const { container } = await renderLogin();
    // Let the effect that parses `?kakao_error` settle (no-op here).
    await act(async () => {});

    const results = await axe(loginMain(container), AXE_OPTIONS);
    expect(results).toHaveNoViolations();
  });

  it("has no detectable a11y violations when showing the invalid_state error", async () => {
    installRouteHarness({
      reset: true,
      auth: { user: null },
      supabase: makeSupabaseClient(),
    });

    window.history.replaceState({}, "", "/login?kakao_error=invalid_state");

    const { container } = await renderLogin();
    // Wait for the effect that reads the query string and sets errorInfo,
    // then for the follow-up effect that focuses the alert.
    await act(async () => {});

    // Sanity: the alert region is actually rendered before axe runs.
    const alert = container.querySelector('[role="alert"]');
    expect(alert).not.toBeNull();

    const results = await axe(loginMain(container), AXE_OPTIONS);
    expect(results).toHaveNoViolations();
  });

  it("has no detectable a11y violations for a generic (non-invalid_state) kakao error", async () => {
    installRouteHarness({
      reset: true,
      auth: { user: null },
      supabase: makeSupabaseClient(),
    });

    window.history.replaceState(
      {},
      "",
      "/login?kakao_error=token_exchange_failed&kakao_stage=token_exchange",
    );

    const { container } = await renderLogin();
    await act(async () => {});

    const results = await axe(loginMain(container), AXE_OPTIONS);
    expect(results).toHaveNoViolations();
  });
});
