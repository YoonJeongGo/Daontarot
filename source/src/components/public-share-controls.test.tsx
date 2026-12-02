import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PublicShareControls } from "./public-share-controls";

const payload = {
  url: "https://public.example.invalid/events/10000000-0000-4000-8000-000000000001",
  title: "공개 행사",
};
const share = vi.fn(),
  copy = vi.fn();
beforeEach(() => {
  share.mockReset().mockResolvedValue(undefined);
  copy.mockReset().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { share, clipboard: { writeText: copy } });
});
describe("fresh public share controls", () => {
  it("keeps cancellation separate from success and does not copy or retry after cancellation", async () => {
    share.mockRejectedValueOnce(new DOMException("cancel", "AbortError"));
    const prepare = vi.fn().mockResolvedValue(payload);
    render(<PublicShareControls scopeKey="public:a" prepare={prepare} />);
    fireEvent.click(screen.getByRole("button", { name: "공유" }));
    await screen.findByText("공유를 취소했어요.");
    expect(copy).not.toHaveBeenCalled();
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "공유" })).toBeEnabled();
  });
  it("offers a selectable clean URL on provider failure and never shows raw provider errors", async () => {
    share.mockRejectedValueOnce(Error("private provider detail"));
    render(<PublicShareControls scopeKey="public:a" prepare={async () => payload} />);
    fireEvent.click(screen.getByRole("button", { name: "공유" }));
    const input = await screen.findByLabelText("공개 링크");
    expect(input).toHaveValue(payload.url);
    fireEvent.focus(input);
    expect((input as HTMLInputElement).selectionStart).toBe(0);
    expect((input as HTMLInputElement).selectionEnd).toBe(payload.url.length);
    expect(screen.queryByText(/private provider/)).not.toBeInTheDocument();
    expect(copy).not.toHaveBeenCalled();
  });
  it("prevents duplicate preflights and ignores delayed success after account/content change", async () => {
    let resolve!: (v: typeof payload) => void;
    const prepare = vi.fn(
      () =>
        new Promise<typeof payload>((done) => {
          resolve = done;
        }),
    );
    const view = render(<PublicShareControls scopeKey="account:a" prepare={prepare} />);
    fireEvent.click(screen.getByRole("button", { name: "링크 복사" }));
    fireEvent.click(screen.getByRole("button", { name: "링크 복사" }));
    expect(prepare).toHaveBeenCalledTimes(1);
    view.rerender(<PublicShareControls scopeKey="account:b" prepare={async () => payload} />);
    await act(async () => resolve(payload));
    expect(copy).not.toHaveBeenCalled();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });
  it("does not invoke a provider when unmounted while checking publication", async () => {
    let resolve!: (v: typeof payload) => void;
    const view = render(
      <PublicShareControls
        scopeKey="a"
        prepare={() =>
          new Promise((done) => {
            resolve = done;
          })
        }
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "공유" }));
    view.unmount();
    await act(async () => resolve(payload));
    expect(share).not.toHaveBeenCalled();
  });
});
