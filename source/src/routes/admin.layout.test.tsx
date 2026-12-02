import { renderToString } from "react-dom/server";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeRouterModule } from "@/test/route-harness";

const state = vi.hoisted(() => ({
  path: "/admin/customers",
  loading: true,
  user: null as null | { id: string },
  error: null as string | null,
  navigate: vi.fn(),
  retryConnection: vi.fn(),
  from: vi.fn(),
}));
vi.mock("@tanstack/react-router", async () => ({
  ...(await makeRouterModule()),
  useRouterState: ({ select }: { select: (s: { location: { pathname: string } }) => unknown }) =>
    select({ location: { pathname: state.path } }),
  Outlet: () => <h1>중첩 관리 화면</h1>,
  useNavigate: () => state.navigate,
}));
vi.mock("@/lib/auth", () => ({ useAuth: () => state }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: state.from } }));
vi.mock("@/components/site-header", () => ({ SiteHeader: () => null }));
vi.mock("@/components/site-footer", () => ({ SiteFooter: () => null }));
import { AdminRouteLayout } from "./admin";

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(state, { path: "/admin/customers", loading: true, user: null, error: null });
  window.history.replaceState({}, "", "/admin");
});
describe("nested admin route rendering", () => {
  it.each(["/admin/customers", "/admin/kakao-errors", "/admin/alert-history"])(
    "selects %s from the router on the server and client before the session resolves",
    (path) => {
      state.path = path;
      const html = renderToString(<AdminRouteLayout />);
      expect(html).toContain("로그인 확인 중입니다.");
      const container = document.createElement("div");
      document.body.append(container);
      container.innerHTML = html;
      const view = render(<AdminRouteLayout />, { container, hydrate: true });
      expect(screen.getByRole("status")).toHaveTextContent("로그인 확인 중입니다.");
      state.loading = false;
      state.user = { id: "synthetic" };
      view.rerender(<AdminRouteLayout />);
      expect(screen.getByRole("heading", { name: "중첩 관리 화면" })).toBeVisible();
      expect(state.from).not.toHaveBeenCalled();
    },
  );
  it("offers retry on an unavailable connection and preserves the nested destination for a confirmed guest", () => {
    state.loading = false;
    state.error = "시험 연결 오류";
    window.history.replaceState({}, "", "/admin/customers?page=2");
    const view = render(<AdminRouteLayout />);
    fireEvent.click(screen.getByRole("button", { name: "로그인 연결 다시 확인" }));
    expect(state.retryConnection).toHaveBeenCalledOnce();
    expect(state.navigate).not.toHaveBeenCalled();
    state.error = null;
    view.rerender(<AdminRouteLayout />);
    expect(state.navigate).toHaveBeenCalledWith({
      to: "/login",
      search: { redirectTo: "/admin/customers?page=2" },
      replace: true,
    });
    expect(state.from).not.toHaveBeenCalled();
  });
});
