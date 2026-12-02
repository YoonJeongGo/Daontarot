import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IntentPost } from "@/lib/intents";
const mocks = vi.hoisted(() => ({ get: vi.fn(), copy: vi.fn() }));
vi.mock("@/lib/auth", () => ({ useAuth: () => ({ user: null, loading: false }) }));
vi.mock("@/lib/intents.functions", () => ({ intentPublicGetFn: mocks.get }));
import { IntentShare } from "./intent-share";
const post: IntentPost = {
  id: "10000000-0000-4000-8000-000000000001",
  kind: "prediction",
  title: "전망",
  body: "본문",
  topic: "life",
  visibility: "public",
  targetDate: "2026-11-01",
  revision: 1,
  hidden: false,
  createdAt: "2026-10-28T00:00:00Z",
  publishedAt: "2026-10-28T00:00:00Z",
  firstPublishedAt: "2026-10-28T00:00:00Z",
  canEdit: false,
  contentLocked: true,
  alias: "상담사",
  counselorId: null,
  commentCount: 0,
  reactionCount: 0,
  liked: false,
};
beforeEach(() => {
  vi.clearAllMocks();
  mocks.get.mockResolvedValue({ post });
  mocks.copy.mockResolvedValue(undefined);
  vi.stubGlobal(
    "navigator",
    Object.create(window.navigator, { clipboard: { value: { writeText: mocks.copy } } }),
  );
});
afterEach(() => vi.unstubAllGlobals());
describe("copy only a freshly public intent link", () => {
  it("rechecks the public API and copies a canonical URL without current query state", async () => {
    render(<IntentShare post={post} />);
    fireEvent.click(screen.getByRole("button", { name: "링크 복사" }));
    await screen.findByText("링크를 복사했어요.");
    expect(mocks.get).toHaveBeenCalledWith({ data: { id: post.id, page: 1 } });
    const url = new URL(mocks.copy.mock.calls[0][0]);
    expect(url.pathname).toBe("/predictions");
    expect([...url.searchParams.keys()]).toEqual(["postId"]);
    expect(url.hash).toBe("");
  });
  it.each([{ visibility: "private" as const }, { publishedAt: null }, { hidden: true }])(
    "does not offer sharing for nonpublic state %j",
    (change) => {
      render(<IntentShare post={{ ...post, ...change }} />);
      expect(screen.queryByRole("button")).not.toBeInTheDocument();
      expect(mocks.get).not.toHaveBeenCalled();
    },
  );
  it("does not copy when publication was withdrawn after rendering", async () => {
    mocks.get.mockResolvedValue({ post: { ...post, publishedAt: null } });
    render(<IntentShare post={post} />);
    fireEvent.click(screen.getByRole("button"));
    await screen.findByText("지금은 공유할 수 없어요.");
    expect(mocks.copy).not.toHaveBeenCalled();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  });
  it("offers a selectable public URL if the browser refuses clipboard access", async () => {
    mocks.copy.mockRejectedValue(new Error("denied"));
    render(<IntentShare post={post} />);
    fireEvent.click(screen.getByRole("button"));
    await waitFor(() =>
      expect(screen.getByLabelText("공개 글 링크")).toHaveValue(
        `${window.location.origin}/predictions?postId=${post.id}`,
      ),
    );
  });
  it("refuses an older revision without sending its title to a provider", async () => {
    mocks.get.mockResolvedValue({ post: { ...post, revision: 2 } });
    render(<IntentShare post={post} />);
    fireEvent.click(screen.getByRole("button"));
    await screen.findByText("내용이 바뀌었어요. 최신 내용을 확인한 뒤 다시 선택해 주세요.");
    expect(mocks.copy).not.toHaveBeenCalled();
  });
});
