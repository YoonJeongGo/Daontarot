import sharp from "sharp";
import { MAX_AVATAR_BYTES, validateAvatarBytes } from "@/lib/avatar-validation";

export const MAX_AVATAR_PIXELS = 16_000_000;
export const MAX_AVATAR_EDGE = 8192;
export const avatarDecoderAvailable = true;
const invalidImage = "이미지를 읽을 수 없어요. 손상되지 않은 PNG, JPEG, WebP 파일을 선택해 주세요.";

function isAnimatedPng(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let offset = 8; offset + 12 <= bytes.length; ) {
    const length = view.getUint32(offset);
    if (length > bytes.length - offset - 12) throw new Error(invalidImage);
    if (
      bytes[offset + 4] === 97 &&
      bytes[offset + 5] === 99 &&
      bytes[offset + 6] === 84 &&
      bytes[offset + 7] === 76
    )
      return true;
    offset += length + 12;
  }
  return false;
}

/** Server-only: decode every accepted image, apply orientation, and re-encode
 * without EXIF/XMP/ICC metadata. Existing Storage objects are never rewritten. */
export async function prepareAvatarImage(bytes: Uint8Array, declaredType: string) {
  const verified = validateAvatarBytes(bytes, declaredType);
  if (verified.contentType === "image/png" && isAnimatedPng(bytes))
    throw new Error("움직이지 않는 사진을 선택해 주세요.");
  try {
    const image = sharp(bytes, {
      failOn: "warning",
      limitInputPixels: MAX_AVATAR_PIXELS,
      animated: true,
    });
    const metadata = await image.metadata();
    if ((metadata.pages ?? 1) !== 1) throw new Error("움직이지 않는 사진을 선택해 주세요.");
    if (
      !metadata.width ||
      !metadata.height ||
      metadata.width > MAX_AVATAR_EDGE ||
      metadata.height > MAX_AVATAR_EDGE ||
      metadata.width * metadata.height > MAX_AVATAR_PIXELS
    )
      throw new Error(
        "사진 크기가 너무 커요. 가로·세로 8,192px 이하, 1,600만 화소 이하 사진을 선택해 주세요.",
      );
    if (`image/${metadata.format}` !== verified.contentType) throw new Error(invalidImage);
    const normalized = image.rotate().timeout({ seconds: 5 });
    if (metadata.format === "png") normalized.png({ compressionLevel: 9 });
    else if (metadata.format === "jpeg") normalized.jpeg({ quality: 90 });
    else normalized.webp({ quality: 90 });
    const output = await normalized.toBuffer();
    if (output.length > MAX_AVATAR_BYTES)
      throw new Error("저장할 사진이 5MB를 넘어요. 더 작은 사진을 선택해 주세요.");
    return { bytes: new Uint8Array(output), ...verified };
  } catch (cause) {
    if (cause instanceof Error && /^(움직이지|사진 크기|저장할 사진)/.test(cause.message))
      throw cause;
    if (cause instanceof Error && /pixel limit/i.test(cause.message))
      throw new Error("사진 크기가 너무 커요. 1,600만 화소 이하 사진을 선택해 주세요.");
    throw new Error(invalidImage);
  }
}
