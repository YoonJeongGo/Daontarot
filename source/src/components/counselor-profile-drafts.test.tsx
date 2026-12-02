import { useEffect, useState, type ReactNode } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CatalogManagement } from "@/lib/catalog.types";
import type { CatalogExtensionManagement } from "@/lib/catalog-discovery";
import { catalogManagementNotices } from "@/lib/catalog-management-feedback";

type Guard = { shouldBlockFn: () => boolean; enableBeforeUnload: () => boolean; disabled: boolean };
const m = vi.hoisted(() => ({
  user: { id: "10000000-0000-4000-8000-000000000001" } as { id: string } | null,
  loading: false,
  search: {} as { counselorId?: string },
  page: "/counselor-profile",
  refresh: (() => {}) as () => void,
  guard: null as Guard | null,
  navigate: vi.fn(),
  get: vi.fn(),
  save: vi.fn(),
  getFaq: vi.fn(),
  saveFaq: vi.fn(),
  publishFaq: vi.fn(),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: Record<string, unknown>) => ({
    ...options,
    useSearch: () => m.search,
  }),
  useNavigate: () => m.navigate,
  useBlocker: (options: Guard) => {
    m.guard = options;
    useEffect(
      () => () => {
        if (m.guard?.shouldBlockFn === options.shouldBlockFn) m.guard = null;
      },
      [options.shouldBlockFn],
    );
  },
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
}));
vi.mock("@/lib/auth", () => ({ useAuth: () => ({ user: m.user, loading: m.loading }) }));
vi.mock("@/components/site-header", () => ({
  SiteHeader: () => (
    <button onClick={() => void m.navigate({ to: "/dashboard" })}>업무 메뉴</button>
  ),
}));
vi.mock("@/components/site-footer", () => ({ SiteFooter: () => null }));
vi.mock("@/components/counselor-publication", () => ({ CounselorPublicationStatus: () => null }));
vi.mock("@/lib/catalog.functions", () => ({
  getCatalogManagementFn: m.get,
  saveCounselorProfileFn: m.save,
}));
vi.mock("@/lib/catalog-discovery.functions", () => ({
  getCatalogExtensionManagementFn: m.getFaq,
  saveCatalogExtensionsFn: m.saveFaq,
  publishCatalogFaqsFn: m.publishFaq,
  getCatalogExtensionsFn: vi.fn(),
}));
import { CounselorProfileManagementPage } from "@/routes/counselor-profile";

const actor = "10000000-0000-4000-8000-000000000001";
const a = "20000000-0000-4000-8000-000000000001",
  b = "20000000-0000-4000-8000-000000000002";
function management(id: string): CatalogManagement {
  return {
    actorId: actor,
    isAdmin: true,
    counselors: [
      { id: a, name: "가온" },
      { id: b, name: "나래" },
    ],
    selected: {
      id,
      name: id === a ? "가온" : "나래",
      title: "소개",
      specialty: "타로",
      photoUrl: null,
      price30min: 10000,
      region: "서울",
      fields: ["tarot"],
      methods: ["booking"],
      concernTags: ["진로"],
      styleTags: ["차분함"],
      introduction: id === a ? "가온 저장 소개" : "나래 저장 소개",
      cases: [{ title: "사례", body: "익명 사례 내용" }],
      blogLinks: [
        {
          id:
            id === a
              ? "40000000-0000-4000-8000-000000000001"
              : "40000000-0000-4000-8000-000000000002",
          revision: 1,
          label: "소개",
          url: "https://example.invalid/intro",
          hidden: false,
          moderationRevision: 0,
        },
      ],
      presence: "offline",
      todayAvailable: false,
      reviewCount: 0,
      averageRating: null,
      createdAt: "2026-11-02T00:00:00Z",
      updatedAt: null,
      revision: 1,
    },
  };
}
function faq(id: string): CatalogExtensionManagement {
  return {
    actorId: actor,
    counselorId: id,
    area: "seoul",
    revision: 1,
    publicationRevision: 0,
    published: false,
    faqs: [
      { question: "질문 하나", answer: "답변 하나" },
      { question: "질문 둘", answer: "답변 둘" },
    ],
  };
}
let profiles: Map<string, CatalogManagement>, faqs: Map<string, CatalogExtensionManagement>;
function Harness() {
  const [, update] = useState(0);
  m.refresh = () => update((n) => n + 1);
  return m.page === "/counselor-profile" ? <CounselorProfileManagementPage /> : <h1>업무 화면</h1>;
}
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}
async function ready() {
  render(<Harness />);
  await screen.findByDisplayValue("답변 하나");
  return screen.getByRole("textbox", { name: "상세 소개" });
}
const switchTo = (id: string) =>
  fireEvent.change(screen.getByRole("combobox", { name: "관리할 상담사" }), {
    target: { value: id },
  });
