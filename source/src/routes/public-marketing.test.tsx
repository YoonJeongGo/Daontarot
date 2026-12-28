import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ComponentType, ReactNode } from "react";

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: { component: ComponentType; head?: () => unknown }) => ({
    options,
  }),
  useRouterState: ({ select }: { select: (state: { location: { hash: string } }) => unknown }) =>
    select({ location: { hash: "" } }),
  Link: ({ to, children, ...props }: { to: string; children?: ReactNode }) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
}));
vi.mock("@/components/site-header", () => ({ SiteHeader: () => <header>다온신타로</header> }));
vi.mock("@/lib/auth", () => ({ useAuth: () => ({ user: null, loading: false }) }));
vi.mock("@/lib/play.functions", () => ({ playCatalogFn: async () => ({ items: [] }) }));
vi.mock("@/components/counselor-library", () => ({ CounselorLibrary: () => null }));

import { Route as PricingRoute } from "./pricing";
import { Route as HomeRoute } from "./index";
import { SiteFooter } from "@/components/site-footer";

describe("public claims reflect implemented services", () => {
  it("does not offer an unimplemented subscription or checkout without a booking", () => {
    const Page = PricingRoute.options.component as ComponentType;
    const { container } = render(<Page />);
    expect(container.querySelector('a[href="/checkout"]')).toBeNull();
    expect(container.textContent).not.toMatch(/9,900|29,900|79,900|무제한|7일 무료/);
    expect(screen.getByText(/구독.*준비 중/)).toBeInTheDocument();
    expect(container.querySelector('a[href="/consult"]')).not.toBeNull();
  });

  it("does not publish unverified subscriber prices as in-stock structured offers", () => {
    expect(JSON.stringify(PricingRoute.options.head?.({} as never))).not.toMatch(
      /InStock|79900|9900|Product/,
    );
  });

  it("does not present seed consultant statistics or a free offer as verified results", () => {
    const Page = HomeRoute.options.component as ComponentType;
    const { container } = render(<Page />);
    expect(container.textContent).not.toMatch(
      /50K\+|평균 만족도|경력 15년|경력 8년|경력 10년|첫 AI 타로는 무료|무료로 시작하기/,
    );
    expect(container.querySelector('a[href="/consult"]')).not.toBeNull();
    expect(container.querySelector('a[href="/instant"]')).not.toBeNull();
    expect(container.querySelector('a[href="/tarot"], a[href="/ai-conversations"]')).toBeNull();
    expect(container.textContent).not.toMatch(/AI 타로|AI 카드/);
  });

  it("opens published local policy routes and omits external channels without a configured destination", () => {
    const { container } = render(<SiteFooter />);
    expect(container.querySelector('a[href="#"]')).toBeNull();
    expect(screen.getByRole("link", { name: "이용약관" })).toHaveAttribute(
      "href",
      "/policies?policy=terms",
    );
    expect(screen.getByRole("link", { name: "개인정보처리방침" })).toHaveAttribute(
      "href",
      "/policies?policy=privacy",
    );
    expect(screen.queryByRole("link", { name: "Google Play" })).not.toBeInTheDocument();
  });
  it("opens only owner-configured public channel and store addresses", () => {
    try {
      vi.stubEnv("VITE_YOUTUBE_URL", "https://example.invalid/channel");
      vi.stubEnv("VITE_APP_STORE_URL", "https://example.invalid/app");
      vi.stubEnv("VITE_GOOGLE_PLAY_URL", "javascript:invalid");
      render(<SiteFooter />);
      expect(screen.getByRole("link", { name: "YouTube" })).toHaveAttribute(
        "href",
        "https://example.invalid/channel",
      );
      expect(screen.getByRole("link", { name: "App Store" })).toHaveAttribute(
        "href",
        "https://example.invalid/app",
      );
      expect(screen.queryByRole("link", { name: "Google Play" })).not.toBeInTheDocument();
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
