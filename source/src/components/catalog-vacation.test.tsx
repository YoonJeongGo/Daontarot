import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import type { CounselorCard } from "@/lib/catalog.types";
import { CatalogVacationSummary } from "./catalog-vacation";
vi.mock("@tanstack/react-router", () => ({
  Link: ({
    to,
    params,
    search,
    hash,
    children,
    ...props
  }: {
    to: string;
    params?: { tarotistId: string };
    search?: Record<string, unknown>;
    hash?: string;
    children?: ReactNode;
  }) => (
    <a
      {...props}
      href={`${to.replace("$tarotistId", params?.tarotistId ?? "")}${search ? `?${new URLSearchParams(Object.entries(search).map(([key, value]) => [key, String(value)]))}` : ""}${hash ? `#${hash}` : ""}`}
    >
      {children}
    </a>
  ),
}));
import { CounselorCatalogCard } from "./catalog-ui";
const vacation = {
  state: "active" as const,
  startsAt: "2026-11-05T15:30:00Z",
  endsAt: "2026-11-06T01:15:00Z",
  asOf: "2026-11-06T00:00:00Z",
  nextBoundary: "2026-11-06T01:15:00Z",
};
const card: CounselorCard = {
  id: "counselor-a",
  name: "선생님",
  title: "소개",
  specialty: "타로",
  photoUrl: null,
  price30min: 30000,
  region: "서울",
  fields: ["tarot"],
  methods: ["booking"],
  concernTags: [],
  styleTags: [],
  presence: "online",
  todayAvailable: true,
  reviewCount: 0,
  averageRating: null,
  createdAt: "2026-01-01T00:00:00Z",
  vacation,
};
describe("public vacation user-facing states", () => {
  it("separates current vacation from presence and booking inventory and preserves the search detail path", () => {
    render(
      <CounselorCatalogCard
        counselor={card}
        search={{ query: "서울", page: 3, consulted: true, sort: "reviews" }}
      />,
    );
    expect(screen.getByText("휴가 중")).toBeVisible();
    expect(screen.getByText("오늘 예약 가능")).toBeVisible();
    expect(screen.getByText("2026.11.06 00:30")).toHaveAttribute("dateTime", vacation.startsAt);
    const href = new URL(
      screen.getByRole("link", { name: "휴가 일정 보기" }).getAttribute("href")!,
      "https://local.invalid",
    );
    expect(href.pathname).toBe("/counselors/counselor-a");
    expect(Object.fromEntries(href.searchParams)).toEqual({
      query: "서울",
      page: "3",
      consulted: "true",
      sort: "reviews",
    });
    expect(href.hash).toBe("#vacation");
    expect(screen.queryByRole("button", { name: "알림 신청" })).not.toBeInTheDocument();
  });
  it("keeps a future partial-day vacation distinct from the active state", () => {
    render(
      <CatalogVacationSummary
        vacation={{
          ...vacation,
          state: "scheduled",
          asOf: "2026-11-05T15:00:00Z",
          nextBoundary: vacation.startsAt,
        }}
      />,
    );
    expect(screen.getByText("휴가 예정")).toBeVisible();
    expect(screen.queryByText("휴가 중")).not.toBeInTheDocument();
    expect(screen.getByText("2026.11.06 10:15")).toBeVisible();
    expect(screen.getByText("한국 시간 기준")).toBeVisible();
  });
  it.each([undefined, null, { ...vacation, state: "none" }])(
    "does not label invalid data as no vacation",
    (value) => {
      render(<CatalogVacationSummary vacation={value} showNone />);
      expect(screen.getByText("휴가 정보 확인 필요")).toBeVisible();
      expect(screen.queryByText("예정된 휴가가 없어요.")).not.toBeInTheDocument();
      expect(screen.queryByText("휴가 중")).not.toBeInTheDocument();
    },
  );
  it("shows absence only for an explicit complete none projection and offers no vacation shortcut", () => {
    render(
      <CatalogVacationSummary
        vacation={{
          state: "none",
          startsAt: null,
          endsAt: null,
          nextBoundary: null,
          asOf: vacation.asOf,
        }}
        showNone
      >
        <a href="#subscription">복귀 알림 보기</a>
      </CatalogVacationSummary>,
    );
    expect(screen.getByText("예정된 휴가가 없어요.")).toBeVisible();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });
});