beforeEach(() => {
  vi.clearAllMocks();
  m.user = { id: actor };
  m.loading = false;
  m.search = { counselorId: a };
  m.page = "/counselor-profile";
  m.guard = null;
  profiles = new Map([
    [a, management(a)],
    [b, management(b)],
  ]);
  faqs = new Map([
    [a, faq(a)],
    [b, faq(b)],
  ]);
  m.get.mockImplementation(async ({ data }) =>
    structuredClone(profiles.get(data.counselorId ?? a)),
  );
  m.getFaq.mockImplementation(async ({ data }) => structuredClone(faqs.get(data.counselorId)));
  m.save.mockImplementation(async ({ data }) => {
    const next = {
      ...profiles.get(data.counselorId)!,
      selected: {
        ...profiles.get(data.counselorId)!.selected!,
        ...data,
        revision: data.revision + 1,
      },
    };
    profiles.set(data.counselorId, next);
    return structuredClone(next);
  });
  m.saveFaq.mockImplementation(async ({ data }) => {
    const next = { ...faqs.get(data.counselorId)!, ...data, revision: data.revision + 1 };
    faqs.set(data.counselorId, next);
    return structuredClone(next);
  });
  m.navigate.mockImplementation(async (options) => {
    if (m.guard && !m.guard.disabled && m.guard.shouldBlockFn()) return;
    m.page = options.to;
    m.search = options.search ?? {};
    m.refresh();
  });
});
afterEach(() => vi.restoreAllMocks());

