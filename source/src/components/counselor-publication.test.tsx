import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PublicationDetail } from "@/lib/publication.types";
const mocks = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn(), list: vi.fn(), admin: false }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/components/site-header", () => ({ SiteHeader: () => <header /> }));
vi.mock("@/components/site-footer", () => ({ SiteFooter: () => <footer /> }));
vi.mock("@/hooks/use-admin-access", () => ({
  useAdminAccess: () => ({ isAdmin: mocks.admin, userId: "admin-a", loading: false }),
}));
vi.mock("@/lib/publication.functions", () => ({
  getPublicationFn: mocks.get,
  setPublicationFn: mocks.set,
  listPublicationFn: mocks.list,
}));
import {
  AdminPublicationPage,
  CounselorPublicationStatus,
  PublicationReview,
} from "./counselor-publication";
const detail: PublicationDetail = {
  actorId: "admin-a",
  isAdmin: true,
  counselorId: "20000000-0000-4000-8000-000000000001",
  active: false,
  revision: 2,
  reviewToken: "a".repeat(32),
  approvalState: "approved",
  missing: [],
  weekly: [],
  exceptions: [],
  history: [],
  profile: {
    id: "20000000-0000-4000-8000-000000000001",
    name: "합성 상담사",
    title: "준비한 제목",
    specialty: "타로",
    introduction: "준비한 소개",
    photoUrl: null,
    price30min: 30000,
    region: "",
    fields: ["tarot"],
    methods: ["booking"],
    concernTags: [],
    styleTags: [],
    presence: "offline",
    todayAvailable: false,
    reviewCount: 0,
    averageRating: null,
    createdAt: "2026-10-28T00:00:00Z",
    updatedAt: null,
    revision: 2,
    cases: [],
    blogLinks: [],
  },
};
beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  mocks.admin = false;
  mocks.get.mockResolvedValue(detail);
  mocks.set.mockResolvedValue({ ...detail, active: true });
});
describe("publication review", () => {
  it("shows private preview and actual no-schedule state without owner activation controls", () => {
    render(
      <PublicationReview detail={{ ...detail, isAdmin: false }} manage={false} reload={vi.fn()} />,
    );
    expect(screen.getByRole("heading", { name: "비공개" })).toBeVisible();
    expect(
      screen.getByText("정기 일정이 없어요. 예약은 열려 있는 날짜와 시간에만 가능해요."),
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: "공개하기" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "고객 화면 보기" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "일정 관리" })).toHaveAttribute(
      "href",
      "/tarotist-availability",
    );
  });
  it("requires a reason and explicit confirmation, keeps failed inputs and reuses the request id", async () => {
    const reload = vi.fn();
    mocks.set.mockRejectedValueOnce(new Error("다시 시도해 주세요."));
    render(<PublicationReview detail={detail} manage reload={reload} />);
    fireEvent.click(screen.getByRole("button", { name: "공개하기" }));
    expect(screen.getByRole("button", { name: "공개하기" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("변경 사유"), {
      target: { value: "소개와 가격 확인 완료" },
    });
    fireEvent.click(screen.getByRole("button", { name: "공개하기" }));
    await screen.findByRole("alert");
    expect(screen.getByLabelText("변경 사유")).toHaveValue("소개와 가격 확인 완료");
    fireEvent.click(screen.getByRole("button", { name: "공개하기" }));
    await waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(mocks.set.mock.calls[0][0].data).toEqual(mocks.set.mock.calls[1][0].data);
    expect(mocks.set.mock.calls[0][0].data).toMatchObject({
      expectedRevision: 2,
      reviewToken: detail.reviewToken,
      confirmed: true,
    });
  });
  it("prevents incomplete publishing but allows stopping an incomplete public profile", () => {
    const view = render(
      <PublicationReview detail={{ ...detail, missing: ["소개 본문"] }} manage reload={vi.fn()} />,
    );
    expect(screen.getByRole("button", { name: "공개하기" })).toBeDisabled();
    view.rerender(
      <PublicationReview
        detail={{ ...detail, active: true, missing: ["소개 본문"] }}
        manage
        reload={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: "공개 중단" })).toBeEnabled();
  });
  it("does not expose workspace or fetch admin list to a non-admin", () => {
    render(<AdminPublicationPage />);
    expect(screen.getByRole("alert")).toHaveTextContent("관리자만 공개 상태");
    expect(mocks.list).not.toHaveBeenCalled();
  });
  it("masks old account data and ignores late publication loads", async () => {
    let resolveOld!: (value: PublicationDetail) => void;
    mocks.get.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveOld = resolve;
        }),
    );
    const view = render(
      <CounselorPublicationStatus actorId="admin-a" counselorId={detail.counselorId} manage />,
    );
    await waitFor(() => expect(mocks.get).toHaveBeenCalledOnce());
    mocks.get.mockRejectedValue(new Error("권한이 없습니다."));
    view.rerender(
      <CounselorPublicationStatus
        actorId="other-account"
        counselorId={detail.counselorId}
        manage
      />,
    );
    await screen.findByRole("alert");
    await act(async () => resolveOld(detail));
    expect(screen.queryByText("준비한 소개")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "공개하기" })).not.toBeInTheDocument();
  });
});
