export const MAX_AVATAR_BYTES = 5 * 1024 * 1024;
export const AVATAR_MIME_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;

/** Check server-received bytes, not filename/MIME alone. Container signatures
 * are checked here; this is not a complete image decoder or malware scanner. */
export function validateAvatarBytes(bytes: Uint8Array, declaredType: string) {
  if (!bytes.length || bytes.length > MAX_AVATAR_BYTES) {
    throw new Error("비어 있지 않은 5MB 이하 이미지를 선택해주세요");
  }
  let type: (typeof AVATAR_MIME_TYPES)[number] | null = null;
  let extension = "";
  const matches = (offset: number, values: number[]) =>
    values.every((v, i) => bytes[offset + i] === v);
  if (
    bytes.length >= 33 &&
    matches(0, [137, 80, 78, 71, 13, 10, 26, 10]) &&
    matches(12, [73, 72, 68, 82]) &&
    matches(bytes.length - 8, [73, 69, 78, 68, 174, 66, 96, 130])
  ) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (view.getUint32(16) > 0 && view.getUint32(20) > 0) {
      type = "image/png";
      extension = "png";
    }
  } else if (
    bytes.length >= 4 &&
    matches(0, [255, 216, 255]) &&
    matches(bytes.length - 2, [255, 217])
  ) {
    type = "image/jpeg";
    extension = "jpg";
  } else if (
    bytes.length >= 20 &&
    matches(0, [82, 73, 70, 70]) &&
    matches(8, [87, 69, 66, 80]) &&
    new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(4, true) + 8 ===
      bytes.length &&
    (matches(12, [86, 80, 56, 32]) ||
      matches(12, [86, 80, 56, 76]) ||
      matches(12, [86, 80, 56, 88]))
  ) {
    type = "image/webp";
    extension = "webp";
  }
  if (!type || type !== declaredType)
    throw new Error("파일 내용과 형식이 일치하는 PNG, JPEG, WebP 이미지만 사용할 수 있어요");
  return { contentType: type, extension };
}

export function isOwnedAvatarPath(path: string, userId: string) {
  return (
    path.startsWith(`${userId}/`) &&
    !path.includes("..") &&
    !path.includes("\\") &&
    !path.includes("%") &&
    /^[a-zA-Z0-9/_\-.]+$/.test(path)
  );
}
