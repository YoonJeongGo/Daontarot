import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { isOwnedAvatarPath, MAX_AVATAR_BYTES, validateAvatarBytes } from "./avatar-validation";
import { z } from "zod";
type AvatarRpc = {
  rpc(
    name: "avatar_upload_request" | "avatar_upload_commit",
    args: Record<string, unknown>,
  ): PromiseLike<{ data: unknown; error: unknown }>;
};
function savedAvatar(value: unknown, userId: string) {
  const parsed = z.object({ ok: z.literal(true), path: z.string() }).safeParse(value);
  return parsed.success && isOwnedAvatarPath(parsed.data.path, userId) ? parsed.data : null;
}

export const avatarUploadStatusFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { avatarUploadCapability } = await import("@/server/avatar-capability");
    return avatarUploadCapability(context.supabase);
  });

export const uploadAvatarFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(async (input: unknown) => {
    if (!(input instanceof FormData)) throw new Error("이미지 파일을 선택해주세요");
    const file = input.get("avatar");
    if (!file || typeof file === "string" || file.size > MAX_AVATAR_BYTES || file.size === 0) {
      throw new Error("비어 있지 않은 5MB 이하 이미지를 선택해주세요");
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const requestId = z.string().uuid().parse(input.get("requestId"));
    return { bytes, requestId, ...validateAvatarBytes(bytes, file.type) };
  })
  .handler(async ({ data, context }) => {
    const { mediaDigest, uploadVerifiedImage } = await import("@/server/media-storage");
    const { supabase, userId } = context;
    const client = supabase as unknown as AvatarRpc;
    const request = { _request_id: data.requestId, _source_sha256: await mediaDigest(data.bytes) };
    const prior = await client.rpc("avatar_upload_request", request);
    if (prior.error) throw new Error("사진을 저장하지 못했어요. 기존 사진은 유지됩니다.");
    const cached = savedAvatar(prior.data, userId);
    if (cached) return cached;
    if (prior.data !== null) throw new Error("사진을 저장하지 못했어요. 기존 사진은 유지됩니다.");
    const { avatarUploadCapability } = await import("@/server/avatar-capability");
    if (!(await avatarUploadCapability(context.supabase)).available)
      throw new Error("지금은 사진을 변경할 수 없어요.");
    const { path } = await uploadVerifiedImage({
      supabase,
      userId,
      purpose: "avatar",
      bytes: data.bytes,
      contentType: data.contentType,
    });
    const bucket = supabase.storage.from("avatars");
    const saved = await Promise.resolve(
      client.rpc("avatar_upload_commit", { ...request, _path: path }),
    ).catch(() => ({ data: null, error: true }));
    const committed = savedAvatar(saved.data, userId);
    if (!saved.error && committed) {
      if (committed.path !== path) await bucket.remove([path]);
      return committed;
    }
    // A lost response can follow a committed profile update. Resolve the request
    // ledger before cleanup; an unknown outcome must never delete a linked photo.
    const recovered = await Promise.resolve(client.rpc("avatar_upload_request", request)).catch(
      () => ({ data: null, error: true }),
    );
    const restored = savedAvatar(recovered.data, userId);
    if (!recovered.error && restored) {
      if (restored.path !== path) await bucket.remove([path]);
      return restored;
    }
    if (!recovered.error && recovered.data === null) await bucket.remove([path]);
    throw new Error("프로필 사진 저장에 실패했어요");
  });
