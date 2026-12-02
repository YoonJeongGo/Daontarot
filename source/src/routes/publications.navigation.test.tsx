import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { parseBookingSearch } from "@/lib/booking-search-parser";
import { Route as Notices } from "./notices";
import { Route as Policies } from "./policies";

const rpc = vi.hoisted(() => ({ list: vi.fn(), get: vi.fn(), current: vi.fn() }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/lib/support.functions", () => ({
  listSupportDocumentsFn: rpc.list,
  getSupportDocumentFn: rpc.get,
  getCurrentPublicPolicyFn: rpc.current,
}));
vi.mock("@/components/site-header", () => ({ SiteHeader: () => null }));
vi.mock("@/components/site-footer", () => ({ SiteFooter: () => null }));
const id = "aaaa0000-0000-4000-8000-000000000001";
const another = "aaaa0000-0000-4000-8000-000000000002";
const item = {
  id,
  category: "reviews",
  title: "합성 문서",
  body: "합성 게시본",
  version: "1",
  revision: 1,
  publishedAt: "2026-11-20T00:00:00Z",
};

async function open(url: string) {
  const root = createRootRoute({ component: Outlet });
  const routes = [
    Notices.update({ getParentRoute: () => root, path: "/notices" } as never),
    Policies.update({ getParentRoute: () => root, path: "/policies" } as never),
  ];
  const history = createMemoryHistory({ initialEntries: [url] });
  const router = createRouter({
    routeTree: root.addChildren(routes),
    history,
    parseSearch: parseBookingSearch,
    defaultPendingMinMs: 0,
  });
  await act(async () => {
    await router.load();
  });
  return { history, router, view: render(<RouterProvider router={router} />) };
}

beforeEach(() => {
  rpc.current.mockReset();
  rpc.get.mockReset();
  rpc.list.mockReset().mockImplementation(async ({ data }) => ({
    items: [{ ...item, kind: data.kind }],
    total: 21,
    size: 20,
    page: data.page,
  }));
});

describe("published notice and policy links", () => {
  it.each([
    ["notice", "/notices"],
    ["policy", "/policies"],
  ])("shows the audio action only on an explicit notice line (%s)", async (kind, path) => {
    rpc.get.mockResolvedValue({
      document: { ...item, kind, body: "다시듣기 안내\r\n/audio-notes\r\nhttps://example.invalid" },
    });
    await open(path + "?open=" + id);
    const body = await screen.findByTestId("support-public-document-body");
    expect(body).toHaveTextContent("https://example.invalid");
    const links = body.querySelectorAll("a");
    expect(links.length).toBe(kind === "notice" ? 1 : 0);
    if (kind === "notice") expect(links[0]).toHaveAttribute("href", "/audio-notes");
  });
  it("opens current terms, retries stale or mismatched data, then shows an unpublished category as empty", async () => {
    const terms = { ...item, category: "terms", kind: "policy", publishedRevision: 1 };
    rpc.current
      .mockResolvedValueOnce({ document: { ...terms, category: "privacy" } })
      .mockResolvedValueOnce({ document: { ...terms, publishedRevision: 2 } })
      .mockResolvedValueOnce({ document: terms })
      .mockResolvedValueOnce({ document: null });
    const run = await open("/policies?policy=terms&open=" + id);
    for (let attempt = 1; attempt <= 2; attempt++) {
      await screen.findByRole("alert");
      expect(screen.queryByText(item.body)).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "다시 불러오기" }));
      await waitFor(() => expect(rpc.current).toHaveBeenCalledTimes(attempt + 1));
    }
    expect(await screen.findByText(item.body)).toBeVisible();
    await act(async () => run.history.push("/policies?policy=privacy"));
    expect(await screen.findByText("현재 게시된 문서가 없습니다.")).toBeVisible();
    expect(screen.queryByText(item.body)).not.toBeInTheDocument();
    expect(rpc.current).toHaveBeenLastCalledWith({ data: "privacy" });
    expect(rpc.get).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("link", { name: "정책 목록" }));
    expect(await screen.findByRole("textbox")).toBeVisible();
  });
  it.each([
    ["/policies", "policy"],
    ["/notices", "notice"],
  ])(
    "opens a published revision, reloads it directly and restores the list on %s",
    async (path, kind) => {
      rpc.get.mockResolvedValue({
        document: { ...item, kind, body: "현재 게시 본문" },
        history: [],
      });
      const run = await open(path + "?query=sample&page=2");
      fireEvent.click(await screen.findByText(item.title));
      fireEvent.click(await screen.findByRole("link", { name: "문서 열기" }));
      expect(await screen.findByText("현재 게시 본문")).toBeVisible();
      expect(rpc.get).toHaveBeenLastCalledWith({ data: { documentId: id } });
      const permalink = run.history.location.href;
      await act(async () => {
        run.history.back();
      });
      expect(await screen.findByRole("textbox")).toHaveValue("sample");
      run.view.unmount();
      rpc.list.mockClear();
      const restored = await open(permalink);
      expect(await screen.findByText("현재 게시 본문")).toBeVisible();
      expect(rpc.list).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("link", { name: "목록으로" }));
      await waitFor(() =>
        expect(rpc.list).toHaveBeenLastCalledWith({ data: { kind, query: "sample", page: 2 } }),
      );
      restored.view.unmount();
    },
  );

  it("keeps an unavailable or wrong-kind publication out of the page and retries the same ID", async () => {
    rpc.get
      .mockResolvedValueOnce({ document: { ...item, kind: "notice" } })
      .mockRejectedValueOnce(new Error("SUPPORT_NOT_FOUND"))
      .mockResolvedValueOnce({ document: { ...item, kind: "policy" } });
    await open("/policies?open=" + id.toUpperCase());
    await screen.findByRole("alert");
    expect(screen.queryByText(item.body)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "다시 불러오기" }));
    await waitFor(() => expect(rpc.get).toHaveBeenCalledTimes(2));
    fireEvent.click(await screen.findByRole("button", { name: "다시 불러오기" }));
    expect(await screen.findByText(item.body)).toBeVisible();
    expect(rpc.get).toHaveBeenLastCalledWith({ data: { documentId: id } });
  });

  it("discards a late document response after navigating to another published ID", async () => {
    let release!: (value: unknown) => void;
    rpc.get
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            release = resolve;
          }),
      )
      .mockResolvedValueOnce({
        document: { ...item, id: another, kind: "notice", body: "두 번째 공지" },
      });
    const run = await open("/notices?open=" + id);
    await waitFor(() => expect(rpc.get).toHaveBeenCalledTimes(1));
    await act(async () => {
      run.history.push("/notices?open=" + another);
    });
    expect(await screen.findByText("두 번째 공지")).toBeVisible();
    await act(async () => release({ document: { ...item, kind: "notice", body: "늦은 첫 공지" } }));
    expect(screen.queryByText("늦은 첫 공지")).not.toBeInTheDocument();
  });
});
