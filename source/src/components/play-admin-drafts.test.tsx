import type { ReactNode } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PlayCatalogItem } from "@/lib/play-content";

const mocks = vi.hoisted(() => ({
  userId: "admin-a" as string | null,
  loading: false,
  isAdmin: true,
  sessionVerified: true,
  catalog: vi.fn(),
  save: vi.fn(),
}));
vi.mock("@tanstack/react-router", () => ({
  useBlocker: vi.fn(),
  useNavigate: () => vi.fn(),
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
}));
vi.mock("@/hooks/use-admin-access", () => ({
  useAdminAccess: () => ({
    userId: mocks.userId,
    loading: mocks.loading,
    isAdmin: !mocks.loading && mocks.isAdmin,
    sessionVerified: !mocks.loading && mocks.sessionVerified,
  }),
}));
vi.mock("@/lib/auth", () => ({ useAuth: () => ({ user: null, loading: false }) }));
vi.mock("@/components/site-header", () => ({ SiteHeader: () => null }));
vi.mock("@/components/site-footer", () => ({ SiteFooter: () => null }));
vi.mock("@/lib/play.functions", () => ({
  playAdminCatalogFn: mocks.catalog,
  playCatalogSaveFn: mocks.save,
  playCatalogFn: vi.fn(),
  playGetSessionFn: vi.fn(),
  playMySessionsFn: vi.fn(),
  playSaveFn: vi.fn(),
  videoChoiceSaveFn: vi.fn(),
  playDeleteSessionFn: vi.fn(),
}));
vi.mock("@/lib/videos.functions", () => ({ videoChoiceContextFn: vi.fn() }));
import { PlayAdminPage } from "./play-view";

const items: PlayCatalogItem[] = [
  {
    key: "relationship",
    title: "첫 선택 이야기",
    introduction: "첫 저장 소개",
    category: "story",
    engine: "choice",
    sortOrder: 1,
    availability: "ready",
    enabled: true,
    visible: true,
    revision: 4,
  },
  {
    key: "forest-story",
    title: "두 번째 선택 이야기",
    introduction: "두 번째 저장 소개",
    category: "story",
    engine: "choice",
    sortOrder: 2,
    availability: "ready",
    enabled: true,
    visible: true,
    revision: 7,
  },
];
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}
async function open() {
  const view = render(<PlayAdminPage />);
  await screen.findByRole("heading", { name: items[0].title });
  const forms = items.map(
    (item) => screen.getByRole("heading", { name: item.title }).closest("form")!,
  );
  return { ...view, forms };
}
function edit(form: HTMLElement, index: number) {
  const row = within(form);
  fireEvent.change(row.getByRole("textbox", { name: "이름" }), {
    target: { value: `미저장 이름 ${index}` },
  });
  fireEvent.change(row.getByRole("textbox", { name: "소개" }), {
    target: { value: `미저장 소개 ${index}` },
  });
  fireEvent.change(row.getByRole("textbox", { name: "변경 사유" }), {
    target: { value: `미저장 변경 사유 ${index}` },
  });
  fireEvent.change(row.getByRole("spinbutton", { name: "표시 순서" }), {
    target: { value: 10 + index },
  });
  fireEvent.click(row.getByRole("checkbox", { name: "목록에 표시" }));
}
function expectDraft(form: HTMLElement, index: number) {
  const row = within(form);
  expect(row.getByRole("textbox", { name: "이름" })).toHaveValue(`미저장 이름 ${index}`);
  expect(row.getByRole("textbox", { name: "소개" })).toHaveValue(`미저장 소개 ${index}`);
  expect(row.getByRole("textbox", { name: "변경 사유" })).toHaveValue(`미저장 변경 사유 ${index}`);
  expect(row.getByRole("spinbutton", { name: "표시 순서" })).toHaveValue(10 + index);
  expect(row.getByRole("checkbox", { name: "목록에 표시" })).not.toBeChecked();
}
beforeEach(() => {
  vi.restoreAllMocks();
  mocks.catalog.mockReset().mockResolvedValue({ items });
  mocks.save.mockReset().mockResolvedValue({});
  mocks.userId = "admin-a";
  mocks.loading = false;
  mocks.isAdmin = true;
  mocks.sessionVerified = true;
  sessionStorage.clear();
});

