import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
const from = vi.fn();
const retryConnection = vi.fn();
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from } }));
vi.mock("@/lib/auth", () => ({
  useAuth: () => ({
    user: null,
    loading: false,
    error: "Authentication unavailable",
    retryConnection,
  }),
}));
vi.mock("@/components/site-header", () => ({ SiteHeader: () => null }));
vi.mock("@/components/site-footer", () => ({ SiteFooter: () => null }));
vi.mock("@tanstack/react-router", async () => {
  const { makeRouterModule } = await import("@/test/route-harness");
  return makeRouterModule();
});
describe("booking connection unavailable", () => {
  it("public consult shows a clear unavailable state and never starts backend queries", async () => {
    const { ConsultPage } = await import("./consult");
    render(<ConsultPage />);
    expect(
      screen.getByRole("heading", { name: "예약 연결을 사용할 수 없습니다" }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "예약 연결 다시 시도" }));
    expect(retryConnection).toHaveBeenCalled();
    expect(screen.getByText("선생님 찾아보기")).toBeVisible();
    expect(from).not.toHaveBeenCalled();
  });
  it("reserve does not mount query effects without authentication configuration", async () => {
    const { ReservePage } = await import("./reserve");
    render(<ReservePage />);
    expect(
      screen.getByRole("heading", { name: "예약 연결을 사용할 수 없습니다" }),
    ).toBeInTheDocument();
    expect(from).not.toHaveBeenCalled();
  });
});
