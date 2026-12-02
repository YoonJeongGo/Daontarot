import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createHash, webcrypto } from "node:crypto";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  user: { id: "owner-a" } as { id: string } | null,
  authError: null as string | null,
  retry: vi.fn(),
  get: vi.fn(),
  save: vi.fn(),
  connections: vi.fn(),
  list: vi.fn(),
  create: vi.fn(),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
}));
vi.mock("@/lib/auth", () => ({
  useAuth: () => ({
    user: mocks.user,
    loading: false,
    error: mocks.authError,
    retryConnection: mocks.retry,
  }),
}));
vi.mock("@/hooks/use-admin-access", () => ({
  useAdminAccess: () => ({ isAdmin: false, loading: false }),
}));
vi.mock("@/components/site-header", () => ({ SiteHeader: () => <header /> }));
vi.mock("@/components/site-footer", () => ({ SiteFooter: () => <footer /> }));
vi.mock("@/lib/member-settings.functions", () => ({
  getMemberPreferencesFn: mocks.get,
  saveMemberPreferencesFn: mocks.save,
  getSocialConnectionsFn: mocks.connections,
  listWithdrawalsFn: mocks.list,
  listAdminWithdrawalsFn: mocks.list,
  requestWithdrawalFn: mocks.create,
  getWithdrawalFn: vi.fn(),
  updateWithdrawalFn: vi.fn(),
  reviewWithdrawalFn: vi.fn(),
}));
import {
  AccountPreferencesPanel,
  AccountSettingsPage,
  AdminAccountRequestsPage,
} from "./member-settings";
const defaults = {
  bookingEmail: true,
  readingEmail: true,
  marketingEmail: false,
  revision: 0,
  deliveryVerified: false,
};
beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  mocks.user = { id: "owner-a" };
  mocks.authError = null;
  mocks.get.mockResolvedValue(defaults);
  mocks.save.mockResolvedValue({ ...defaults, revision: 1 });
  mocks.connections.mockResolvedValue([
    {
      provider: "apple",
      label: "Apple",
      linked: false,
      status: "BLOCKED",
      reason: "연결 설정이 필요합니다.",
    },
  ]);
  mocks.list.mockResolvedValue({ items: [], page: 1, total: 0, size: 20 });
});
describe("member account UI", () => {
  it.each([AccountSettingsPage, AccountPreferencesPanel])(
    "offers connection recovery before presenting private account controls or a guest login",
    (Page) => {
      mocks.authError = "계정 연결 오류";
      const view = render(<Page />);
      fireEvent.click(screen.getByRole("button", { name: "로그인 연결 다시 확인" }));
      expect(mocks.retry).toHaveBeenCalledOnce();
      expect(screen.queryByRole("link", { name: "로그인" })).toBeNull();
      expect(mocks.get).not.toHaveBeenCalled();
      expect(mocks.list).not.toHaveBeenCalled();
      mocks.authError = null;
      mocks.user = null;
      view.rerender(<Page />);
      expect(screen.getByRole("link", { name: "로그인" })).toBeVisible();
    },
  );
  it("reuses an outstanding preference request saved before the actor check was introduced", async () => {
    const id = "10000000-0000-4000-8000-000000000042";
    const prior = {
      bookingEmail: true,
      readingEmail: true,
      marketingEmail: true,
      expectedRevision: 0,
    };
    const key = "daon:support:request:owner-a:member-preferences";
    const fingerprint = createHash("sha256").update(JSON.stringify(prior)).digest("hex");
    vi.stubGlobal("crypto", webcrypto);
    try {
      sessionStorage.setItem(key, JSON.stringify({ id, fingerprint }));
      render(<AccountPreferencesPanel />);
      fireEvent.click(await screen.findByTestId("member-pref-marketing"));
      fireEvent.click(screen.getByTestId("member-prefs-save"));
      await waitFor(() =>
        expect(mocks.save).toHaveBeenCalledExactlyOnceWith({
          data: { ...prior, expectedActor: "owner-a", requestId: id },
        }),
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it("saves independent preferences and rereads server state", async () => {
    render(<AccountPreferencesPanel />);
    await screen.findByTestId("member-pref-marketing");
    fireEvent.click(screen.getByTestId("member-pref-marketing"));
    const policy = screen.getByRole("link", { name: "마케팅 수신 정책 (새 창)" });
    expect(policy).toHaveAttribute("href", "/policies?policy=marketing");
    expect(policy).toHaveAttribute("target", "_blank");
    expect(mocks.save).not.toHaveBeenCalled();
    mocks.get.mockResolvedValue({ ...defaults, marketingEmail: true, revision: 1 });
    fireEvent.click(screen.getByTestId("member-prefs-save"));
    await waitFor(() => expect(mocks.save).toHaveBeenCalledOnce());
    expect(mocks.save.mock.calls[0][0].data).toMatchObject({
      expectedActor: "owner-a",
      bookingEmail: true,
      readingEmail: true,
      marketingEmail: true,
      expectedRevision: 0,
    });
    await waitFor(() => expect(mocks.get).toHaveBeenCalledTimes(2));
    expect(await screen.findByTestId("member-pref-marketing")).toBeChecked();
    fireEvent.click(screen.getByTestId("member-pref-booking"));
    fireEvent.click(screen.getByTestId("member-prefs-save"));
    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(2));
    expect(mocks.save.mock.calls[1][0].data).toMatchObject({
      expectedRevision: 1,
      bookingEmail: false,
      marketingEmail: true,
    });
    expect(screen.getByText(/푸시 알림 설정은 지원하지/)).toBeVisible();
    expect(screen.queryByText(/서버 저장 버전/)).not.toBeInTheDocument();
  });
  it("retains failed input and request id on retry, while blocking duplicate submit", async () => {
    mocks.save.mockRejectedValueOnce(new Error("다른 변경이 먼저 저장되었습니다."));
    render(<AccountPreferencesPanel />);
    await screen.findByTestId("member-pref-marketing");
    fireEvent.click(screen.getByTestId("member-pref-marketing"));
    fireEvent.click(screen.getByTestId("member-prefs-save"));
    await screen.findByRole("alert");
    expect(screen.getByTestId("member-pref-marketing")).toBeChecked();
    fireEvent.click(screen.getByTestId("member-prefs-save"));
    fireEvent.click(screen.getByTestId("member-prefs-save"));
    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(2));
    expect(mocks.save.mock.calls[0][0].data.requestId).toBe(
      mocks.save.mock.calls[1][0].data.requestId,
    );
  });
  it("hides old account data immediately and ignores a late preference response", async () => {
    let resolveOld!: (value: typeof defaults) => void;
    mocks.get.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveOld = resolve;
        }),
    );
    const view = render(<AccountPreferencesPanel />);
    await waitFor(() => expect(mocks.get).toHaveBeenCalledOnce());
    mocks.user = { id: "owner-b" };
    mocks.get.mockResolvedValue({ ...defaults, bookingEmail: false });
    view.rerender(<AccountPreferencesPanel />);
    await screen.findByTestId("member-pref-booking");
    await act(async () => resolveOld({ ...defaults, marketingEmail: true }));
    expect(screen.getByTestId("member-pref-booking")).not.toBeChecked();
    expect(screen.getByTestId("member-pref-marketing")).not.toBeChecked();
    mocks.user = null;
    view.rerender(<AccountPreferencesPanel />);
    expect(screen.queryByTestId("member-pref-booking")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "로그인" })).toBeVisible();
  });
  it("keeps account deletion distinct from review and requires explicit confirmation", async () => {
    render(<AccountSettingsPage />);
    await screen.findByTestId("member-withdrawal-submit");
    expect(screen.getByTestId("member-withdrawal-submit")).toBeDisabled();
    fireEvent.change(screen.getByTestId("member-withdrawal-reason"), {
      target: { value: "합성 신청 사유" },
    });
    expect(screen.getByTestId("member-withdrawal-submit")).toBeDisabled();
    fireEvent.click(screen.getByTestId("member-withdrawal-confirm"));
    expect(screen.getByTestId("member-withdrawal-submit")).toBeEnabled();
    expect(screen.getByTestId("member-withdrawal-boundary")).toHaveTextContent(
      "계정·자료 삭제와 로그인 차단은 지원하지 않아요",
    );
    expect(await screen.findByRole("button", { name: "추가 연결 미지원" })).toBeDisabled();
  });
  it("does not request admin data without the verified admin role", () => {
    render(<AdminAccountRequestsPage />);
    expect(screen.getByRole("alert")).toHaveTextContent("관리자만");
    expect(mocks.list).not.toHaveBeenCalled();
  });
});
