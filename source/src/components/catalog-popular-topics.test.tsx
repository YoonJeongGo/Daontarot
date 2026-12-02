import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { PopularTopics } from "@/lib/catalog-discovery";
import { CatalogPopularTopics } from "./catalog-popular-topics";

const snapshot: PopularTopics = {
  days: 7,
  minimumMembers: 5,
  computedAt: "2026-11-01T15:00:00Z",
  windowStart: "2026-10-27",
  windowEnd: "2026-11-02",
  timeZone: "Asia/Seoul",
  items: [{ topic: "진로" }, { topic: "연애" }],
};
describe("fixed popular concerns presentation", () => {
  it("shows ordered fixed topics and server time, selecting only an explicit item", () => {
    const onSelect = vi.fn();
    render(
      <CatalogPopularTopics
        data={snapshot}
        loading={false}
        error={null}
        reload={vi.fn()}
        onSelect={onSelect}
      />,
    );
    const region = screen.getByRole("region", { name: "최근 인기 고민" });
    expect(
      within(region)
        .getAllByRole("listitem")
        .map((el) => el.textContent),
    ).toEqual(["1위 진로", "2위 연애"]);
    expect(region.querySelector("time")).toHaveAttribute("datetime", snapshot.computedAt);
    expect(within(region).getByText("집계 기간: 2026-10-27 ~ 2026-11-02")).toBeInTheDocument();
    expect(onSelect).not.toHaveBeenCalled();
    fireEvent.click(within(region).getByRole("button", { name: "2위 연애" }));
    expect(onSelect).toHaveBeenCalledExactlyOnceWith("연애");
    expect(region.textContent).toContain("자유 검색어는 공개하지 않아요");
  });
  it("distinguishes loading, failure/retry and empty results without stale buttons", () => {
    const reload = vi.fn(),
      onSelect = vi.fn();
    const view = render(
      <CatalogPopularTopics
        data={snapshot}
        loading
        error={null}
        reload={reload}
        onSelect={onSelect}
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent("불러오는 중");
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
    view.rerender(
      <CatalogPopularTopics
        data={snapshot}
        loading={false}
        error="private raw failure"
        reload={reload}
        onSelect={onSelect}
      />,
    );
    expect(screen.getByRole("alert")).not.toHaveTextContent("private raw failure");
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "인기 고민 다시 불러오기" }));
    expect(reload).toHaveBeenCalledOnce();
    view.rerender(
      <CatalogPopularTopics
        data={{ ...snapshot, items: [] }}
        loading={false}
        error={null}
        reload={reload}
        onSelect={onSelect}
      />,
    );
    expect(screen.getByText("아직 인기 주제가 없어요.")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
  });
  it("keeps legacy topics usable without inventing an aggregation timestamp", () => {
    const onSelect = vi.fn();
    const { container } = render(
      <CatalogPopularTopics
        data={{ days: 7, minimumMembers: 5, items: [{ topic: "가족" }] }}
        loading={false}
        error={null}
        reload={vi.fn()}
        onSelect={onSelect}
      />,
    );
    expect(screen.getByText("집계 시각을 확인할 수 없어요.")).toBeInTheDocument();
    expect(container.querySelector("time")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "1위 가족" }));
    expect(onSelect).toHaveBeenCalledWith("가족");
  });
});
