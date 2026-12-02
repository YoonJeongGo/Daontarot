import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrialFlashSale } from "@/lib/trial-flash";
const mocks = vi.hoisted(() => ({
  owner: "10000000-0000-4000-8000-000000000001" as string | null,
  get: vi.fn(),
  list: vi.fn(),
  claim: vi.fn(),
  cancel: vi.fn(),
  management: vi.fn(),
  save: vi.fn(),
  publish: vi.fn(),
  audit: vi.fn(),
  publicGet: vi.fn(),
  browse: vi.fn(),
  library: vi.fn(),
  favorite: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({
  useAuth: () => ({ user: mocks.owner ? { id: mocks.owner } : null, loading: false }),
}));
vi.mock("./site-header", () => ({ SiteHeader: () => null }));
vi.mock("./site-footer", () => ({ SiteFooter: () => null }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children }: { to: string; children: import("react").ReactNode }) => (
    <a href={to}>{children}</a>
  ),
}));
vi.mock("./counselor-subscriptions", () => ({
  CounselorSubscriptionActions: () => <p>관심 알림</p>,
}));
vi.mock("@/lib/trial-flash.functions", () => ({
  trialFlashGetFn: mocks.get,
  trialFlashListFn: mocks.list,
  trialFlashClaimFn: mocks.claim,
  trialFlashCancelFn: mocks.cancel,
  trialFlashManagementFn: mocks.management,
  trialFlashSaveFn: mocks.save,
  trialFlashPublishFn: mocks.publish,
  trialFlashAuditFn: mocks.audit,
  getPublicTrialFlashFn: mocks.publicGet,
  browseTrialFlashFn: mocks.browse,
}));
vi.mock("@/lib/catalog.functions", () => ({
  getMyCounselorLibraryFn: mocks.library,
  setCounselorFavoriteFn: mocks.favorite,
}));
import { TrialFlashDetailPage, TrialFlashListPage, TrialFlashManagementPage } from "./trial-flash";
const owner = "10000000-0000-4000-8000-000000000001",
  saleId = "20000000-0000-4000-8000-000000000001";
