import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
const m = vi.hoisted(() => ({
  signIn: vi.fn(),
  getUser: vi.fn(),
  destination: vi.fn(),
  navigate: vi.fn(),
  success: vi.fn(),
  user: null as { id: string } | null,
  loading: false,
  error: null as string | null,
  retryConnection: vi.fn(),
}));
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => m.navigate,
  useRouter: () => ({
    options: {
      parseSearch: (search: string) =>
        Object.fromEntries(
          [...new URLSearchParams(search)].map(([key, value]) => {
            try {
              return [key, JSON.parse(value)];
            } catch {
              return [key, value];
            }
          }),
        ),
    },
  }),
}));
vi.mock("./site-header", () => ({ SiteHeader: () => null }));
vi.mock("./site-footer", () => ({ SiteFooter: () => null }));
vi.mock("@/lib/auth", () => ({
  useAuth: () => ({
    signIn: m.signIn,
    user: m.user,
    loading: m.loading,
    error: m.error,
    retryConnection: m.retryConnection,
  }),
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { auth: { getUser: m.getUser } } }));
vi.mock("@/lib/staff-login.functions", () => ({
  staffLoginDestinationFn: (...args: unknown[]) => m.destination(...args),
}));
vi.mock("@/lib/toast-dedupe", () => ({
  toast: { success: (message: string) => m.success(message) },
}));
import { StaffLoginPage } from "./staff-login";
const id = "11111111-1111-4111-8111-111111111111";
beforeEach(() => {
  m.user = null;
  m.loading = false;
  m.error = null;
  m.retryConnection.mockClear();
  window.history.replaceState({}, "", "/staff-login");
  m.signIn.mockReset().mockResolvedValue({ error: null });
  m.getUser.mockReset().mockResolvedValue({ data: { user: { id } }, error: null });
  m.destination.mockReset().mockResolvedValue({ actorId: id, destination: "/mypage" });
  m.navigate.mockReset();
  m.success.mockReset();
});
function fill() {
  fireEvent.change(screen.getByLabelText("아이디"), {
    target: { value: "synthetic@example.invalid" },
  });
  fireEvent.change(screen.getByLabelText("비밀번호"), {
    target: { value: "synthetic-test-password" },
  });
}
describe("staff password login and role return", () => {
  it("rechecks an unavailable authentication connection without submitting staff credentials", () => {
    m.error = "로그인 연결을 확인하지 못했습니다.";
    render(<StaffLoginPage />);
    expect(screen.getByLabelText("비밀번호")).toBeDisabled();
    expect(screen.getByRole("button", { name: "로그인" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "로그인 연결 다시 확인" }));
    expect(m.retryConnection).toHaveBeenCalledOnce();
    expect(m.signIn).not.toHaveBeenCalled();
  });
  it("preserves typed return filters through the router search parser", async () => {
    m.destination.mockResolvedValue({ actorId: id, destination: "/trial-deals?page=2" });
    render(<StaffLoginPage />);
    fill();
    fireEvent.click(screen.getByRole("button", { name: "로그인" }));
    await waitFor(() =>
      expect(m.navigate).toHaveBeenCalledWith({
        to: "/trial-deals",
        search: { page: 2 },
        replace: true,
      }),
    );
  });
  it("passes the return request to verified server logic and displays a neutral success", async () => {
    window.history.replaceState({}, "", "/staff-login?redirectTo=%2Fsupport");
    m.destination.mockResolvedValue({ actorId: id, destination: "/support" });
    render(<StaffLoginPage />);
    fill();
    fireEvent.click(screen.getByRole("button", { name: "로그인" }));
    await waitFor(() =>
      expect(m.navigate).toHaveBeenCalledWith({ to: "/support", search: {}, replace: true }),
    );
    expect(m.destination).toHaveBeenCalledWith({ data: { redirectTo: "/support" } });
    expect(m.success).toHaveBeenCalledWith("로그인했습니다");
    expect(screen.getByLabelText("비밀번호")).toHaveValue("");
    expect(screen.getByRole("link", { name: "로그인 도움" })).toHaveAttribute("href", "/help");
  });
  it("keeps a failed sign-in on the form, clears password and focuses a safe error", async () => {
    m.signIn.mockResolvedValue({ error: "sensitive backend detail" });
    render(<StaffLoginPage />);
    fill();
    fireEvent.click(screen.getByRole("button", { name: "로그인" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("아이디 또는 비밀번호를 확인");
    expect(screen.getByRole("alert")).toHaveFocus();
    expect(screen.getByLabelText("비밀번호")).toHaveValue("");
    expect(m.destination).not.toHaveBeenCalled();
    expect(m.navigate).not.toHaveBeenCalled();
  });
  it("retries a role lookup without issuing a second password login", async () => {
    m.destination.mockRejectedValueOnce(new Error("unavailable"));
    render(<StaffLoginPage />);
    fill();
    fireEvent.click(screen.getByRole("button", { name: "로그인" }));
    fireEvent.click(await screen.findByRole("button", { name: "다시 확인" }));
    await waitFor(() => expect(m.navigate).toHaveBeenCalled());
    expect(m.signIn).toHaveBeenCalledTimes(1);
    expect(m.destination).toHaveBeenCalledTimes(2);
  });
  it("rejects an account switch while destination verification is pending", async () => {
    m.getUser
      .mockResolvedValueOnce({ data: { user: { id } }, error: null })
      .mockResolvedValue({ data: { user: { id: "new-account" } }, error: null });
    render(<StaffLoginPage />);
    fill();
    fireEvent.click(screen.getByRole("button", { name: "로그인" }));
    await screen.findByRole("alert");
    expect(m.navigate).not.toHaveBeenCalled();
    expect(m.success).not.toHaveBeenCalled();
  });
  it("blocks duplicate submits and Auth initialization without adding privileges", async () => {
    let finish!: (value: { error: null }) => void;
    m.signIn.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const view = render(<StaffLoginPage />);
    fill();
    const form = screen.getByLabelText("비밀번호").closest("form")!;
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(m.signIn).toHaveBeenCalledTimes(1);
    finish({ error: null });
    await waitFor(() => expect(m.navigate).toHaveBeenCalledTimes(1));
    view.unmount();
    m.loading = true;
    render(<StaffLoginPage />);
    expect(screen.getByRole("button", { name: "로그인" })).toBeDisabled();
  });
});
