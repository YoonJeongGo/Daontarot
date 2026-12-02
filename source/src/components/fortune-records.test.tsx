import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useState, type ReactNode } from "react";
import type { FortuneRecord } from "@/lib/fortune";
const mocks = vi.hoisted(() => ({
  actor: "10000000-0000-4000-8000-000000000001" as string | null,
  authError: null as string | null,
  retryConnection: vi.fn(),
  list: vi.fn(),
  get: vi.fn(),
  save: vi.fn(),
  remove: vi.fn(),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({
  useBlocker: vi.fn(),
  Link: ({
    children,
    to,
    search,
  }: {
    children: ReactNode;
    to: string;
    search?: Record<string, string>;
  }) => <a href={to + (search ? "?" + new URLSearchParams(search) : "")}>{children}</a>,
}));
vi.mock("@/lib/auth", () => ({
  useAuth: () => ({
    user: mocks.actor ? { id: mocks.actor } : null,
    loading: false,
    error: mocks.authError,
    retryConnection: mocks.retryConnection,
  }),
}));
vi.mock("@/lib/fortune.functions", () => ({
  fortuneListFn: mocks.list,
  fortuneGetFn: mocks.get,
  fortuneSaveFn: mocks.save,
  fortuneDeleteFn: mocks.remove,
}));
vi.mock("@/components/site-header", () => ({ SiteHeader: () => null }));
vi.mock("@/components/site-footer", () => ({ SiteFooter: () => null }));
import { FortunePage } from "./fortune-records";
const record: FortuneRecord = {
  id: "30000000-0000-4000-8000-000000000001",
  kind: "daily",
  input: {
    label: "본인 입력",
    calendar: "solar",
    people: [{ birthDate: "2000-02-29", birthTime: null, sex: "unspecified" }],
    relationship: null,
    consent: true,
  },
  revision: 1,
  createdAt: "2026-10-29T00:00:00Z",
  updatedAt: "2026-10-29T00:00:00Z",
  resultStatus: "calculation_unavailable",
  result: null,
};
function Page({ selected }: { selected?: string }) {
  const [id, setId] = useState(selected);
  return <FortunePage kind="daily" recordId={id} onSelect={setId} />;
}
beforeEach(() => {
  mocks.authError = null;
  vi.clearAllMocks();
  mocks.actor = "10000000-0000-4000-8000-000000000001";
  mocks.list.mockImplementation(() => Promise.resolve({ actorId: mocks.actor, items: [] }));
  mocks.get.mockImplementation(() => Promise.resolve({ actorId: mocks.actor, record }));
  mocks.save.mockImplementation(() =>
    Promise.resolve({ actorId: mocks.actor, record, duplicate: false }),
  );
  mocks.remove.mockImplementation(() =>
    Promise.resolve({ actorId: mocks.actor, id: record.id, deleted: true, duplicate: false }),
  );
});
describe("personal fortune record UI boundaries", () => {
  it.each(["daily", "compatibility"] as const)(
    "retries identity before opening the requested %s record and keeps its login destination",
    (kind) => {
      mocks.authError = "계정 연결 실패";
      const view = render(<FortunePage kind={kind} recordId={record.id} onSelect={vi.fn()} />);
      fireEvent.click(screen.getByRole("button", { name: "로그인 연결 다시 확인" }));
      expect(mocks.retryConnection).toHaveBeenCalledOnce();
      expect(mocks.get).not.toHaveBeenCalled();
      mocks.actor = null;
      mocks.authError = null;
      view.rerender(<FortunePage kind={kind} recordId={record.id} onSelect={vi.fn()} />);
      expect(screen.getByRole("link", { name: "로그인" }).getAttribute("href")).toContain(
        record.id,
      );
    },
  );
  it.each(["daily", "compatibility"] as const)(
    "preserves the private %s record destination across login without loading its content anonymously",
    async (kind) => {
      mocks.actor = null;
      render(<FortunePage kind={kind} recordId={record.id} onSelect={vi.fn()} />);
      const href = screen.getByRole("link", { name: "로그인" }).getAttribute("href")!;
      expect(new URL(href, "https://local.invalid").searchParams.get("redirectTo")).toBe(
        `${kind === "daily" ? "/fortune" : "/compatibility"}?recordId=${record.id}`,
      );
      expect(mocks.get).not.toHaveBeenCalled();
      expect(screen.queryByTestId("fortune-record-detail")).toBeNull();
    },
  );
  it("retains failed input and idempotent request, then displays actual saved input with no analysis", async () => {
    mocks.save.mockRejectedValueOnce(new Error("저장 연결이 끊겼어요."));
    render(<Page />);
    fireEvent.change(screen.getByLabelText("기록 이름 (선택)"), { target: { value: "본인 입력" } });
    fireEvent.change(screen.getByLabelText("본인 생년월일 (양력)"), {
      target: { value: "2000-02-29" },
    });
    fireEvent.click(screen.getByLabelText("입력 정보를 내 기록으로 저장하는 데 동의해요."));
    fireEvent.click(screen.getByRole("button", { name: "입력 저장" }));
    await screen.findByText("저장 여부를 확인하지 못했어요. 같은 요청으로 다시 확인해주세요.");
    expect(screen.getByLabelText("본인 생년월일 (양력)")).toHaveValue("2000-02-29");
    expect(screen.getByLabelText("본인 생년월일 (양력)")).toBeDisabled();
    expect(mocks.save.mock.calls[0][0].data.input.people[0].birthTime).toBeNull();
    const requestId = mocks.save.mock.calls[0][0].data.requestId;
    fireEvent.click(screen.getByRole("button", { name: "같은 요청 다시 확인" }));
    await screen.findByTestId("fortune-record-detail");
    expect(mocks.save.mock.calls[1][0].data.requestId).toBe(requestId);
    expect(mocks.save.mock.calls[1][0].data.expectedActorId).toBe(mocks.actor);
    expect(screen.getByText("양력 2000-02-29")).toBeVisible();
    expect(screen.getByText("해석 없음", { exact: true })).toBeVisible();
    expect(JSON.stringify(localStorage)).not.toContain("2000-02-29");
    expect(JSON.stringify(sessionStorage)).not.toContain("2000-02-29");
  });
  it("does not invent noon when a user chooses known birth time", async () => {
    render(<Page />);
    expect(screen.queryByLabelText("본인 출생시각", { exact: true })).toBeNull();
    fireEvent.click(screen.getByLabelText("본인 출생시각 모름"));
    expect(screen.getByLabelText("본인 출생시각", { exact: true })).toHaveValue("");
    fireEvent.click(screen.getByLabelText("본인 출생시각 모름"));
    expect(screen.queryByLabelText("본인 출생시각", { exact: true })).toBeNull();
  });
  it("keeps a record after failed delete and only removes it after server confirmation", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    mocks.remove.mockRejectedValueOnce(
      new Error("다른 변경이 먼저 저장됐어요. 기록을 다시 열어주세요."),
    );
    render(<Page selected={record.id} />);
    await screen.findByTestId("fortune-record-detail");
    fireEvent.click(screen.getByRole("button", { name: "기록 삭제" }));
    await screen.findByText("다른 변경이 먼저 저장됐어요. 기록을 다시 열어주세요.");
    expect(screen.getByTestId("fortune-record-detail")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "기록 삭제" }));
    await waitFor(() => expect(screen.queryByTestId("fortune-record-detail")).toBeNull());
    expect(screen.getByTestId("fortune-form")).toBeInTheDocument();
    confirm.mockRestore();
  });
  it("distinguishes origin, record list, and the guest's private login destination", () => {
    mocks.actor = null;
    const view = render(
      <FortunePage kind="daily" recordId={record.id} from="home" onSelect={vi.fn()} />,
    );
    expect(screen.getByRole("link", { name: "홈으로 돌아가기" })).toHaveAttribute("href", "/");
    const login = screen.getByRole("link", { name: "로그인" }).getAttribute("href")!;
    expect(new URL(login, "http://localhost").searchParams.get("redirectTo")).toBe(
      `/fortune?recordId=${record.id}&from=home`,
    );
    expect(mocks.list).not.toHaveBeenCalled();
    view.rerender(<FortunePage kind="daily" from="mypage" onSelect={vi.fn()} />);
    expect(screen.getByRole("link", { name: "마이페이지로 돌아가기" })).toHaveAttribute(
      "href",
      "/mypage",
    );
  });
  it("retries an unacknowledged delete with the same request and revision", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    try {
      mocks.remove.mockRejectedValueOnce(new TypeError("Disconnected"));
      render(<Page selected={record.id} />);
      await screen.findByTestId("fortune-record-detail");
      fireEvent.click(screen.getByRole("button", { name: "기록 삭제" }));
      const retry = await screen.findByRole("button", { name: "같은 요청 다시 확인" });
      expect(screen.getByRole("button", { name: "입력 수정" })).toBeDisabled();
      fireEvent.click(retry);
      await screen.findByTestId("fortune-form");
      expect(mocks.remove.mock.calls[1][0].data).toEqual(mocks.remove.mock.calls[0][0].data);
      expect(confirm).toHaveBeenCalledTimes(1);
    } finally {
      confirm.mockRestore();
    }
  });
  it("does not issue a second save when the list refresh after success fails", async () => {
    mocks.list
      .mockResolvedValueOnce({ actorId: mocks.actor, items: [] })
      .mockRejectedValueOnce(new TypeError("Disconnected"));
    render(<Page />);
    fireEvent.change(screen.getByLabelText("본인 생년월일 (양력)"), {
      target: { value: "2000-02-29" },
    });
    fireEvent.click(screen.getByLabelText("입력 정보를 내 기록으로 저장하는 데 동의해요."));
    fireEvent.click(screen.getByRole("button", { name: "입력 저장" }));
    await screen.findByTestId("fortune-record-detail");
    await screen.findByText("정보를 불러오지 못했습니다. 잠시 후 다시 시도해주세요.");
    fireEvent.click(screen.getByRole("button", { name: "새로고침" }));
    await screen.findByText("저장한 기록이 없어요.");
    expect(mocks.save).toHaveBeenCalledTimes(1);
  });
  it("does not show delayed old-account birth data after switching accounts", async () => {
    const previousActor = mocks.actor;
    let late!: (result: unknown) => void;
    mocks.get.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          late = resolve;
        }),
    );
    const view = render(<Page selected={record.id} />);
    await waitFor(() => expect(mocks.get).toHaveBeenCalledTimes(1));
    mocks.actor = "10000000-0000-4000-8000-000000000002";
    mocks.get.mockRejectedValue(new Error("이 기록을 열 수 없어요."));
    view.rerender(<Page selected={record.id} />);
    await screen.findByText("이 기록을 열 수 없어요.");
    await act(async () => late({ actorId: previousActor, record }));
    expect(screen.queryByText("양력 2000-02-29")).toBeNull();
    expect(screen.queryByTestId("fortune-record-detail")).toBeNull();
  });
});
