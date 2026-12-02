import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({
  user: { id: "owner-a" } as { id: string } | null,
  list: vi.fn(),
  read: vi.fn(),
  status: vi.fn(),
  upload: vi.fn(),
  remove: vi.fn(),
  reorder: vi.fn(),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/lib/auth", () => ({ useAuth: () => ({ user: m.user, loading: false }) }));
vi.mock("@/lib/news-media.functions", () => ({
  listNewsMediaFn: m.list,
  listSignedNewsMediaFn: m.list,
  readNewsMediaFn: m.read,
  readSignedNewsMediaFn: m.read,
  newsMediaStatusFn: m.status,
  uploadNewsMediaFn: m.upload,
  removeNewsMediaFn: m.remove,
  reorderNewsMediaFn: m.reorder,
}));
import { NewsMediaEditor, NewsMediaGallery } from "./news-media";
beforeEach(() => {
  vi.clearAllMocks();
  m.user = { id: "owner-a" };
  m.list.mockResolvedValue({
    items: [{ id: "image-a", mime: "image/png", bytes: 1 }],
    revision: 1,
  });
  m.read.mockResolvedValue({ base64: "AA==", mime: "image/png" });
  m.status.mockResolvedValue({ available: true });
  m.upload.mockResolvedValue({ id: "image-a", revision: 2 });
  m.remove.mockResolvedValue({ id: "image-a", revision: 2 });
  vi.stubGlobal(
    "URL",
    Object.assign(URL, {
      createObjectURL: vi.fn(() => "blob:synthetic-photo"),
      revokeObjectURL: vi.fn(),
    }),
  );
});
describe("news attachment UI", () => {
  it("revokes the local object URL when an image becomes inaccessible", async () => {
    render(<NewsMediaGallery postId="post-a" />);
    await screen.findByRole("img", { name: "첨부 사진 1" });
    m.list.mockRejectedValue(new Error("권한이 변경됐어요."));
    fireEvent(window, new Event("focus"));
    await screen.findByRole("alert");
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:synthetic-photo");
  });
  it("does not expose the previous user's late private image on an account switch", async () => {
    let finish!: (value: { base64: string; mime: string }) => void;
    m.read.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const view = render(<NewsMediaGallery postId="post-a" manage />);
    await waitFor(() => expect(m.read).toHaveBeenCalled());
    m.user = { id: "owner-b" };
    m.list.mockRejectedValue(new Error("볼 수 없어요."));
    view.rerender(<NewsMediaGallery postId="post-a" manage />);
    await screen.findByRole("alert");
    await act(async () => finish({ base64: "AA==", mime: "image/png" }));
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
  });
  it("shows unavailable state without an enabled upload and requires an explicit remove action", async () => {
    m.status.mockResolvedValue({ available: false });
    const changed = vi.fn(async () => {});
    render(
      <NewsMediaEditor
        ownerId="owner-a"
        postId="post-a"
        revision={1}
        disabled={false}
        changed={changed}
      />,
    );
    await screen.findByText("지금은 사진을 추가할 수 없어요.");
    expect(screen.queryByRole("button", { name: "사진 추가" })).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: "사진 1 빼기" }));
    expect(m.remove).not.toHaveBeenCalled();
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: "사진 빼기",
      }),
    );
    await waitFor(() => expect(changed).toHaveBeenCalledOnce());
    expect(m.remove).toHaveBeenCalledWith({
      data: expect.objectContaining({ id: "image-a", postId: "post-a", revision: 1 }),
    });
  });
});
