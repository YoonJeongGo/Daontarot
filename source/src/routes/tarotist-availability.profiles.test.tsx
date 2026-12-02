import type { ComponentType, ReactNode } from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { makeAuthModule, makeRouterModule, makeSupabaseClient } from "@/test/route-harness";

const ownA = { id: "10000000-0000-4000-8000-000000000001", name: "첫 프로필", user_id: "owner-a" };
const ownA2 = {
  id: "10000000-0000-4000-8000-000000000002",
  name: "둘째 프로필",
  user_id: "owner-a",
};
const ownB = {
  id: "20000000-0000-4000-8000-000000000001",
  name: "다른 계정 프로필",
  user_id: "owner-b",
};
type ProfileResult = { data: (typeof ownA)[] | null; error: { message: string } | null };
type LoadProfiles = (actor: string) => ProfileResult | Promise<ProfileResult>;
const success = (...data: (typeof ownA)[]): ProfileResult => ({ data, error: null });

vi.mock("@/components/site-header", () => ({ SiteHeader: () => null }));
vi.mock("@/components/site-footer", () => ({ SiteFooter: () => null }));
vi.mock("@/components/tarotist-presence", () => ({ TarotistPresence: () => null }));
vi.mock("@/components/tarotist-date-schedule", () => ({
  TarotistDateSchedule: ({
    tarotistId,
    initialDate,
  }: {
    tarotistId: string;
    initialDate?: string;
  }) => (
    <output data-testid="schedule-profile" data-date={initialDate}>
      {tarotistId}
    </output>
  ),
}));
vi.mock("@/components/tarotist-customer-blocks", () => ({ TarotistCustomerBlocks: () => null }));
vi.mock("@/components/tarotist-reviews", () => ({
  TarotistReviewWorkspace: ({ tarotistId }: { tarotistId: string }) => (
    <output data-testid="review-profile">{tarotistId}</output>
  ),
}));
vi.mock("@/lib/use-date-schedule-rules", () => ({ loadDateScheduleRules: async () => [] }));
vi.mock("@/lib/schedule-preview", () => ({ loadCounselorSchedulePreview: async () => [] }));

async function setup(load: LoadProfiles, rawSearch: Record<string, unknown> = {}) {
  vi.resetModules();
  const auth = { user: { id: ownA.user_id } };
  const search: { profile?: string; view?: string; date?: string } = {};
  const navigate = vi.fn();
  const callerReads = vi.fn(load);
  const scheduleIds: string[] = [];
  const base = makeSupabaseClient();
  const client = {
    ...base,
    from(table: string) {
      const builder = base.from(table);
      if (table === "tarotists") {
        let actor = "";
        builder.eq = (column: string, value: string) => {
          if (column === "user_id") actor = value;
          return builder;
        };
        builder.then = (resolve: (result: ProfileResult) => void, reject: (e: unknown) => void) =>
          Promise.resolve(callerReads(actor)).then(resolve, reject);
      }
      if (table === "tarotist_availability") {
        builder.eq = (key: string, id: string) => {
          if (key === "tarotist_id") scheduleIds.push(id);
          return builder;
        };
      }
      return builder;
    },
  };
  vi.doMock("@/lib/auth", () => makeAuthModule(auth));
  vi.doMock("@/integrations/supabase/client", () => ({ supabase: client }));
  vi.doMock("@tanstack/react-router", async () => ({
    ...(await makeRouterModule(search)),
    useNavigate: () => navigate,
    Link: ({
      children,
      to,
      search: next,
    }: {
      children: ReactNode;
      to: string;
      search?: { profile?: string; view?: string; date?: string };
    }) => (
      <a
        href={
          to +
          (next?.profile || next?.view || next?.date
            ? "?" +
              new URLSearchParams(
                Object.fromEntries(Object.entries(next).filter(([, v]) => typeof v === "string")),
              ).toString()
            : "")
        }
      >
        {children}
      </a>
    ),
  }));
  const { Route } = await import("./tarotist-availability");
  const parse = Route.options.validateSearch as (input: Record<string, unknown>) => typeof search;
  Object.assign(search, parse(rawSearch));
  const Page = Route.options.component as ComponentType;
  const view = render(<Page />);
  return {
    auth,
    navigate,
    callerReads,
    scheduleIds,
    openProfile(profile: string) {
      Object.assign(search, parse({ profile, view: search.view, date: search.date }));
      view.rerender(<Page />);
    },
    switchActor(actor: string) {
      auth.user = { id: actor };
      view.rerender(<Page />);
    },
  };
}

