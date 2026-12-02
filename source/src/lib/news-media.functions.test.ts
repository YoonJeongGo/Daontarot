// @vitest-environment node
import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ upload: vi.fn(), rpc: vi.fn(), download: vi.fn(), remove: vi.fn() }));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validate = (value: unknown): unknown => value;
    const builder = {
      middleware: () => builder,
      inputValidator: (fn: typeof validate) => {
        validate = fn;
        return builder;
      },
      handler:
        (fn: (value: unknown) => unknown) => async (value: { data: unknown; context: unknown }) =>
          fn({ ...value, data: await validate(value.data) }),
    };
    return builder;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/server/media-storage", () => ({ uploadVerifiedImage: m.upload }));
vi.mock("@/server/public-supabase", () => ({
  publicSupabase: () => ({
    rpc: m.rpc,
    storage: { from: () => ({ download: m.download, remove: m.remove }) },
  }),
}));
import { uploadNewsMediaFn, readNewsMediaFn, readSignedNewsMediaFn } from "./news-media.functions";
const postId = "10000000-0000-4000-8000-000000000001",
  id = "10000000-0000-4000-8000-000000000002",
  requestId = "10000000-0000-4000-8000-000000000003";
const bytes = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEklEQVQImWNIDZqYGjSRAUIBACM+BSF50jzuAAAAAElFTkSuQmCC",
    "base64",
  ),
);
const hash = createHash("sha256").update(bytes).digest("hex"),
  path = "own/synthetic/path.png";
const context = {
  userId: "owner",
  supabase: { rpc: m.rpc, storage: { from: () => ({ download: m.download, remove: m.remove }) } },
};
function form() {
  const value = new FormData();
  value.set("postId", postId);
  value.set("revision", "1");
  value.set("requestId", requestId);
  value.set("photo", new File([bytes], "photo.png", { type: "image/png" }));
  return value;
}
beforeEach(() => {
  vi.clearAllMocks();
  m.remove.mockResolvedValue({ error: null });
  m.upload.mockResolvedValue({ path, bytes: bytes.length, contentType: "image/png", sha256: hash });
  m.download.mockResolvedValue({ data: new Blob([bytes], { type: "image/png" }), error: null });
});
describe("news image server boundary with mock storage", () => {
  it("checks draft rights before any storage action", async () => {
    m.rpc.mockResolvedValue({ data: null, error: { message: "NEWS_MEDIA_FORBIDDEN" } });
    await expect(uploadNewsMediaFn({ data: form(), context } as never)).rejects.toThrow("권한");
    expect(m.upload).not.toHaveBeenCalled();
    expect(m.remove).not.toHaveBeenCalled();
  });
  it("returns a previously linked upload on lost-response retry without writing another object", async () => {
    m.rpc.mockResolvedValue({ data: { id, revision: 2 }, error: null });
    expect(await uploadNewsMediaFn({ data: form(), context } as never)).toEqual({
      id,
      revision: 2,
    });
    expect(m.upload).not.toHaveBeenCalled();
  });
  it("links only the verified helper artifact and removes only its newly created path if registration fails", async () => {
    m.rpc
      .mockResolvedValueOnce({ data: { id: null, revision: 1 }, error: null })
      .mockResolvedValueOnce({ data: null, error: { message: "NEWS_MEDIA_CONFLICT" } });
    await expect(uploadNewsMediaFn({ data: form(), context } as never)).rejects.toThrow(
      "다른 변경",
    );
    expect(m.upload).toHaveBeenCalledWith(
      expect.objectContaining({ purpose: "news", postId, userId: "owner" }),
    );
    expect(m.remove).toHaveBeenCalledExactlyOnceWith([path]);
    expect(m.rpc.mock.calls[1]).toEqual([
      "news_media_register",
      expect.objectContaining({
        _path: path,
        _sha256: hash,
        _size: bytes.length,
        _mime: "image/png",
      }),
    ]);
  });
  it("does not return image bytes when visibility was revoked during download", async () => {
    m.rpc
      .mockResolvedValueOnce({
        data: { path, mime: "image/png", bytes: bytes.length, sha256: hash },
        error: null,
      })
      .mockResolvedValueOnce({ data: null, error: { message: "NEWS_MEDIA_NOT_FOUND" } });
    await expect(
      readSignedNewsMediaFn({ data: { postId, id, manage: true }, context } as never),
    ).rejects.toThrow("권한");
    expect(m.download).toHaveBeenCalledExactlyOnceWith(path);
  });
  it("ignores anonymous manage=true, verifies saved bytes and never returns a reusable storage URL", async () => {
    m.rpc.mockResolvedValue({
      data: { path, mime: "image/png", bytes: bytes.length, sha256: hash },
      error: null,
    });
    const result = await readNewsMediaFn({ data: { postId, id, manage: true } } as never);
    expect(result).toEqual({ base64: Buffer.from(bytes).toString("base64"), mime: "image/png" });
    expect(m.rpc.mock.calls.every(([, args]) => args._manage === false)).toBe(true);
    expect(result).not.toHaveProperty("url");
    expect(result).not.toHaveProperty("path");
  });
  it("rejects a storage object whose bytes no longer match the recorded digest", async () => {
    m.rpc.mockResolvedValue({
      data: { path, mime: "image/png", bytes: bytes.length, sha256: "0".repeat(64) },
      error: null,
    });
    await expect(readNewsMediaFn({ data: { postId, id, manage: false } } as never)).rejects.toThrow(
      "사진",
    );
    expect(m.rpc).toHaveBeenCalledOnce();
  });
});
