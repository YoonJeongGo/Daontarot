import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({
  getSession: vi.fn(),
  getUser: vi.fn(),
  subscribe: vi.fn(),
  unsubscribe: vi.fn(),
  update: vi.fn(),
  navigate: vi.fn(),
  error: vi.fn(),
  search: {} as { err?: "invalid" },
}));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => ({ options, useSearch: () => m.search }),
  useNavigate: () => m.navigate,
  Link: ({ to, children, ...props }: React.PropsWithChildren<{ to: string }>) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
}));
vi.mock("@/components/site-header", () => ({ SiteHeader: () => null }));
vi.mock("@/components/site-footer", () => ({ SiteFooter: () => null }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getSession: m.getSession,
      getUser: m.getUser,
      onAuthStateChange: m.subscribe,
      updateUser: m.update,
    },
  },
}));
vi.mock("@/lib/toast-dedupe", () => ({
  toast: { error: (value: string) => m.error(value), success: vi.fn() },
}));
import { Route } from "./reset-password";
const Page = Route.options.component as React.ComponentType;
let listener: (event: string, session: { user: { id: string } } | null) => void;
beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({ ok: true, json: async () => ({ enabled: false }) }),
  );
  window.history.replaceState({}, "", "/reset-password");
  m.search = {};
  m.getSession.mockReset().mockResolvedValue({ data: { session: null }, error: null });
  m.getUser.mockReset().mockResolvedValue({ data: { user: { id: "owner" } }, error: null });
  m.update.mockReset().mockResolvedValue({ error: null });
  m.subscribe.mockReset().mockImplementation((fn) => {
    listener = fn;
    return { data: { subscription: { unsubscribe: m.unsubscribe } } };
  });
  m.navigate.mockReset();
  m.error.mockReset();
});
describe("reset page distinguishes safe entry from recovery delivery", () => {
  it("stops checking without a session and offers working login/help paths", async () => {
    render(<Page />);
    await screen.findByText("이메일로 계정 복구");
    expect(screen.queryByText("재설정 링크를 확인하고 있어요...")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "회원 로그인" })).toHaveAttribute("href", "/login");
    expect(screen.getByRole("link", { name: "로그인 도움" })).toHaveAttribute("href", "/help");
    expect(screen.queryByRole("button", { name: /변경하기/ })).not.toBeInTheDocument();
    expect(m.update).not.toHaveBeenCalled();
  });
  it("renders a retryable connection error without promising a sent recovery link", async () => {
    m.getSession.mockRejectedValue(new Error("secret-detail"));
    render(<Page />);
    expect(await screen.findByRole("alert")).toHaveTextContent("로그인 상태를 확인하지 못했어요");
    expect(screen.queryByText(/secret-detail|새 재설정 링크를 다시/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "다시 확인" })).toBeEnabled();
  });
  it("preserves normal authenticated own-password access but clears input on account change", async () => {
    m.getSession.mockResolvedValue({ data: { session: { user: { id: "owner" } } }, error: null });
    render(<Page />);
    await screen.findByText("현재 로그인한 내 계정의 비밀번호를 변경해요.");
    fireEvent.change(screen.getByLabelText("새 비밀번호 (6자 이상)"), {
      target: { value: "synthetic-password" },
    });
    fireEvent.change(screen.getByLabelText("새 비밀번호 확인"), {
      target: { value: "synthetic-password" },
    });
    m.getUser.mockResolvedValue({ data: { user: { id: "new-owner" } }, error: null });
    act(() => listener("SIGNED_IN", { user: { id: "new-owner" } }));
    await waitFor(() => expect(screen.getByLabelText("새 비밀번호 (6자 이상)")).toHaveValue(""));
    expect(screen.getByLabelText("새 비밀번호 확인")).toHaveValue("");
    expect(m.update).not.toHaveBeenCalled();
  });
  it("does not submit a password after the current Auth identity stops matching", async () => {
    m.getSession.mockResolvedValue({ data: { session: { user: { id: "owner" } } }, error: null });
    render(<Page />);
    fireEvent.change(await screen.findByLabelText("새 비밀번호 (6자 이상)"), {
      target: { value: "synthetic-password" },
    });
    fireEvent.change(screen.getByLabelText("새 비밀번호 확인"), {
      target: { value: "synthetic-password" },
    });
    m.getUser.mockResolvedValue({ data: { user: { id: "new-owner" } }, error: null });
    fireEvent.click(screen.getByRole("button", { name: "비밀번호 변경하기" }));
    await screen.findByText("이메일로 계정 복구");
    expect(m.update).not.toHaveBeenCalled();
    expect(m.navigate).not.toHaveBeenCalled();
  });
});