describe("상담 일정의 본인 프로필 선택", () => {
  it("retains review mode through the owned profile selector and opens reviews without querying the schedule", async () => {
    const page = await setup(() => success(ownA, ownA2), { view: "reviews" });
    const link = within(await screen.findByRole("list", { name: "내 상담 프로필" })).getByRole(
      "link",
      { name: ownA2.name },
    );
    expect(new URL(link.getAttribute("href")!, "http://localhost").searchParams.get("view")).toBe(
      "reviews",
    );
    page.openProfile(ownA2.id);
    expect(await screen.findByTestId("review-profile")).toHaveTextContent(ownA2.id);
    expect(screen.queryByTestId("schedule-profile")).not.toBeInTheDocument();
    expect(page.scheduleIds).toEqual([]);
  });
  it("lists owned profiles without loading their schedules, then opens the profile named by its link", async () => {
    const page = await setup((actor) =>
      success(...[ownA, ownA2, ownB].filter((p) => p.user_id === actor)),
    );
    const list = within(await screen.findByRole("list", { name: "내 상담 프로필" }));
    expect(list.getAllByRole("link").map((a) => a.textContent)).toEqual([ownA.name, ownA2.name]);
    expect(page.callerReads).toHaveBeenCalledWith(ownA.user_id);
    expect(page.scheduleIds).toEqual([]);
    const href = list.getByRole("link", { name: ownA2.name }).getAttribute("href")!;
    const target = new URL(href, "http://localhost");
    expect(target.pathname).toBe("/tarotist-availability");
    page.openProfile(target.searchParams.get("profile")!);
    expect(await screen.findByTestId("schedule-profile")).toHaveTextContent(ownA2.id);
    expect(page.scheduleIds).toEqual([ownA2.id]);
    expect(screen.getByRole("link", { name: "프로필 다시 선택" })).toHaveAttribute(
      "href",
      "/tarotist-availability",
    );
  });

  it("opens a sole owned profile without an additional selection", async () => {
    const page = await setup(() => success(ownA));
    expect(await screen.findByRole("heading", { name: "가용시간 관리" })).toBeVisible();
    expect(screen.getByTestId("schedule-profile")).toHaveTextContent(ownA.id);
    expect(page.scheduleIds).toEqual([ownA.id]);
    expect(screen.queryByRole("list", { name: "내 상담 프로필" })).not.toBeInTheDocument();
  });
  it("restores the requested calendar day through login and owned profile selection", async () => {
    const page = await setup(() => success(ownA, ownA2), { date: "2026-10-30" });
    const profile = within(await screen.findByRole("list", { name: "내 상담 프로필" })).getByRole(
      "link",
      { name: ownA.name },
    );
    const target = new URL(profile.getAttribute("href")!, "http://localhost");
    expect(target.searchParams.get("date")).toBe("2026-10-30");
    page.openProfile(target.searchParams.get("profile")!);
    expect(await screen.findByText("2026년 10월 30일 (금)")).toBeVisible();
    expect(screen.getByTestId("schedule-profile")).toHaveAttribute("data-date", "2026-10-30");
    expect(screen.getByRole("link", { name: "프로필 다시 선택" })).toHaveAttribute(
      "href",
      "/tarotist-availability?date=2026-10-30",
    );
    page.switchActor("");
    expect(page.navigate).toHaveBeenCalledWith({
      to: "/login",
      search: { redirectTo: "/tarotist-availability?profile=" + ownA.id + "&date=2026-10-30" },
    });
  });

  it("allows retry after a lookup failure and distinguishes a verified empty list", async () => {
    let fail = true;
    const page = await setup(() =>
      fail ? { data: null, error: { message: "offline" } } : success(),
    );
    expect(await screen.findByRole("heading", { name: "일정을 불러오지 못했어요" })).toBeVisible();
    expect(screen.queryByText("연결된 상담 프로필이 없어요")).not.toBeInTheDocument();
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "다시 불러오기" }));
    expect(
      await screen.findByRole("heading", { name: "연결된 상담 프로필이 없어요" }),
    ).toBeVisible();
    expect(page.callerReads).toHaveBeenCalledTimes(2);
    expect(page.scheduleIds).toEqual([]);
  });

  it.each([
    { reason: "foreign id", profile: ownB.id },
    { reason: "malformed text", profile: "not-a-profile" },
    { reason: "repeated parameter", profile: [ownA.id, ownB.id] },
  ])(
    "does not fall back to the sole owned profile when the selected profile is a $reason",
    async ({ profile }) => {
      const page = await setup(() => success(ownA), { profile });
      expect(await screen.findByText(/요청한 프로필에 접근할 수 없어요/)).toBeVisible();
      expect(screen.getByRole("link", { name: ownA.name })).toBeVisible();
      expect(screen.queryByText(ownB.name)).not.toBeInTheDocument();
      expect(page.scheduleIds).toEqual([]);
    },
  );

  it("rejects a mixed-owner response before exposing profile names or opening tools", async () => {
    const page = await setup(() => success(ownA, ownB));
    expect(await screen.findByRole("heading", { name: "일정을 불러오지 못했어요" })).toBeVisible();
    expect(screen.queryByText(ownA.name)).not.toBeInTheDocument();
    expect(screen.queryByText(ownB.name)).not.toBeInTheDocument();
    expect(page.scheduleIds).toEqual([]);
  });

  it("discards a pending previous actor's profile list after the new actor enters their schedule", async () => {
    let resolveA!: (result: ProfileResult) => void;
    const oldResponse = new Promise<ProfileResult>((resolve) => {
      resolveA = resolve;
    });
    const page = await setup((actor) => (actor === ownA.user_id ? oldResponse : success(ownB)));
    expect(page.callerReads).toHaveBeenCalledWith(ownA.user_id);
    page.switchActor(ownB.user_id);
    expect(await screen.findByTestId("schedule-profile")).toHaveTextContent(ownB.id);
    await act(async () => {
      resolveA(success(ownA, ownA2));
    });
    expect(screen.getByTestId("schedule-profile")).toHaveTextContent(ownB.id);
    expect(screen.queryByText(ownA.name)).not.toBeInTheDocument();
    expect(page.scheduleIds).toEqual([ownB.id]);
  });
});
