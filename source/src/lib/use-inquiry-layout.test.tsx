import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InquiryMessage } from "./inquiry-chat";
import { useInquiryScroll, useInquiryViewport } from "./use-inquiry-layout";

afterEach(() => vi.restoreAllMocks());

const messages = (...sequences: number[]): InquiryMessage[] =>
  sequences.map((seq) => ({
    seq,
    body: String(seq),
    mine: false,
    createdAt: "2026-10-29T00:00:00Z",
  }));
function Timeline({ rows, mark }: { rows: InquiryMessage[]; mark: (seq: number) => void }) {
  const scroll = useInquiryScroll(rows, mark);
  return (
    <>
      <div ref={scroll.viewportRef} onScroll={scroll.onScroll} data-testid="viewport">
        {rows.map((m) => (
          <p
            key={m.seq}
            data-inquiry-seq={m.seq}
            data-inquiry-unread={m.body === "첫 미읽음" ? true : undefined}
          >
            {m.body}
          </p>
        ))}
      </div>
      <output>{scroll.newMessages}</output>
      <button onClick={scroll.jumpToLatest}>최신 대화</button>
    </>
  );
}
function geometry() {
  const viewport = screen.getByTestId("viewport");
  Object.defineProperty(viewport, "clientHeight", { configurable: true, value: 200 });
  Object.defineProperty(viewport, "scrollHeight", {
    configurable: true,
    get: () => viewport.children.length * 100,
  });
  vi.spyOn(viewport, "getBoundingClientRect").mockImplementation(
    () => ({ top: 0, bottom: 200 }) as DOMRect,
  );
  // Each message is 100 px tall. Query-time geometry also covers prepended rows.
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    const index = [...viewport.children].indexOf(this);
    return {
      top: index * 100 - viewport.scrollTop,
      bottom: (index + 1) * 100 - viewport.scrollTop,
    } as DOMRect;
  });
  return viewport;
}
describe("inquiry reading position", () => {
  it("opens a long unread thread at its first unread message and counts incoming messages only", () => {
    const mark = vi.fn();
    const view = render(<Timeline rows={[]} mark={mark} />);
    const viewport = geometry();
    const rows = messages(1, 2, 3, 4, 5, 6);
    rows[1].body = "첫 미읽음";
    view.rerender(<Timeline rows={rows} mark={mark} />);
    expect(viewport.scrollTop).toBe(92);
    expect(mark).not.toHaveBeenCalled();
    const extra = messages(7, 8);
    extra[0].mine = true;
    view.rerender(<Timeline rows={[...rows, ...extra]} mark={mark} />);
    expect(screen.getByRole("status")).toHaveTextContent("1");
    expect(mark).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("최신 대화"));
    expect(mark).toHaveBeenLastCalledWith(8);
  });
  it("keeps older reading position and unread notices until the reader chooses latest", () => {
    const mark = vi.fn();
    const view = render(<Timeline rows={messages(1, 2, 3, 4, 5)} mark={mark} />);
    const viewport = geometry();
    view.rerender(<Timeline rows={messages(1, 2, 3, 4, 5)} mark={mark} />);
    expect(viewport.scrollTop).toBe(300);
    viewport.scrollTop = 100;
    fireEvent.scroll(viewport);
    mark.mockClear();
    view.rerender(<Timeline rows={messages(1, 2, 3, 4, 5, 6, 7)} mark={mark} />);
    expect(viewport.scrollTop).toBe(100);
    expect(screen.getByRole("status")).toHaveTextContent("2");
    expect(mark).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("최신 대화"));
    expect(viewport.scrollTop).toBe(500);
    expect(screen.getByRole("status")).toHaveTextContent("0");
    expect(mark).toHaveBeenLastCalledWith(7);
  });
  it("resumes following when a larger viewport reveals the last row without a scroll event", () => {
    let resize!: () => void;
    class Observer {
      constructor(callback: () => void) {
        resize = callback;
      }
      observe() {}
      disconnect() {}
    }
    vi.stubGlobal("ResizeObserver", Observer);
    try {
      const mark = vi.fn();
      const view = render(<Timeline rows={messages(1, 2, 3, 4, 5)} mark={mark} />);
      const viewport = geometry();
      viewport.scrollTop = 0;
      fireEvent.scroll(viewport);
      mark.mockClear();
      view.rerender(<Timeline rows={messages(1, 2, 3, 4, 5, 6)} mark={mark} />);
      Object.defineProperty(viewport, "clientHeight", { value: 350 });
      act(() => resize());
      expect(mark).not.toHaveBeenCalled();
      expect(screen.getByRole("status")).toHaveTextContent("1");
      Object.defineProperty(viewport, "clientHeight", { value: 600 });
      act(() => resize());
      expect(mark).toHaveBeenLastCalledWith(6);
      expect(screen.getByRole("status")).toHaveTextContent("0");
      view.rerender(<Timeline rows={messages(1, 2, 3, 4, 5, 6, 7)} mark={mark} />);
      expect(viewport.scrollTop).toBe(100);
      expect(mark).toHaveBeenLastCalledWith(7);
      // Chromium can emit a scroll event before the resize observer on rotation.
      Object.defineProperty(viewport, "clientHeight", { value: 300 });
      fireEvent.scroll(viewport);
      act(() => resize());
      expect(viewport.scrollTop).toBe(400);
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it("retains the visible message anchor when an older page is prepended", () => {
    const mark = vi.fn();
    const view = render(<Timeline rows={messages(3, 4, 5, 6, 7)} mark={mark} />);
    const viewport = geometry();
    view.rerender(<Timeline rows={messages(3, 4, 5, 6, 7)} mark={mark} />);
    viewport.scrollTop = 100;
    fireEvent.scroll(viewport);
    view.rerender(<Timeline rows={messages(1, 2, 3, 4, 5, 6, 7)} mark={mark} />);
    expect(viewport.scrollTop).toBe(300);
    expect(screen.getByRole("status")).toHaveTextContent("0");
    expect(viewport.querySelector('[data-inquiry-seq="4"]')!.getBoundingClientRect().top).toBe(0);
  });
  it("follows incoming messages only while already at the latest messages", () => {
    const mark = vi.fn();
    const view = render(<Timeline rows={messages(1, 2, 3, 4, 5)} mark={mark} />);
    const viewport = geometry();
    view.rerender(<Timeline rows={messages(1, 2, 3, 4, 5, 6)} mark={mark} />);
    expect(viewport.scrollTop).toBe(400);
    expect(mark).toHaveBeenLastCalledWith(6);
    expect(screen.getByRole("status")).toHaveTextContent("0");
  });
});
describe("inquiry visible viewport", () => {
  it("responds to keyboard viewport height and restores page overflow on exit", () => {
    const viewport = new EventTarget() as EventTarget & {
      height: number;
      offsetTop: number;
      scale: number;
    };
    Object.assign(viewport, { height: 844, offsetTop: 0, scale: 1 });
    vi.stubGlobal("visualViewport", viewport);
    document.body.style.overflow = "auto";
    function Shell() {
      return <main data-testid="shell" style={useInquiryViewport()} />;
    }
    const view = render(<Shell />);
    expect(screen.getByTestId("shell")).toHaveStyle({ height: "844px", top: "0px" });
    expect(document.body.style.overflow).toBe("hidden");
    act(() => {
      viewport.height = 390;
      viewport.offsetTop = 24;
      viewport.dispatchEvent(new Event("resize"));
    });
    expect(screen.getByTestId("shell")).toHaveStyle({ height: "390px", top: "24px" });
    act(() => {
      viewport.scale = 2;
      viewport.height = 195;
      viewport.dispatchEvent(new Event("resize"));
    });
    expect(screen.getByTestId("shell")).toHaveStyle({ height: "390px" });
    view.unmount();
    expect(document.body.style.overflow).toBe("auto");
    document.body.style.overflow = "";
  });
});
