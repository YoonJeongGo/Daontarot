import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ session: vi.fn(), fetch: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { auth: { getSession: mocks.session } },
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children }: React.PropsWithChildren<{ to: string }>) => <a href={to}>{children}</a>,
}));
import { RecoveryCompletion, RecoveryRequest } from "./recovery-request";
const json = (data: unknown) => ({ ok: true, json: async () => data });
beforeEach(() => {
  mocks.session.mockReset().mockResolvedValue({ data: { session: null }, error: null });
  mocks.fetch.mockReset().mockResolvedValue(json({ enabled: true }));
  vi.stubGlobal("fetch", mocks.fetch);
});
describe("email recovery request and isolated completion forms", () => {
  it.each([
    ["retry", "복구 요청을 이어갈 수 없어요. 다시 요청해 주세요."],
    ["uncertain", "변경 결과를 확인하지 못했어요. 로그인으로 새 비밀번호를 확인해 주세요."],
  ])("does not offer another password write for %s durable state", async (status, message) => {
    mocks.fetch.mockResolvedValueOnce(json({ status }));
    render(
      <RecoveryCompletion
        requestId="10000000-0000-4000-8000-000000000001"
        accountPresent={false}
      />,
    );
    await screen.findByText(message);
    expect(screen.queryByRole("button", { name: "비밀번호 변경" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "복구 다시 요청" })).toHaveAttribute(
      "href",
      "/reset-password",
    );
    expect(mocks.session).not.toHaveBeenCalled();
  });
  it("shows disabled delivery honestly and makes no request even if a form is submitted", async () => {
    mocks.fetch.mockResolvedValueOnce(json({ enabled: false }));
    render(<RecoveryRequest />);
    await screen.findByText(/현재 이메일 복구를 이용할 수 없어요/);
    expect(screen.getByRole("button", { name: "복구 안내 요청" })).toBeDisabled();
    fireEvent.submit(screen.getByRole("form"));
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    expect(mocks.session).not.toHaveBeenCalled();
  });
  it("validates input and submits one generic request without account lookup or sent-mail claim", async () => {
    render(<RecoveryRequest />);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "복구 안내 요청" })).toBeEnabled(),
    );
    fireEvent.submit(screen.getByRole("form"));
    await screen.findByText("이메일과 요청 내용을 확인해 주세요.");
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    fireEvent.change(screen.getByLabelText("이메일"), {
      target: { value: "unknown@example.invalid" },
    });
    mocks.fetch.mockResolvedValueOnce(json({ status: "accepted" }));
    fireEvent.submit(screen.getByRole("form"));
    fireEvent.submit(screen.getByRole("form"));
    await screen.findByText(/요청을 접수했어요/);
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
    const body = JSON.parse(mocks.fetch.mock.calls[1][1].body);
    expect(Object.keys(body).sort()).toEqual(["email", "requestId"]);
    expect(screen.getByRole("status")).toHaveTextContent("전달 여부는 확인되지 않았어요");
  });
  it("blocks a request if a current account appears and discards a delayed response after unmount", async () => {
    const view = render(<RecoveryRequest />);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "복구 안내 요청" })).toBeEnabled(),
    );
    fireEvent.change(screen.getByLabelText("이메일"), {
      target: { value: "synthetic@example.invalid" },
    });
    mocks.session.mockResolvedValueOnce({
      data: { session: { user: { id: "new-owner" } } },
      error: null,
    });
    fireEvent.submit(screen.getByRole("form"));
    await screen.findByText(/복구 요청에 연결하지 못했어요/);
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    let finish!: (data: unknown) => void;
    mocks.fetch.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    fireEvent.submit(screen.getByRole("form"));
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledTimes(2));
    view.unmount();
    await act(async () => finish(json({ status: "accepted" })));
  });
  it("uses the browser-bound server recovery grant without installing a session or storing a password", async () => {
    mocks.fetch
      .mockResolvedValueOnce(json({ status: "ready" }))
      .mockResolvedValueOnce(json({ status: "changed" }));
    const storage = vi.spyOn(Storage.prototype, "setItem");
    render(
      <RecoveryCompletion
        requestId="10000000-0000-4000-8000-000000000001"
        accountPresent={false}
      />,
    );
    fireEvent.change(await screen.findByLabelText("새 비밀번호 (6자 이상)"), {
      target: { value: "synthetic-password" },
    });
    fireEvent.change(screen.getByLabelText("새 비밀번호 확인"), {
      target: { value: "synthetic-password" },
    });
    fireEvent.submit(screen.getByRole("form"));
    await screen.findByText("비밀번호를 변경했어요. 새 비밀번호로 로그인해 주세요.");
    expect(screen.queryByLabelText("새 비밀번호 (6자 이상)")).not.toBeInTheDocument();
    expect(storage).not.toHaveBeenCalled();
    expect(window.location.href).not.toContain("synthetic-password");
    storage.mockRestore();
  });
  it("does not reveal or use a recovery grant while a different account is signed in", () => {
    render(<RecoveryCompletion requestId="10000000-0000-4000-8000-000000000001" accountPresent />);
    expect(screen.getByRole("alert")).toHaveTextContent("현재 로그인한 계정은 변경하지 않았어요");
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(screen.queryByRole("form")).not.toBeInTheDocument();
  });
  it.each(["network", "response-body", "server-error"])(
    "keeps an unknown password-write result distinct from invalid on %s",
    async (failure) => {
      mocks.fetch.mockResolvedValueOnce(json({ status: "ready" }));
      if (failure === "network") mocks.fetch.mockRejectedValueOnce(new TypeError("Response lost"));
      else if (failure === "response-body")
        mocks.fetch.mockResolvedValueOnce({
          ok: true,
          json: async () => {
            throw new SyntaxError("Incomplete response");
          },
        });
      else
        mocks.fetch.mockResolvedValueOnce({ ok: false, json: async () => ({ status: "failed" }) });
      render(
        <RecoveryCompletion
          requestId="10000000-0000-4000-8000-000000000001"
          accountPresent={false}
        />,
      );
      fireEvent.change(await screen.findByLabelText("새 비밀번호 (6자 이상)"), {
        target: { value: "synthetic-password" },
      });
      fireEvent.change(screen.getByLabelText("새 비밀번호 확인"), {
        target: { value: "synthetic-password" },
      });
      fireEvent.submit(screen.getByRole("form"));
      await screen.findByText(
        "변경 결과를 확인하지 못했어요. 로그인으로 새 비밀번호를 확인해 주세요.",
      );
      expect(screen.queryByRole("form")).not.toBeInTheDocument();
      expect(screen.queryByText(/비밀번호를 변경했어요/)).not.toBeInTheDocument();
      expect(mocks.fetch.mock.calls.filter((args) => args[1]?.method === "POST")).toHaveLength(1);
    },
  );
  it("does not claim a password write was attempted when session checking failed first", async () => {
    mocks.fetch.mockResolvedValueOnce(json({ status: "ready" }));
    mocks.session.mockRejectedValueOnce(new Error("Session check unavailable"));
    render(
      <RecoveryCompletion
        requestId="10000000-0000-4000-8000-000000000001"
        accountPresent={false}
      />,
    );
    fireEvent.change(await screen.findByLabelText("새 비밀번호 (6자 이상)"), {
      target: { value: "synthetic-password" },
    });
    fireEvent.change(screen.getByLabelText("새 비밀번호 확인"), {
      target: { value: "synthetic-password" },
    });
    fireEvent.submit(screen.getByRole("form"));
    await screen.findByText("로그인 상태를 확인하지 못했어요. 다시 확인해 주세요.");
    expect(mocks.fetch.mock.calls.filter((args) => args[1]?.method === "POST")).toHaveLength(0);
    expect(
      screen.queryByText("변경 결과를 확인하지 못했어요. 로그인으로 새 비밀번호를 확인해 주세요."),
    ).not.toBeInTheDocument();
  });
});
