import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { CounselorReviewStyles } from "./counselor-review-styles";

const read = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/lib/review-library.functions", () => ({ getCounselorReviewStylesFn: read }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({
    to,
    search,
    children,
  }: {
    to: string;
    search: Record<string, string>;
    children: ReactNode;
  }) => <a href={to + "?" + new URLSearchParams(search)}>{children}</a>,
}));

const a = "11111111-1111-4111-8111-111111111111",
  b = "22222222-2222-4222-8222-222222222222";
const zero = { 차분한: 0, 직설적인: 0, 공감하는: 0, 구체적인: 0 };
const back = (id: string) => `/counselors/${id}?query=family&page=3`;
const section = (id: string) => <CounselorReviewStyles counselorId={id} profileReturn={back(id)} />;

describe("review-derived counselor styles", () => {
  it("shows tied counts in the shared style order with the full matching public list link", async () => {
    read.mockResolvedValue({ all: 16, styles: { ...zero, 직설적인: 2, 공감하는: 12, 차분한: 12 } });
    render(section(a));
    const list = await screen.findByRole("list");
    const links = within(list).getAllByRole("link");
    expect(links.map((x) => x.textContent)).toEqual([
      "차분한 · 12건",
      "공감하는 · 12건",
      "직설적인 · 2건",
    ]);
    expect(Object.fromEntries(new URL((links[1] as HTMLAnchorElement).href).searchParams)).toEqual({
      tarotistId: a,
      mode: "all",
      concern: "",
      style: "공감하는",
      page: "1",
      profileReturn: back(a),
    });
  });
  it.each([
    [0, "아직 공개된 후기가 없어요."],
    [3, "아직 후기에서 선택한 스타일이 없어요."],
  ])("distinguishes empty states (%s reviews)", async (all, notice) => {
    read.mockResolvedValue({ all, styles: zero });
    render(section(a));
    expect(await screen.findByText(notice)).toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });
  it("discards A's late response, then retries B's failed query", async () => {
    let resolveA!: (result: unknown) => void;
    read
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveA = resolve;
          }),
      )
      .mockRejectedValueOnce(new Error("read failed"))
      .mockResolvedValueOnce({ all: 1, styles: { ...zero, 구체적인: 1 } });
    const view = render(section(a));
    expect(screen.getByRole("status")).toBeInTheDocument();
    await waitFor(() => expect(resolveA).toBeTypeOf("function"));
    view.rerender(section(b));
    await screen.findByRole("alert");
    await act(async () => resolveA({ all: 3, styles: { ...zero, 차분한: 3 } }));
    expect(screen.queryByText("차분한 · 3건")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "다시 불러오기" }));
    expect(await screen.findByRole("link", { name: "구체적인 · 1건" })).toBeInTheDocument();
    expect(read).toHaveBeenLastCalledWith({ data: { counselorId: b } });
  });
});