const sale: TrialFlashSale = {
  id: saleId,
  seriesId: saleId,
  round: 1,
  counselorId: saleId,
  counselorName: "시험 선생님",
  title: "시험 재고",
  productCode: "booking_30",
  method: "booking",
  durationMin: 30,
  startsAt: "2026-01-01T00:00:00Z",
  endsAt: "2099-01-01T00:00:00Z",
  referencePrice: 50000,
  trialPrice: 1200,
  totalStock: 1,
  remaining: 1,
  perUserLimit: 1,
  holdMinutes: 2,
  published: true,
  revision: 1,
  phase: "available",
  testMode: true,
};
beforeEach(() => {
  vi.clearAllMocks();
  mocks.owner = owner;
  mocks.get.mockResolvedValue({ actorId: owner, sale, myHeld: 0 });
  mocks.list.mockResolvedValue({ actorId: owner, items: [], total: 0, page: 1, size: 20 });
  mocks.publicGet.mockResolvedValue({
    sale: { ...sale, photoUrl: null, fields: ["tarot"], reviewCount: 2, discountPercent: 97 },
    serverTime: "2026-01-02T00:00:00Z",
  });
  mocks.browse.mockResolvedValue({
    items: [],
    total: 0,
    page: 1,
    size: 20,
    serverTime: "2026-01-02T00:00:00Z",
  });
  mocks.library.mockResolvedValue({ actorId: owner, favorites: [] });
});
describe("trial stock visible flow and private state", () => {
  it("shows public detail while requiring login before any protected trial request", async () => {
    mocks.owner = null;
    render(<TrialFlashDetailPage saleId={saleId} />);
    expect(await screen.findByRole("link", { name: "로그인" })).toHaveAttribute(
      "href",
      `/login?redirectTo=${encodeURIComponent(`/trial-deals/${saleId}?page=1`)}`,
    );
    expect(mocks.get).not.toHaveBeenCalled();
    expect(mocks.publicGet).toHaveBeenCalledWith({ data: { id: saleId } });
    expect(screen.getByText("시험 재고")).toBeInTheDocument();
    expect(screen.getByText(/후기 2개/)).toBeInTheDocument();
  });
  it("sends quantity only, keeps pending single and displays server result", async () => {
    let finish!: (value: unknown) => void;
    mocks.claim.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    render(<TrialFlashDetailPage saleId={saleId} />);
    const button = await screen.findByRole("button", { name: "시험 신청" });
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(mocks.claim).toHaveBeenCalledTimes(1));
    expect(mocks.claim.mock.calls[0][0].data).toMatchObject({ saleId, quantity: 1 });
    expect(mocks.claim.mock.calls[0][0].data).not.toHaveProperty("price");
    expect(button).toBeDisabled();
    await act(async () => finish({ actorId: owner, claim: { id: saleId, quantity: 1 } }));
    expect(await screen.findByText(/1개를 확보했어요/)).toBeInTheDocument();
  });
  it("does not offer a fresh request for sold-out stock", async () => {
    mocks.get.mockResolvedValue({
      actorId: owner,
      sale: { ...sale, phase: "sold_out", remaining: 0 },
      myHeld: 0,
    });
    mocks.publicGet.mockResolvedValue({
      sale: {
        ...sale,
        photoUrl: null,
        fields: ["tarot"],
        reviewCount: 2,
        discountPercent: 97,
        phase: "sold_out",
        remaining: 0,
      },
      serverTime: "2026-01-02T00:00:00Z",
    });
    render(<TrialFlashDetailPage saleId={saleId} />);
    expect(await screen.findByRole("button", { name: "시험 신청" })).toBeDisabled();
    expect(screen.getByText(/매진.*남은 수량 0개/)).toBeInTheDocument();
  });
  it("keeps public details but masks private claims after account change and rejects mismatched actor data", async () => {
    const view = render(<TrialFlashDetailPage saleId={saleId} />);
    await screen.findByText("시험 재고");
    mocks.owner = "10000000-0000-4000-8000-000000000002";
    view.rerender(<TrialFlashDetailPage saleId={saleId} />);
    expect(screen.getByText("시험 재고")).toBeInTheDocument();
    expect(screen.queryByTestId("trial-claim-form")).not.toBeInTheDocument();
    expect(
      (await screen.findByText("다시 로그인해 주세요.")).closest('[role="alert"]'),
    ).not.toBeNull();
  });
  it("opens an anonymous sold-out area with login return links, not protected claim reads", async () => {
    mocks.owner = null;
    mocks.browse.mockResolvedValue({
      items: [
        {
          ...sale,
          photoUrl: null,
          fields: ["tarot"],
          reviewCount: 0,
          discountPercent: null,
          referencePrice: null,
          phase: "sold_out",
          remaining: 0,
        },
      ],
      total: 1,
      page: 1,
      size: 20,
      serverTime: "2026-01-02T00:00:00Z",
    });
    render(<TrialFlashListPage />);
    expect(await screen.findByRole("region", { name: "매진 선생님" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "알림 받기" })).toHaveAttribute(
      "href",
      `/login?redirectTo=${encodeURIComponent(`/trial-deals/${saleId}?page=1`)}`,
    );
    expect(screen.getByRole("link", { name: "찜하기" })).toHaveAttribute(
      "href",
      `/login?redirectTo=${encodeURIComponent(`/trial-deals/${saleId}?page=1`)}`,
    );
    expect(screen.queryByText(/할인/)).not.toBeInTheDocument();
    expect(mocks.list).not.toHaveBeenCalled();
    expect(mocks.get).not.toHaveBeenCalled();
  });
  it("adds the counselor to the existing favorites ledger and verifies current ownership", async () => {
    mocks.favorite.mockResolvedValue({ actorId: owner, changed: true });
    render(<TrialFlashDetailPage saleId={saleId} />);
    fireEvent.click(await screen.findByRole("button", { name: "찜하기" }));
    await waitFor(() =>
      expect(mocks.favorite).toHaveBeenCalledWith({
        data: { counselorId: saleId, favorite: true },
      }),
    );
  });
  it("shows the owner snapshot for a hidden sale without exposing a live detail link", async () => {
    mocks.list.mockResolvedValue({
      actorId: owner,
      items: [
        {
          id: saleId,
          saleId,
          quantity: 1,
          snapshot: sale,
          status: "cancelled",
          revision: 2,
          expiresAt: sale.endsAt,
          saleAvailable: false,
        },
      ],
      total: 1,
      page: 1,
      size: 20,
    });
    render(<TrialFlashListPage mine />);
    await screen.findByText("시험 재고");
    expect(screen.getByText(/신청 당시 1,200원/)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "시험 특가 보기" })).not.toBeInTheDocument();
  });
  it("uses explicit manager input and safe permission failure", async () => {
    mocks.management.mockRejectedValue(new Error("이 작업을 할 권한이 없어요."));
    render(<TrialFlashManagementPage />);
    expect(await screen.findByRole("alert")).toHaveTextContent("이 작업을 할 권한이 없어요.");
    expect(screen.queryByTestId("trial-sale-editor")).not.toBeInTheDocument();
  });
});
