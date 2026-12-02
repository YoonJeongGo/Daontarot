import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { CounselorTrialEntry } from "./counselor-trial-entry";
const read = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => ({ select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: read }) }) }) }),
  },
}));
const counselor = "20000000-0000-4000-8000-000000000001";
it("opens only a verified trial on the selected profile, retaining its public booking selections", async () => {
  read
    .mockResolvedValueOnce({ data: null, error: { message: "offline" } })
    .mockResolvedValueOnce({ data: { id: counselor, chat_trial_price: 1370 }, error: null });
  render(
    <CounselorTrialEntry
      counselorId={counselor}
      selection={{ date: "2099-01-05", partySize: 3 }}
    />,
  );
  expect(await screen.findByRole("alert")).toHaveTextContent("확인하지 못했어요.");
  expect(screen.queryByRole("link")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "체험 조건 다시 확인" }));
  const link = await screen.findByRole("link", { name: "15분 채팅 체험 예약하기" });
  const url = new URL((link as HTMLAnchorElement).href);
  expect(url.pathname).toBe("/reserve");
  expect(Object.fromEntries(url.searchParams)).toEqual({
    tarotistId: counselor,
    date: "2099-01-05",
    partySize: "3",
    service: "chat-trial",
  });
  expect(screen.getByText(/1인 견적 1,370원/)).toBeVisible();
});
it("hides the trial link for a withdrawn offer", async () => {
  read.mockResolvedValueOnce({ data: { id: counselor, chat_trial_price: null }, error: null });
  const { container } = render(<CounselorTrialEntry counselorId={counselor} />);
  await screen.findByRole("status");
  const { waitFor } = await import("@testing-library/react");
  await waitFor(() => expect(container).toBeEmptyDOMElement());
});