describe("one counselor scope with independent profile and FAQ drafts", () => {
  it("reorders exact duplicate links by identity without submitting moderation state or clearing FAQ input", async () => {
    const first = profiles.get(a)!.selected!.blogLinks[0];
    profiles.get(a)!.selected!.blogLinks = [
      { ...first, hidden: true, moderationRevision: 2 },
      { ...first, id: "40000000-0000-4000-8000-000000000003", revision: 4 },
    ];
    m.save.mockImplementation(async ({ data }) => {
      const prior = profiles.get(a)!;
      const next = {
        ...prior,
        selected: {
          ...prior.selected!,
          ...data,
          revision: data.revision + 1,
          blogLinks: data.blogLinks.map((item: { id: string }) => ({
            ...prior.selected!.blogLinks.find((link) => link.id === item.id),
            ...item,
          })),
        },
      };
      profiles.set(a, next);
      return structuredClone(next);
    });
    await ready();
    expect(screen.getByText("비공개 링크")).toBeVisible();
    const before = screen.getByRole("textbox", { name: "링크 1 제목" });
    fireEvent.change(screen.getByDisplayValue("답변 하나"), {
      target: { value: "보존할 FAQ 초안" },
    });
    fireEvent.click(screen.getByRole("button", { name: "링크 1 아래로" }));
    expect(screen.getByRole("textbox", { name: "링크 2 제목" })).toBe(before);
    fireEvent.click(screen.getByRole("button", { name: "소개 저장" }));
    await screen.findByText("소개를 저장하고 저장된 내용을 다시 확인했습니다.");
    expect(m.save.mock.calls[0][0].data.blogLinks).toEqual([
      {
        id: "40000000-0000-4000-8000-000000000003",
        revision: 4,
        label: "소개",
        url: "https://example.invalid/intro",
      },
      { id: first.id, revision: 1, label: "소개", url: "https://example.invalid/intro" },
    ]);
    expect(screen.getByDisplayValue("보존할 FAQ 초안")).toBeVisible();
    expect(m.guard?.enableBeforeUnload()).toBe(true);
  });
  it("matches a lost profile response against server-issued link ids without claiming request attribution", async () => {
    await ready();
    fireEvent.change(screen.getByRole("textbox", { name: "링크 1 제목" }), {
      target: { value: "새 제목" },
    });
    fireEvent.click(screen.getByRole("button", { name: "외부 링크 추가" }));
    fireEvent.change(screen.getByRole("textbox", { name: "링크 2 제목" }), {
      target: { value: "새 링크" },
    });
    fireEvent.change(screen.getByRole("textbox", { name: "링크 2 HTTPS 주소" }), {
      target: { value: "https://example.invalid/new" },
    });
    m.save.mockImplementation(async ({ data }) => {
      profiles.set(a, {
        ...profiles.get(a)!,
        selected: {
          ...profiles.get(a)!.selected!,
          ...data,
          revision: 2,
          blogLinks: data.blogLinks.map(
            (link: { id?: string; revision?: number; label: string; url: string }) => ({
              ...link,
              id: link.id ?? "40000000-0000-4000-8000-000000000004",
              revision: link.id ? 2 : 1,
              hidden: false,
              moderationRevision: 0,
            }),
          ),
        },
      });
      throw Error(catalogManagementNotices.unknown);
    });
    fireEvent.click(screen.getByRole("button", { name: "소개 저장" }));
    await screen.findByText("현재 저장본이 입력 내용과 일치합니다.");
    expect(m.save).toHaveBeenCalledTimes(1);
    expect(m.save.mock.calls[0][0].data.blogLinks[1]).toEqual({
      label: "새 링크",
      url: "https://example.invalid/new",
    });
    expect(m.guard?.enableBeforeUnload()).toBe(false);
    expect(screen.queryByRole("button", { name: "저장 상태 확인" })).not.toBeInTheDocument();
  });
  it("does not match an existing link id replaced by a same-content different link after an uncertain save", async () => {
    await ready();
    fireEvent.change(screen.getByRole("textbox", { name: "링크 1 제목" }), {
      target: { value: "고정 대상 제목" },
    });
    m.save.mockImplementation(async ({ data }) => {
      profiles.set(a, {
        ...profiles.get(a)!,
        selected: {
          ...profiles.get(a)!.selected!,
          ...data,
          revision: 2,
          blogLinks: [
            {
              ...data.blogLinks[0],
              id: "40000000-0000-4000-8000-000000000099",
              revision: 1,
              hidden: false,
              moderationRevision: 0,
            },
          ],
        },
      });
      throw Error(catalogManagementNotices.unknown);
    });
    fireEvent.click(screen.getByRole("button", { name: "소개 저장" }));
    await screen.findByRole("button", { name: "저장 상태 확인" });
    expect(screen.queryByText("현재 저장본이 입력 내용과 일치합니다.")).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "링크 1 제목" })).toHaveValue("고정 대상 제목");
    expect(m.save).toHaveBeenCalledTimes(1);
  });
  it.each([
    ["공개 활동 지역", "부산"],
    ["고민 주제 태그 (쉼표 구분, 최대 10개)", "관계, 진로"],
    ["상담 스타일 태그 (쉼표 구분, 최대 8개)", "구체적, 차분함"],
    ["프로필 사진 HTTPS 주소 (선택)", "https://example.invalid/photo.jpg"],
    ["사례 1 제목", "새 사례 제목"],
    ["사례 1 내용", "새 사례 내용"],
    ["링크 1 제목", "새 링크 제목"],
    ["링크 1 HTTPS 주소", "https://example.invalid/new"],
  ])("tracks the actual editable field %s", async (label, value) => {
    await ready();
    expect(m.guard?.enableBeforeUnload()).toBe(false);
    fireEvent.change(
      screen.getByLabelText((text) => text.startsWith(label)),
      { target: { value } },
    );
    expect(m.guard?.enableBeforeUnload()).toBe(true);
  });
  it("ignores normalization whitespace and server key order, timestamp or revision alone", async () => {
    await ready();
    fireEvent.change(screen.getByLabelText("고민 주제 태그 (쉼표 구분, 최대 10개)"), {
      target: { value: " 진로 , " },
    });
    expect(m.guard?.enableBeforeUnload()).toBe(false);
    const original = management(a);
    m.get.mockResolvedValueOnce({
      ...original,
      selected: {
        ...original.selected,
        revision: 9,
        cases: [{ body: "익명 사례 내용", title: "사례" }],
        updatedAt: "2026-11-02T01:00:00Z",
      },
    });
    fireEvent(window, new Event("focus"));
    await waitFor(() => expect(screen.getByRole("textbox", { name: "상세 소개" })).toBeVisible());
    expect(m.guard?.enableBeforeUnload()).toBe(false);
  });
  it("moves clean scopes without a warning and loads only the exact new counselor", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    await ready();
    switchTo(b);
    await screen.findByRole("heading", { name: "나래 선생님" });
    expect(confirm).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: "상세 소개" })).toHaveValue("나래 저장 소개");
  });
  it.each(["profile", "faq", "both"] as const)(
    "confirms %s edits exactly once and preserves all input on cancel",
    async (kind) => {
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
      const intro = await ready();
      if (kind !== "faq") fireEvent.change(intro, { target: { value: "보존할 소개" } });
      if (kind !== "profile")
        fireEvent.change(screen.getByDisplayValue("답변 하나"), {
          target: { value: "보존할 답변" },
        });
      switchTo(b);
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(m.search.counselorId).toBe(a);
      expect(screen.getByRole("combobox", { name: "관리할 상담사" })).toHaveValue(a);
      expect(intro).toHaveValue(kind === "faq" ? "가온 저장 소개" : "보존할 소개");
      if (kind !== "profile") expect(screen.getByDisplayValue("보존할 답변")).toBeInTheDocument();
      confirm.mockReturnValue(true);
      switchTo(b);
      await screen.findByRole("heading", { name: "나래 선생님" });
      expect(confirm).toHaveBeenCalledTimes(2);
      expect(screen.queryByDisplayValue("보존할 소개")).not.toBeInTheDocument();
      expect(screen.queryByDisplayValue("보존할 답변")).not.toBeInTheDocument();
    },
  );
  it("retains the other editor's dirty state after either editor saves", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const intro = await ready();
    fireEvent.change(intro, { target: { value: "저장할 소개" } });
    fireEvent.change(screen.getByDisplayValue("답변 하나"), { target: { value: "남은 FAQ 초안" } });
    fireEvent.click(screen.getByRole("button", { name: "소개 저장" }));
    await screen.findByText("소개를 저장하고 저장된 내용을 다시 확인했습니다.");
    switchTo(b);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(screen.getByDisplayValue("남은 FAQ 초안")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("counselor-faq-save"));
    await waitFor(() => expect(m.saveFaq).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(m.guard?.enableBeforeUnload()).toBe(false));
    fireEvent.change(intro, { target: { value: "다시 남긴 소개" } });
    switchTo(b);
    expect(confirm).toHaveBeenCalledTimes(2);
  });
  it("reloads only the profile after confirmation without clearing FAQ edits", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const intro = await ready();
    fireEvent.change(intro, { target: { value: "버릴 소개" } });
    fireEvent.change(screen.getByDisplayValue("답변 하나"), { target: { value: "유지할 FAQ" } });
    fireEvent.click(screen.getByRole("button", { name: "최신 내용 다시 불러오기" }));
    fireEvent.click(screen.getByRole("button", { name: "입력 버리고 불러오기" }));
    await screen.findByText("최신 소개를 불러왔습니다.");
    expect(intro).toHaveValue("가온 저장 소개");
    expect(screen.getByDisplayValue("유지할 FAQ")).toBeInTheDocument();
    switchTo(b);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(m.getFaq).toHaveBeenCalledTimes(1);
  });
  it("blocks target and menu navigation during a profile request, then preserves a failed draft", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const intro = await ready();
    const pending = deferred<CatalogManagement>();
    m.save.mockReturnValueOnce(pending.promise);
    fireEvent.change(intro, { target: { value: "실패해도 유지" } });
    fireEvent.click(screen.getByRole("button", { name: "소개 저장" }));
    expect(screen.getByRole("combobox", { name: "관리할 상담사" })).toBeDisabled();
    expect(screen.getByTestId("counselor-faq-save")).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "업무 메뉴" }));
    expect(m.page).toBe("/counselor-profile");
    expect(confirm).not.toHaveBeenCalled();
    await act(async () => pending.reject(new Error(catalogManagementNotices.conflict)));
    expect(intro).toHaveValue("실패해도 유지");
    expect(screen.getByRole("combobox", { name: "관리할 상담사" })).toBeEnabled();
    switchTo(b);
    expect(confirm).toHaveBeenCalledTimes(1);
  });
  it("masks same-scope permission revalidation and restores exact draft nodes without adopting another version", async () => {
    const intro = await ready();
    fireEvent.change(intro, { target: { value: "권한 확인 중 보존" } });
    fireEvent.change(screen.getByDisplayValue("답변 하나"), { target: { value: "FAQ도 보존" } });
    const pending = deferred<CatalogManagement>();
    m.get.mockReturnValueOnce(pending.promise);
    intro.focus();
    fireEvent(window, new Event("focus"));
    await waitFor(() => expect(m.get).toHaveBeenCalledTimes(2));
    expect(intro).not.toBeVisible();
    expect(screen.queryByRole("textbox", { name: "상세 소개" })).not.toBeInTheDocument();
    await act(async () =>
      pending.resolve({
        ...management(a),
        selected: { ...management(a).selected!, introduction: "다른 창 저장본", revision: 3 },
      }),
    );
    await waitFor(() => expect(intro).toBeVisible());
    expect(screen.getByRole("textbox", { name: "상세 소개" })).toBe(intro);
    expect(intro).toHaveValue("권한 확인 중 보존");
    expect(screen.getByDisplayValue("FAQ도 보존")).toBeInTheDocument();
    expect(m.save).not.toHaveBeenCalled();
  });
  it("discards both private editors after a confirmed denial and does not resurrect them from a late save", async () => {
    const intro = await ready();
    fireEvent.change(intro, { target: { value: "비공개 초안" } });
    m.get.mockRejectedValueOnce(new Error(catalogManagementNotices.forbidden));
    fireEvent(window, new Event("focus"));
    await screen.findByRole("alert");
    expect(intro).not.toBeInTheDocument();
    expect(screen.queryByDisplayValue("답변 하나")).not.toBeInTheDocument();
    expect(m.guard?.enableBeforeUnload()).toBe(false);
  });
  it("discards the previous account during a pending save and permits global logout", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const intro = await ready();
    const pending = deferred<CatalogManagement>();
    m.save.mockReturnValueOnce(pending.promise);
    fireEvent.change(intro, { target: { value: "이전 계정 초안" } });
    fireEvent.click(screen.getByRole("button", { name: "소개 저장" }));
    await act(async () => {
      m.user = null;
      m.refresh();
    });
    expect(intro).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "로그인하고 권한 확인" })).toBeInTheDocument();
    await act(async () => pending.resolve(management(a)));
    expect(screen.queryByDisplayValue("이전 계정 초안")).not.toBeInTheDocument();
    expect(
      screen.queryByText("소개를 저장하고 저장된 내용을 다시 확인했습니다."),
    ).not.toBeInTheDocument();
    expect(confirm).not.toHaveBeenCalled();
  });
  it("pins an omitted default target after its first authorized read during later revalidation", async () => {
    m.search = {};
    const intro = await ready();
    fireEvent.change(intro, { target: { value: "기본 대상 A 초안" } });
    m.get.mockImplementation(async ({ data }) =>
      structuredClone(profiles.get(data.counselorId ?? b)),
    );
    fireEvent(window, new Event("focus"));
    await waitFor(() => expect(m.get).toHaveBeenCalledTimes(2));
    expect(m.get).toHaveBeenLastCalledWith({ data: { counselorId: a } });
    await waitFor(() => expect(intro).toBeVisible());
    expect(intro).toHaveValue("기본 대상 A 초안");
    expect(screen.getByRole("combobox", { name: "관리할 상담사" })).toHaveValue(a);
  });
  it("uses current GET and revision after an unknown response without claiming idempotent replay", async () => {
    const intro = await ready();
    fireEvent.change(intro, { target: { value: "응답 확인할 소개" } });
    m.save.mockImplementationOnce(async ({ data }) => {
      profiles.set(a, {
        ...management(a),
        selected: { ...management(a).selected!, ...data, revision: 2 },
      });
      throw new Error(catalogManagementNotices.unknown);
    });
    fireEvent.click(screen.getByRole("button", { name: "소개 저장" }));
    await screen.findByText("현재 저장본이 입력 내용과 일치합니다.");
    expect(m.save).toHaveBeenCalledTimes(1);
    expect(m.save.mock.calls[0][0].data).not.toHaveProperty("requestId");
    expect(m.guard?.enableBeforeUnload()).toBe(false);
    fireEvent.change(intro, { target: { value: "다음 소개" } });
    fireEvent.click(screen.getByRole("button", { name: "소개 저장" }));
    await screen.findByText("소개를 저장하고 저장된 내용을 다시 확인했습니다.");
    expect(m.save.mock.calls[1][0].data.revision).toBe(2);
  });
  it("keeps an uncertain save locked until explicit current-state verification and preserves draft", async () => {
    const intro = await ready();
    fireEvent.change(intro, { target: { value: "응답 미확인 초안" } });
    m.save.mockRejectedValueOnce(new Error(catalogManagementNotices.unknown));
    m.get.mockRejectedValueOnce(new Error(catalogManagementNotices.unknown));
    fireEvent.click(screen.getByRole("button", { name: "소개 저장" }));
    await screen.findByRole("button", { name: "저장 상태 확인" });
    expect(intro).toHaveValue("응답 미확인 초안");
    expect(screen.getByRole("button", { name: "소개 저장" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    fireEvent.click(screen.getByRole("button", { name: "소개 저장" }));
    expect(m.save).toHaveBeenCalledTimes(1);
    const check = screen.getByRole("button", { name: "저장 상태 확인" });
    check.focus();
    fireEvent.click(check);
    await screen.findByText(
      "현재 저장본에는 변경 내용이 없습니다. 입력 내용은 유지됩니다. 다시 저장할 수 있어요.",
    );
    expect(intro).toHaveValue("응답 미확인 초안");
    expect(screen.getByRole("button", { name: "소개 저장" })).toHaveAttribute(
      "aria-disabled",
      "false",
    );
    expect(m.save).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "최신 내용 다시 불러오기" })).toHaveFocus();
  });
  it("does not steal a different control's focus when an explicit profile read finishes", async () => {
    const intro = await ready();
    fireEvent.change(intro, { target: { value: "읽기 전 초안" } });
    const pending = deferred<CatalogManagement>();
    m.get.mockReturnValueOnce(pending.promise);
    fireEvent.click(screen.getByRole("button", { name: "최신 내용 다시 불러오기" }));
    const accept = screen.getByRole("button", { name: "입력 버리고 불러오기" });
    accept.focus();
    fireEvent.click(accept);
    const elsewhere = screen.getByRole("button", { name: "업무 메뉴" });
    elsewhere.focus();
    await act(async () => pending.resolve(management(a)));
    expect(elsewhere).toHaveFocus();
    expect(intro).toHaveValue("가온 저장 소개");
  });
  it("returns focus after cancelling explicit profile reload and retains both editor baselines", async () => {
    const intro = await ready();
    fireEvent.change(intro, { target: { value: "남길 소개" } });
    const trigger = screen.getByRole("button", { name: "최신 내용 다시 불러오기" });
    fireEvent.click(trigger);
    const keep = screen.getByRole("button", { name: "입력 유지" });
    expect(keep).toHaveFocus();
    fireEvent.click(keep);
    expect(trigger).toHaveFocus();
    expect(intro).toHaveValue("남길 소개");
    expect(m.guard?.enableBeforeUnload()).toBe(true);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    expect(m.guard?.shouldBlockFn()).toBe(false);
    expect(m.guard?.enableBeforeUnload()).toBe(true);
    confirm.mockReturnValue(false);
    expect(m.guard?.shouldBlockFn()).toBe(true);
  });
});
