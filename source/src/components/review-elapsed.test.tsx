import { render, screen } from "@testing-library/react";
import { describe, it, expect } from "vitest";
import { ReviewElapsed } from "./review-elapsed";
describe("review completion elapsed display", () => {
  it("distinguishes normal and first followup writing from current time", () => {
    const value = { basis: "elapsed_24h" as const, reviewDays: 0, followupDays: 3 };
    const view = render(<ReviewElapsed value={value} kind="review" />);
    expect(screen.getByText("상담 종료 후 24시간 이내 작성")).toBeVisible();
    view.rerender(<ReviewElapsed value={value} kind="followup" />);
    expect(screen.getByText("상담 종료 후 3일 경과해 작성")).toBeVisible();
  });
  it.each([null, -1, Number.NaN, Infinity, 1.5])(
    "does not invent zero for invalid/missing days %s",
    (days) => {
      const { container } = render(
        <ReviewElapsed
          value={{ basis: "elapsed_24h", reviewDays: days, followupDays: null }}
          kind="review"
        />,
      );
      expect(container).toBeEmptyDOMElement();
    },
  );
});
