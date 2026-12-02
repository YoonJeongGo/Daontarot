import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  remove: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (f: unknown) => f }));
vi.mock("@/lib/tarot-history.functions", () => ({
  listTarotHistoryFn: mocks.list,
  deleteTarotHistoryFn: mocks.remove,
}));
vi.mock("@/lib/toast-dedupe", () => ({ toast: { success: mocks.success, error: mocks.error } }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}));
import { TarotHistory } from "./tarot-history";
const item = (n = 1) => ({
  id: `60000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  question: `질문${n}`,
  cards: [],
  interpretation: "합성 해석",
  created_at: "2026-01-01T00:00:00Z",
});
const page = (items = [item()], next: null | { time: string; id: string } = null) => ({
  items,
  next,
  total: items.length,
  snapshot: "2026-10-01T00:00:00Z",
});
beforeEach(() => {
  vi.clearAllMocks();
  mocks.list.mockResolvedValue(page());
  mocks.remove.mockResolvedValue({ id: item().id, deleted: true });
});
describe("history UI", () => {
  it("pages with the server cursor and preserves the snapshot while returning to the first page", async () => {
    const next = { time: item().created_at, id: item().id };
    mocks.list.mockImplementation(async ({ data }: { data: { cursor: unknown } }) =>
      data.cursor ? page([item(2)]) : page([item(1)], next),
    );
    render(<TarotHistory userId="A" />);
    await screen.findByText("질문1");
    fireEvent.click(screen.getByRole("button", { name: "다음" }));
    expect(await screen.findByText("질문2")).toBeInTheDocument();
    expect(mocks.list).toHaveBeenLastCalledWith({
      data: { cursor: next, snapshot: "2026-10-01T00:00:00Z" },
    });
    fireEvent.click(screen.getByRole("button", { name: "이전" }));
    expect(await screen.findByText("질문1")).toBeInTheDocument();
    expect(mocks.list).toHaveBeenLastCalledWith({
      data: { cursor: null, snapshot: "2026-10-01T00:00:00Z" },
    });
  });
  it("shows an error and retries instead of treating errors as an empty history", async () => {
    mocks.list.mockRejectedValueOnce(new Error("offline"));
    render(<TarotHistory userId="A" />);
    fireEvent.click(await screen.findByRole("button", { name: "다시 시도" }));
    expect(await screen.findByText("질문1")).toBeInTheDocument();
  });
  it("does not display a previous account's delayed response", async () => {
    let resolve!: (p: ReturnType<typeof page>) => void;
    mocks.list.mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    );
    const view = render(<TarotHistory userId="A" />);
    mocks.list.mockResolvedValue(page([item(2)]));
    view.rerender(<TarotHistory userId="B" />);
    expect(await screen.findByText("질문2")).toBeInTheDocument();
    await act(async () => resolve(page([item(1)])));
    expect(screen.queryByText("질문1")).not.toBeInTheDocument();
  });
  it("requires confirmation, preserves content on failure, then refreshes after deletion", async () => {
    render(<TarotHistory userId="A" />);
    fireEvent.click(await screen.findByText("질문1"));
    fireEvent.click(screen.getByRole("button", { name: "이 기록 삭제" }));
    expect(mocks.remove).not.toHaveBeenCalled();
    mocks.remove.mockRejectedValueOnce(new Error("offline"));
    fireEvent.click(screen.getByRole("button", { name: "삭제 확인" }));
    await waitFor(() => expect(mocks.error).toHaveBeenCalled());
    expect(screen.getByRole("button", { name: "삭제 확인" })).toBeEnabled();
    mocks.list.mockResolvedValue(page([]));
    fireEvent.click(screen.getByRole("button", { name: "삭제 확인" }));
    expect(await screen.findByText("아직 저장된 타로 기록이 없습니다.")).toBeInTheDocument();
    expect(mocks.remove).toHaveBeenCalledTimes(2);
  });
});
