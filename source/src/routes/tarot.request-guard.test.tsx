import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ComponentType } from "react";

const mocks = vi.hoisted(() => ({
  user: { id: "synthetic-a" } as { id: string } | null,
  generate: vi.fn(),
  session: vi.fn(),
  errorToast: vi.fn(),
}));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => ({ options }),
  Link: ({
    children,
    to,
    search,
  }: {
    children: React.ReactNode;
    to: string;
    search?: Record<string, string>;
  }) => <a href={to + (search ? "?" + new URLSearchParams(search) : "")}>{children}</a>,
}));
vi.mock("@/lib/auth", () => ({ useAuth: () => ({ user: mocks.user, loading: false }) }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { auth: { getSession: mocks.session } },
}));
vi.mock("@/lib/tarot-reading.functions", () => ({ generateTarotReading: mocks.generate }));
vi.mock("@/lib/toast-dedupe", () => ({ toast: { error: mocks.errorToast } }));
vi.mock("@/components/site-header", () => ({ SiteHeader: () => null }));
vi.mock("@/components/site-footer", () => ({ SiteFooter: () => null }));
let Page: ComponentType;
beforeEach(async () => {
  vi.useFakeTimers();
  mocks.user = { id: "synthetic-a" };
  mocks.session.mockResolvedValue({
    data: { session: { access_token: "synthetic-token", user: { id: "synthetic-a" } } },
  });
  const module = await import("./tarot");
  Page = (module.Route as unknown as { options: { component: ComponentType } }).options.component;
});

function enterQuestion() {
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "합성 질문을 해볼까요" } });
  return screen.getByRole("button", { name: "카드 뽑기" });
}
describe("AI tarot client request identity", () => {
  it("labels the question and returns guests to tarot before asking them to type", () => {
    mocks.user = null;
    render(<Page />);
    expect(screen.getByRole("textbox", { name: "당신의 질문" })).toBeDisabled();
    const login = screen.getByRole("link", { name: "로그인" });
    expect(
      new URL(login.getAttribute("href")!, "http://localhost").searchParams.get("redirectTo"),
    ).toBe("/tarot");
    expect(mocks.generate).not.toHaveBeenCalled();
  });
  it("blocks rapid starts and disables a new draw until the current request finishes", async () => {
    let finish: (value: { interpretation: string }) => void = () => {};
    mocks.generate.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    render(<Page />);
    const button = enterQuestion();
    await act(async () => {
      button.click();
      button.click();
      button.click();
    });
    expect(mocks.generate).toHaveBeenCalledTimes(1);
    expect(mocks.generate.mock.calls[0][0].data.requestId).toMatch(/^[a-f0-9-]{36}$/);
    await act(async () => {
      vi.advanceTimersByTime(1600);
    });
    expect(screen.getByRole("button", { name: "다시 뽑기" })).toBeDisabled();
    await act(async () => {
      finish({ interpretation: "합성 해석" });
    });
    expect(screen.getByRole("button", { name: "다시 뽑기" })).toBeEnabled();
  });

  it("reuses the same request ID, question and cards when checking a failed result", async () => {
    mocks.generate
      .mockRejectedValueOnce(new Error("합성 저장 확인 실패"))
      .mockResolvedValueOnce({ interpretation: "합성 해석" });
    render(<Page />);
    await act(async () => {
      enterQuestion().click();
    });
    const first = mocks.generate.mock.calls[0][0].data;
    await act(async () => {
      vi.advanceTimersByTime(1600);
    });
    expect(screen.getByRole("alert")).toHaveTextContent("합성 저장 확인 실패");
    await act(async () => {
      screen.getByRole("button", { name: "같은 요청 결과 확인" }).click();
    });
    expect(mocks.generate).toHaveBeenCalledTimes(2);
    expect(mocks.generate.mock.calls[1][0].data).toEqual(first);
  });

  it("clears an old user's question and ignores their late response after an account change", async () => {
    let finish: (value: { interpretation: string }) => void = () => {};
    mocks.generate.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const view = render(<Page />);
    await act(async () => {
      enterQuestion().click();
    });
    mocks.user = { id: "synthetic-b" };
    view.rerender(<Page />);
    expect(screen.getByRole("textbox")).toHaveValue("");
    await act(async () => {
      finish({ interpretation: "old-user-private-reading" });
      vi.advanceTimersByTime(1600);
    });
    expect(screen.queryByText("old-user-private-reading")).not.toBeInTheDocument();
    expect(screen.getByRole("textbox")).toHaveValue("");
  });

  it("does not submit the previous user's question with a newly switched session token", async () => {
    mocks.session.mockResolvedValue({
      data: { session: { access_token: "synthetic-b-token", user: { id: "synthetic-b" } } },
    });
    render(<Page />);
    await act(async () => {
      enterQuestion().click();
    });
    expect(mocks.generate).not.toHaveBeenCalled();
    expect(mocks.errorToast).toHaveBeenCalledWith(expect.stringContaining("로그인 계정이 변경"));
  });

  it("lets a new account start while the old response is pending without unlocking the new draw", async () => {
    let finishOld!: (value: { interpretation: string }) => void;
    mocks.generate
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finishOld = resolve;
        }),
      )
      .mockReturnValueOnce(new Promise(() => {}));
    const view = render(<Page />);
    await act(async () => {
      enterQuestion().click();
    });
    mocks.user = { id: "synthetic-b" };
    mocks.session.mockResolvedValue({
      data: { session: { access_token: "synthetic-b-token", user: mocks.user } },
    });
    view.rerender(<Page />);
    await act(async () => {
      enterQuestion().click();
    });
    expect(mocks.generate).toHaveBeenCalledTimes(2);
    await act(async () => {
      finishOld({ interpretation: "old-user-only" });
      vi.advanceTimersByTime(1600);
    });
    expect(screen.getByRole("button", { name: "다시 뽑기" })).toBeDisabled();
    expect(screen.queryByText("old-user-only")).not.toBeInTheDocument();
  });

  it("does not invoke AI when the caller has no current session", async () => {
    mocks.session.mockResolvedValue({ data: { session: null } });
    render(<Page />);
    await act(async () => {
      enterQuestion().click();
    });
    expect(mocks.generate).not.toHaveBeenCalled();
    expect(mocks.errorToast).toHaveBeenCalledWith(expect.stringContaining("세션이 만료"));
  });
});
