import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { MAX_AVATAR_BYTES, validateAvatarBytes } from "./avatar-validation";
type Client = {
  rpc(
    name: string,
    args: Record<string, unknown>,
  ): PromiseLike<{ data: unknown; error: { message?: string } | null }>;
  storage: {
    from(bucket: string): {
      download(path: string): Promise<{ data: Blob | null; error: unknown }>;
      remove(paths: string[]): Promise<{ error: unknown }>;
    };
  };
};
export type NewsMediaItem = { id: string; mime: string; bytes: number };
export type NewsMediaList = { items: NewsMediaItem[]; revision: number };
const detail = z.object({ postId: z.string().uuid(), manage: z.boolean().default(false) }).strict();
const read = detail.extend({ id: z.string().uuid() });
const upload = z.object({
  postId: z.string().uuid(),
  revision: z.number().int().min(1),
  requestId: z.string().uuid(),
});
const remove = upload.extend({ id: z.string().uuid() });
const reorder = upload
  .extend({ ids: z.array(z.string().uuid()).max(3) })
  .refine((d) => new Set(d.ids).size === d.ids.length);
function mediaError(code = "") {
  return new Error(
    code.includes("CONFLICT")
      ? "다른 변경이 있어요. 최신 초안을 불러와 주세요."
      : code.includes("LIMIT")
        ? "사진은 세 장까지 첨부할 수 있어요."
        : "사진을 불러오거나 첨부할 수 없어요. 게시 상태와 권한을 확인해 주세요.",
  );
}
async function call<T>(client: unknown, name: string, args: Record<string, unknown>): Promise<T> {
  const result = await (client as Client).rpc(name, args);
  if (result.error || !result.data) throw mediaError(result.error?.message);
  return result.data as T;
}
async function publicClient() {
  const { publicSupabase } = await import("@/server/public-supabase");
  return publicSupabase();
}
const args = (d: z.infer<typeof detail>) => ({ _post_id: d.postId, _manage: d.manage });
export const newsMediaStatusFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { avatarUploadCapability } = await import("@/server/avatar-capability");
    return avatarUploadCapability(context.supabase);
  });
export const listNewsMediaFn = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => detail.parse(d))
  .handler(async ({ data }) =>
    call<NewsMediaList>(await publicClient(), "news_media_list", args({ ...data, manage: false })),
  );
export const listSignedNewsMediaFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => detail.parse(d))
  .handler(({ data, context }) =>
    call<NewsMediaList>(context.supabase, "news_media_list", args(data)),
  );
async function sha(bytes: Uint8Array) {
  return Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>)),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
}
async function readBytes(client: unknown, data: z.infer<typeof read>) {
  const query = { ...args(data), _id: data.id };
  const resolved = await call<{ path: string; mime: string; bytes: number; sha256: string }>(
    client,
    "news_media_resolve",
    query,
  );
  const result = await (client as Client).storage.from("news-media").download(resolved.path);
  if (
    result.error ||
    !result.data ||
    result.data.size !== resolved.bytes ||
    result.data.size > MAX_AVATAR_BYTES
  )
    throw mediaError();
  const bytes = new Uint8Array(await result.data.arrayBuffer());
  if ((await sha(bytes)) !== resolved.sha256) throw mediaError();
  // Recheck after I/O, so hiding/removing a post during the download prevents a
  // stale read response. Already delivered bytes cannot be recalled.
  const current = await call<{ path: string }>(client, "news_media_resolve", query);
  if (current.path !== resolved.path) throw mediaError();
  return { base64: Buffer.from(bytes).toString("base64"), mime: resolved.mime };
}
export const readNewsMediaFn = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => read.parse(d))
  .handler(async ({ data }) => readBytes(await publicClient(), { ...data, manage: false }));
export const readSignedNewsMediaFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => read.parse(d))
  .handler(({ data, context }) => readBytes(context.supabase, data));
export const uploadNewsMediaFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(async (raw: unknown) => {
    if (!(raw instanceof FormData)) throw new Error("사진 파일을 선택해 주세요.");
    const file = raw.get("photo");
    if (!file || typeof file === "string" || file.size === 0 || file.size > MAX_AVATAR_BYTES)
      throw new Error("5MB 이하의 사진을 선택해 주세요.");
    const parsed = upload.parse({
      postId: raw.get("postId"),
      revision: Number(raw.get("revision")),
      requestId: raw.get("requestId"),
    });
    const bytes = new Uint8Array(await file.arrayBuffer());
    const verified = validateAvatarBytes(bytes, file.type);
    return { ...parsed, bytes, contentType: verified.contentType, sourceHash: await sha(bytes) };
  })
  .handler(async ({ data, context }) => {
    const query = {
      _post_id: data.postId,
      _expected_revision: data.revision,
      _request_id: data.requestId,
      _source_sha256: data.sourceHash,
    };
    const cached = await call<{ id: string | null; revision: number }>(
      context.supabase,
      "news_media_upload_check",
      query,
    );
    if (cached.id) return { id: cached.id, revision: cached.revision };
    const { uploadVerifiedImage } = await import("@/server/media-storage");
    const artifact = await uploadVerifiedImage({
      supabase: context.supabase,
      userId: context.userId,
      purpose: "news",
      postId: data.postId,
      bytes: data.bytes,
      contentType: data.contentType,
    });
    try {
      const result = await call<{ id: string; revision: number }>(
        context.supabase,
        "news_media_register",
        {
          ...query,
          _path: artifact.path,
          _mime: artifact.contentType,
          _size: artifact.bytes,
          _sha256: artifact.sha256,
        },
      );
      const selected = await call<{ path: string }>(context.supabase, "news_media_resolve", {
        _post_id: data.postId,
        _id: result.id,
        _manage: true,
      });
      if (selected.path !== artifact.path)
        await context.supabase.storage.from("news-media").remove([artifact.path]);
      return result;
    } catch (error) {
      // Only the newly generated unlinked path may be removed. SQL rejects any
      // attempt to remove an artifact already referenced by a saved attachment.
      await context.supabase.storage.from("news-media").remove([artifact.path]);
      throw error;
    }
  });
export const removeNewsMediaFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => remove.parse(d))
  .handler(({ data, context }) =>
    call<{ id: string; revision: number }>(context.supabase, "news_media_remove", {
      _post_id: data.postId,
      _id: data.id,
      _expected_revision: data.revision,
      _request_id: data.requestId,
    }),
  );
export const reorderNewsMediaFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => reorder.parse(d))
  .handler(({ data, context }) =>
    call<{ revision: number }>(context.supabase, "news_media_reorder", {
      _post_id: data.postId,
      _ids: data.ids,
      _expected_revision: data.revision,
      _request_id: data.requestId,
    }),
  );
