import type { SupabaseClient } from "@supabase/supabase-js";

const unavailable = "지금은 사진을 변경할 수 없어요.";
const failed = "사진을 저장하지 못했어요. 기존 사진은 유지됩니다.";
const hex = (bytes: ArrayBuffer) =>
  Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
export const mediaKeyConfigured = () =>
  /^[a-f0-9]{64}$/.test(process.env.DAON_MEDIA_ATTESTATION_KEY ?? "");
export async function mediaDigest(bytes: Uint8Array) {
  return hex(await crypto.subtle.digest("SHA-256", bytes.slice().buffer));
}
async function signature(lines: string[]) {
  const secret = process.env.DAON_MEDIA_ATTESTATION_KEY;
  if (!secret || !mediaKeyConfigured()) throw new Error(unavailable);
  const bytes = Uint8Array.from(secret.match(/../g)!, (part) => parseInt(part, 16));
  const key = await crypto.subtle.importKey(
    "raw",
    bytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(lines.join("\n"))));
}

/** Caller JWT throughout. A one-use, secret random path is never sent to the browser before storage succeeds. */
export async function uploadVerifiedImage(input: {
  supabase: SupabaseClient;
  userId: string;
  purpose: "avatar" | "news";
  postId?: string;
  bytes: Uint8Array;
  contentType: string;
}) {
  if (!mediaKeyConfigured()) throw new Error(unavailable);
  const { prepareAvatarImage } = await import("@/server/avatar-image");
  const prepared = await prepareAvatarImage(input.bytes, input.contentType);
  const bucketId = input.purpose === "avatar" ? "avatars" : "news-media";
  const suffix = `${crypto.randomUUID()}-${crypto.randomUUID()}.${prepared.extension}`;
  const path =
    input.purpose === "avatar"
      ? `${input.userId}/avatar-${suffix}`
      : `${input.userId}/${input.postId}/image-${suffix}`;
  const sha256 = await mediaDigest(prepared.bytes);
  const expiry = Math.floor(Date.now() / 1000) + 60;
  const lines = [
    "v1",
    input.userId,
    input.purpose,
    bucketId,
    path,
    input.postId ?? "",
    sha256,
    String(prepared.bytes.length),
    String(expiry),
  ];
  const args = {
    p_purpose: input.purpose,
    p_object_path: path,
    p_sha256: sha256,
    p_bytes: prepared.bytes.length,
    p_expires_at: expiry,
    p_post_id: input.postId ?? null,
    p_signature: await signature(lines),
  };
  const issued = await input.supabase.rpc("issue_media_upload", args);
  if (issued.error || issued.data?.issued !== true) throw new Error(failed);
  const bucket = input.supabase.storage.from(bucketId);
  let uploaded = false;
  try {
    const result = await bucket.upload(path, prepared.bytes, {
      contentType: prepared.contentType,
      cacheControl: "3600",
      upsert: false,
    });
    if (result.error) throw new Error(failed);
    uploaded = true;
    const stored = await bucket.download(path);
    if (
      stored.error ||
      !stored.data ||
      stored.data.size !== prepared.bytes.length ||
      (await mediaDigest(new Uint8Array(await stored.data.arrayBuffer()))) !== sha256
    )
      throw new Error(failed);
    const confirmation = await input.supabase.rpc("confirm_media_upload", {
      ...args,
      p_signature: await signature(["v1-confirm", ...lines.slice(1)]),
    });
    if (confirmation.error || confirmation.data?.verified !== true) throw new Error(failed);
    return { path, contentType: prepared.contentType, bytes: prepared.bytes.length, sha256 };
  } catch {
    // Only this invocation's new unlinked file is eligible for cleanup; old files remain intact.
    if (uploaded) await bucket.remove([path]).catch(() => undefined);
    throw new Error(failed);
  }
}