describe("play catalog drafts during permission verification", () => {
  it("does not mount or request management data before the first verified admin result", async () => {
    mocks.loading = true;
    const view = render(<PlayAdminPage />);
    expect(screen.getByRole("status")).toHaveTextContent("권한 확인 중입니다.");
    expect(mocks.catalog).not.toHaveBeenCalled();
    mocks.loading = false;
    mocks.sessionVerified = false;
    view.rerender(<PlayAdminPage />);
    expect(screen.getByText("관리자만 이용할 수 있습니다.")).toBeVisible();
    expect(mocks.catalog).not.toHaveBeenCalled();
  });

  it("retains both complete drafts as hidden inert disabled DOM and restores only the previous focus", async () => {
    const { forms, rerender } = await open();
    forms.forEach(edit);
    const focused = within(forms[1]).getByRole("textbox", { name: "소개" });
    focused.focus();
    mocks.loading = true;
    rerender(<PlayAdminPage />);
    expect(screen.queryByRole("textbox", { name: "이름" })).not.toBeInTheDocument();
    forms.forEach((form) => {
      expect(form.isConnected).toBe(true);
      expect(form.closest("[hidden][inert]")).not.toBeNull();
      expect(form.querySelector("input")).toBeDisabled();
      fireEvent.submit(form);
    });
    expect(mocks.save).not.toHaveBeenCalled();
    // jsdom does not move focus when a native hidden subtree is masked.
    focused.blur();
    mocks.loading = false;
    rerender(<PlayAdminPage />);
    forms.forEach(expectDraft);
    expect(focused).toHaveFocus();
    expect(mocks.catalog).toHaveBeenCalledTimes(1);
  });

  it("does not steal a different connected control's focus when verification finishes", async () => {
    const { forms, rerender } = await open();
    edit(forms[0], 0);
    within(forms[0]).getByRole("textbox", { name: "소개" }).focus();
    mocks.loading = true;
    rerender(<PlayAdminPage />);
    const other = screen.getByRole("link", { name: "관리자로" });
    other.focus();
    mocks.loading = false;
    rerender(<PlayAdminPage />);
    expect(other).toHaveFocus();
    expectDraft(forms[0], 0);
  });

  it.each(["logout", "role-denial", "session-denial"] as const)(
    "discards drafts on %s and does not restore them if the same account later verifies again",
    async (condition) => {
      const { forms, rerender } = await open();
      forms.forEach(edit);
      if (condition === "logout") mocks.userId = null;
      if (condition === "role-denial") mocks.isAdmin = false;
      if (condition === "session-denial") mocks.sessionVerified = false;
      rerender(<PlayAdminPage />);
      forms.forEach((form) => expect(form.isConnected).toBe(false));
      expect(screen.queryByRole("textbox", { name: "이름" })).not.toBeInTheDocument();
      mocks.userId = "admin-a";
      mocks.isAdmin = true;
      mocks.sessionVerified = true;
      rerender(<PlayAdminPage />);
      await waitFor(() =>
        expect(screen.getAllByRole("textbox", { name: "이름" })[0]).toHaveValue(items[0].title),
      );
      expect(screen.getAllByRole("textbox", { name: "변경 사유" })[0]).toHaveValue("");
      expect(mocks.save).not.toHaveBeenCalled();
    },
  );

  it("discards immediately for a different actor even while that actor's access is loading", async () => {
    const { forms, rerender } = await open();
    forms.forEach(edit);
    mocks.loading = true;
    mocks.userId = "admin-b";
    rerender(<PlayAdminPage />);
    forms.forEach((form) => expect(form.isConnected).toBe(false));
    expect(mocks.catalog).toHaveBeenCalledTimes(1);
    mocks.loading = false;
    rerender(<PlayAdminPage />);
    await waitFor(() =>
      expect(screen.getAllByRole("textbox", { name: "이름" })[0]).toHaveValue(items[0].title),
    );
    expect(mocks.catalog).toHaveBeenCalledTimes(2);
  });

  it("ignores an old actor's late catalog read after a different admin has loaded", async () => {
    const pending = deferred<{ items: PlayCatalogItem[] }>();
    mocks.catalog.mockReset().mockReturnValueOnce(pending.promise).mockResolvedValue({ items });
    const view = render(<PlayAdminPage />);
    await waitFor(() => expect(mocks.catalog).toHaveBeenCalledTimes(1));
    mocks.userId = "admin-b";
    view.rerender(<PlayAdminPage />);
    await screen.findByRole("heading", { name: items[0].title });
    await act(async () => pending.resolve({ items: [{ ...items[0], title: "이전 계정 응답" }] }));
    expect(screen.queryByRole("heading", { name: "이전 계정 응답" })).not.toBeInTheDocument();
    expect(screen.getAllByRole("textbox", { name: "이름" })[0]).toHaveValue(items[0].title);
  });

  it("keeps a failed save's inputs and passes the existing revision and request ID on an explicit retry", async () => {
    mocks.save.mockRejectedValueOnce(new Error("변경을 확인하지 못했습니다."));
    const { forms } = await open();
    edit(forms[0], 0);
    fireEvent.submit(forms[0]);
    await screen.findByText("변경을 확인하지 못했습니다.");
    expectDraft(forms[0], 0);
    expect(mocks.save).toHaveBeenCalledTimes(1);
    const initialRequest = mocks.save.mock.calls[0][0].data;
    expect(initialRequest).toMatchObject({
      key: items[0].key,
      title: "미저장 이름 0",
      revision: 4,
    });
    expect(initialRequest.requestId).toMatch(/^[\da-f-]{36}$/i);
    fireEvent.submit(forms[0]);
    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(2));
    expect(mocks.save.mock.calls[1][0].data).toEqual(initialRequest);
  });

  it("reloads the saved row while retaining an independent unsaved row", async () => {
    const { forms } = await open();
    forms.forEach(edit);
    mocks.catalog.mockResolvedValue({
      items: [
        { ...items[0], title: "미저장 이름 0", introduction: "미저장 소개 0", revision: 5 },
        items[1],
      ],
    });
    fireEvent.submit(forms[0]);
    await screen.findByRole("heading", { name: "미저장 이름 0" });
    expect(forms[0].isConnected).toBe(false);
    expect(forms[1].isConnected).toBe(true);
    expectDraft(forms[1], 1);
    expect(mocks.save).toHaveBeenCalledTimes(1);
  });

  it("does not let an old actor's pending save success refresh or overwrite a new actor's editor", async () => {
    const pending = deferred<object>();
    mocks.save.mockReturnValue(pending.promise);
    const { forms, rerender } = await open();
    edit(forms[0], 0);
    fireEvent.submit(forms[0]);
    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
    mocks.userId = "admin-b";
    rerender(<PlayAdminPage />);
    await waitFor(() =>
      expect(screen.getAllByRole("textbox", { name: "이름" })[0]).toHaveValue(items[0].title),
    );
    await act(async () => pending.resolve({}));
    expect(mocks.catalog).toHaveBeenCalledTimes(2);
    expect(screen.getAllByRole("textbox", { name: "변경 사유" })[0]).toHaveValue("");
  });
});
