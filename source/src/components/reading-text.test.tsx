import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { ReadingText } from "./reading-text";

it("keeps the reading visible while formatting loads, and safely formats the latest text", async () => {
  const view = render(<ReadingText>이전 해석</ReadingText>);
  expect(screen.getByText("이전 해석")).toBeInTheDocument();
  view.rerender(<ReadingText>{"**현재 해석**\n\n<script>unexpected()</script>"}</ReadingText>);
  expect(screen.queryByText("이전 해석")).toBeNull();
  expect((await screen.findByText("현재 해석", {}, { timeout: 5000 })).tagName).toBe("STRONG");
  expect(view.container.querySelector("script")).toBeNull();
});
