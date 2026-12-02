import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: mocks.rpc } }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: ReactNode }) => <a href="/admin">{children}</a>,
}));
import { OpsOverdueBookings } from "./ops-overdue-bookings";
beforeEach(() => vi.clearAllMocks());
describe("work dashboard safe error display", () => {
  it("shows authority guidance without private database or role names", async () => {
    mocks.rpc.mockResolvedValue({
      data: null,
      error: { code: "42501", message: "permission denied private.secret_table role service_role" },
    });
    const view = render(<OpsOverdueBookings />);
    expect(await screen.findByText("이 작업을 할 권한이 없습니다.")).toBeInTheDocument();
    expect(view.container.textContent).not.toContain("secret_table");
    expect(view.container.textContent).not.toContain("service_role");
  });
  it("keeps the operation understandable when an unknown backend error occurs", async () => {
    mocks.rpc.mockResolvedValue({
      data: null,
      error: { code: "42P01", message: "SQL private.sensitive_connection" },
    });
    const view = render(<OpsOverdueBookings />);
    expect(await screen.findByText("미입금 예약을 불러오지 못했습니다.")).toBeInTheDocument();
    expect(view.container.textContent).not.toContain("sensitive_connection");
  });
});
