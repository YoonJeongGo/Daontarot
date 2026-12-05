import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EmailLoginForm } from "./email-login-form";
const auth = vi.hoisted(() => ({ signIn: vi.fn(), loading: false, error: null as string | null }));
vi.mock("@/lib/auth", () => ({ useAuth: () => auth }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children, ...props }: { to: string; children: React.ReactNode }) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
}));
beforeEach(() => {
  auth.loading = false;
  auth.error = null;
  auth.signIn.mockReset().mockResolvedValue({ error: null });
});
const fill = () => {
  fireEvent.change(screen.getByLabelText("이메일", { exact: true }), {
    target: { value: "  synthetic@example.invalid  " },
  });
  if (screen.queryByRole("button", { name: "다음" }))
    fireEvent.click(screen.getByRole("button", { name: "다음" }));
  fireEvent.change(screen.getByLabelText("비밀번호", { exact: true }), {
    target: { value: "fixture-password-only" },
  });
};
describe("public existing email login", () => {
  it("opens the existing reset path without passing an email or starting authentication", () => {
    render(<EmailLoginForm onCancel={vi.fn()} />);
    fill();
    expect(screen.getByRole("link", { name: "비밀번호 재설정" })).toHaveAttribute(
      "href",
      "/reset-password",
    );
    expect(auth.signIn).not.toHaveBeenCalled();
  });
  it("email Next performs syntax-only validation and focuses password for any valid address", () => {
    render(<EmailLoginForm onCancel={vi.fn()} />);
    expect(screen.queryByLabelText("비밀번호", { exact: true })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("이메일", { exact: true }), {
      target: { value: "unknown@example.invalid" },
    });
    fireEvent.submit(screen.getByRole("form", { name: "이메일 로그인" }));
    expect(auth.signIn).not.toHaveBeenCalled();
    expect(screen.getByLabelText("비밀번호", { exact: true })).toHaveFocus();
    fireEvent.change(screen.getByLabelText("비밀번호", { exact: true }), {
      target: { value: "discard-me" },
    });
    fireEvent.click(screen.getByRole("button", { name: "이전 · 이메일 수정" }));
    expect(screen.getByLabelText("이메일", { exact: true })).toHaveFocus();
    fireEvent.submit(screen.getByRole("form", { name: "이메일 로그인" }));
    expect(screen.getByLabelText("비밀번호", { exact: true })).toHaveValue("");
  });
  it("unmount cancels the actual request signal and late errors do not touch a reopened form", async () => {
    let finish!: (v: { error: string }) => void;
    auth.signIn.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const view = render(<EmailLoginForm onCancel={vi.fn()} />);
    fill();
    fireEvent.submit(screen.getByRole("form", { name: "이메일 로그인" }));
    const signal = auth.signIn.mock.calls[0][2] as AbortSignal;
    view.unmount();
    expect(signal.aborted).toBe(true);
    render(<EmailLoginForm onCancel={vi.fn()} />);
    await act(async () => finish({ error: "late-private-error" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "다음" })).toBeEnabled();
  });
  it("cancel during a pending request unlocks the parent immediately", async () => {
    let finish!: (v: { error: null }) => void;
    auth.signIn.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const pending = vi.fn(),
      cancel = vi.fn();
    render(<EmailLoginForm onCancel={cancel} onPendingChange={pending} />);
    fill();
    fireEvent.submit(screen.getByRole("form", { name: "이메일 로그인" }));
    fireEvent.click(screen.getByRole("button", { name: "취소" }));
    expect(pending).toHaveBeenLastCalledWith(false);
    expect(cancel).toHaveBeenCalledOnce();
    expect(auth.signIn.mock.calls[0][2].aborted).toBe(true);
    await act(async () => finish({ error: null }));
  });
  it("uses existing Auth without granting any role or storing credentials", async () => {
    const storage = vi.spyOn(Storage.prototype, "setItem");
    render(<EmailLoginForm onCancel={vi.fn()} />);
    fill();
    fireEvent.submit(screen.getByRole("form", { name: "이메일 로그인" }));
    await waitFor(() =>
      expect(auth.signIn).toHaveBeenCalledWith(
        "synthetic@example.invalid",
        "fixture-password-only",
        expect.any(AbortSignal),
      ),
    );
    expect(storage).not.toHaveBeenCalled();
    storage.mockRestore();
  });
  it("retains the address, clears the password and focuses a generic failed-login message", async () => {
    auth.signIn.mockResolvedValue({ error: "internal account detail must not render" });
    render(<EmailLoginForm onCancel={vi.fn()} />);
    fill();
    fireEvent.submit(screen.getByRole("form", { name: "이메일 로그인" }));
    const error = await screen.findByRole("alert");
    await waitFor(() => expect(error).toHaveFocus());
    expect(error).not.toHaveTextContent("internal account");
    expect(screen.getByLabelText("비밀번호", { exact: true })).toHaveValue("");
    expect(screen.getByLabelText("이메일", { exact: true })).toHaveValue(
      "synthetic@example.invalid",
    );
    fill();
    fireEvent.submit(screen.getByRole("form", { name: "이메일 로그인" }));
    await waitFor(() => expect(auth.signIn).toHaveBeenCalledTimes(2));
  });
  it("rejects malformed inputs before Auth and prevents duplicate pending requests", async () => {
    let complete!: (value: { error: null }) => void;
    auth.signIn.mockImplementation(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );
    render(<EmailLoginForm onCancel={vi.fn()} />);
    fireEvent.submit(screen.getByRole("form", { name: "이메일 로그인" }));
    expect(auth.signIn).not.toHaveBeenCalled();
    fill();
    fireEvent.submit(screen.getByRole("form", { name: "이메일 로그인" }));
    fireEvent.submit(screen.getByRole("form", { name: "이메일 로그인" }));
    expect(auth.signIn).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "취소" })).toBeEnabled();
    await act(async () => complete({ error: null }));
  });
  it("distinguishes a network failure and leaves retry available", async () => {
    auth.signIn.mockRejectedValue(new Error("private provider failure"));
    render(<EmailLoginForm onCancel={vi.fn()} />);
    fill();
    fireEvent.submit(screen.getByRole("form", { name: "이메일 로그인" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("연결하지 못했어요");
    expect(screen.getByRole("button", { name: "이메일 로그인" })).toBeEnabled();
  });
  it("does not submit during restoration or unavailable Auth", () => {
    auth.loading = true;
    const { rerender } = render(<EmailLoginForm onCancel={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("이메일", { exact: true }), {
      target: { value: "synthetic@example.invalid" },
    });
    fireEvent.submit(screen.getByRole("form", { name: "이메일 로그인" }));
    expect(auth.signIn).not.toHaveBeenCalled();
    auth.loading = false;
    auth.error = "연결할 수 없어요";
    rerender(<EmailLoginForm onCancel={vi.fn()} />);
    fireEvent.submit(screen.getByRole("form", { name: "이메일 로그인" }));
    expect(auth.signIn).not.toHaveBeenCalled();
  });
  it("cancel does not request account recovery or send mail", () => {
    const cancel = vi.fn();
    render(<EmailLoginForm onCancel={cancel} />);
    fireEvent.click(screen.getByRole("button", { name: "취소" }));
    expect(cancel).toHaveBeenCalledOnce();
    expect(auth.signIn).not.toHaveBeenCalled();
    expect(screen.getByRole("link", { name: "로그인 도움말" })).toHaveAttribute("href", "/support");
  });
});
