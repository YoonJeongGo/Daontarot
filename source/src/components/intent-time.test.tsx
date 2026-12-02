import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IntentTime } from "./intent-time";
import { intentElapsedLabel } from "@/lib/intent-time";
const start = "2026-10-28T00:00:00Z",
  epoch = Date.parse(start);
afterEach(() => vi.useRealTimers());
describe("elapsed time from the stored publication date", () => {
  it.each([
    [0, "방금"],
    [59_000, "방금"],
    [60_000, "1분 경과"],
    [3_600_000, "1시간 경과"],
    [86_400_000, "1일 경과"],
    [93_600_000, "1일 2시간 경과"],
  ])("formats elapsed %s milliseconds", (offset, label) => {
    expect(intentElapsedLabel(start, epoch + Number(offset))).toBe(label);
  });
  it("does not display negative or invalid durations", () => {
    expect(intentElapsedLabel(start, epoch - 60_000)).toBe("방금");
    expect(intentElapsedLabel("invalid", epoch)).toBeNull();
  });
  it("updates while open and preserves the exact persisted timestamp", () => {
    vi.useFakeTimers();
    vi.setSystemTime(epoch + 3_540_000);
    render(<IntentTime value={start} />);
    expect(screen.getByTestId("intent-elapsed")).toHaveTextContent("59분 경과");
    expect(screen.getByTestId("intent-elapsed")).toHaveAttribute("datetime", start);
    act(() => vi.advanceTimersByTime(60_000));
    expect(screen.getByTestId("intent-elapsed")).toHaveTextContent("1시간 경과");
  });
});
