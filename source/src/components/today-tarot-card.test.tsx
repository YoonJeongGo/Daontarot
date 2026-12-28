import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { dailyTarotCard } from "@/lib/tarot-deck";
import { TodayTarotCard } from "./today-tarot-card";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children }: { to: string; children: React.ReactNode }) => (
    <a href={to}>{children}</a>
  ),
}));

afterEach(() => vi.useRealTimers());

it("uses the same card through a Seoul day and changes at Seoul midnight", () => {
  const beforeMidnight = dailyTarotCard(new Date("2026-12-02T14:59:59Z"));
  const midnight = dailyTarotCard(new Date("2026-12-02T15:00:00Z"));
  const later = dailyTarotCard(new Date("2026-12-03T14:59:59Z"));

  expect(beforeMidnight.date).toBe("2026-12-02");
  expect(midnight.date).toBe("2026-12-03");
  expect(midnight.card).not.toBe(beforeMidnight.card);
  expect(later).toEqual(midnight);
});

it("reveals the card with the keyboard without an account or network request", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-02T15:01:00Z"));
  const fetchRequest = vi.fn();
  vi.stubGlobal("fetch", fetchRequest);
  const reader = userEvent.setup();
  const { unmount } = render(<TodayTarotCard />);
  const button = screen.getByRole("button", { name: "오늘의 카드 뽑기" });
  const result = screen.getByRole("status");
  const { card } = dailyTarotCard();

  expect(button).toHaveAttribute("aria-controls", result.id);
  expect(button).toHaveAttribute("aria-expanded", "false");
  expect(result).toBeEmptyDOMElement();
  expect(screen.getByRole("link", { name: "선생님 찾기" })).toHaveAttribute("href", "/counselors");

  await reader.tab();
  expect(button).toHaveFocus();
  await reader.keyboard("{Enter}");
  expect(button).toHaveAttribute("aria-expanded", "true");
  expect(button).toHaveFocus();
  expect(result).toHaveTextContent(card.meaning);
  expect(result).toHaveTextContent(card.reflection);

  unmount();
  render(<TodayTarotCard />);
  await reader.click(screen.getByRole("button", { name: "오늘의 카드 뽑기" }));
  expect(screen.getByRole("status")).toHaveTextContent(card.reflection);
  expect(fetchRequest).not.toHaveBeenCalled();
});
