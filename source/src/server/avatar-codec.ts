import pngDecode, { init as pngInit } from "@jsquash/png/decode.js";
import pngEncode, { init as pngEncodeInit } from "@jsquash/png/encode.js";
import jpegDecode, { init as jpegInit } from "@jsquash/jpeg/decode.js";
import webpDecode, { init as webpInit } from "@jsquash/webp/decode.js";
import { MAX_AVATAR_BYTES, validateAvatarBytes } from "@/lib/avatar-validation";

const invalid = "이미지를 읽을 수 없어요. 손상되지 않은 PNG, JPEG, WebP 파일을 선택해 주세요.";
const animated = "움직이지 않는 사진을 선택해 주세요.";
export const MAX_WORKER_IMAGE_PIXELS = 16_000_000;
const MAX_EDGE = 8192;
const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});
function crc32(bytes: Uint8Array, start: number, end: number) {
  let crc = 0xffffffff;
  for (let at = start; at < end; at++) crc = crcTable[(crc ^ bytes[at]) & 255] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
const text = (b: Uint8Array, start: number, length: number) =>
  String.fromCharCode(...b.subarray(start, start + length));

/** Untrusted dimensions only bound allocation. Successful full decode is still required. */
export function imageDimensions(bytes: Uint8Array, type: string) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let width = 0,
    height = 0;
  if (type === "image/png") {
    if (bytes.length < 33 || text(bytes, 12, 4) !== "IHDR") throw new Error(invalid);
    width = view.getUint32(16);
    height = view.getUint32(20);
    let end = false;
    for (let at = 8; at < bytes.length; ) {
      if (at + 12 > bytes.length) throw new Error(invalid);
      const size = view.getUint32(at);
      if (size > bytes.length - at - 12) throw new Error(invalid);
      const kind = text(bytes, at + 4, 4);
      // This codec intentionally tolerates CRC errors; the upload boundary must not.
      if (crc32(bytes, at + 4, at + 8 + size) !== view.getUint32(at + 8 + size))
        throw new Error(invalid);
      if (kind === "acTL") throw new Error(animated);
      at += size + 12;
      if (kind === "IEND") {
        if (size !== 0 || at !== bytes.length) throw new Error(invalid);
        end = true;
      }
    }
    if (!end) throw new Error(invalid);
  } else if (type === "image/jpeg") {
    if (bytes.at(-2) !== 255 || bytes.at(-1) !== 217) throw new Error(invalid);
    for (let at = 2; at + 4 < bytes.length; ) {
      if (bytes[at++] !== 255) throw new Error(invalid);
      while (bytes[at] === 255) at++;
      const marker = bytes[at++];
      if (marker === 218 || marker === 217) break;
      if (marker === 1 || (marker >= 208 && marker <= 215)) continue;
      const size = view.getUint16(at);
      if (size < 2 || at + size > bytes.length) throw new Error(invalid);
      if ([192, 193, 194].includes(marker)) {
        if (size < 8) throw new Error(invalid);
        height = view.getUint16(at + 3);
        width = view.getUint16(at + 5);
      }
      at += size;
    }
  } else {
    if (bytes.length < 30 || view.getUint32(4, true) + 8 !== bytes.length) throw new Error(invalid);
    for (let at = 12; at < bytes.length; ) {
      if (at + 8 > bytes.length) throw new Error(invalid);
      const kind = text(bytes, at, 4),
        size = view.getUint32(at + 4, true),
        offset = at + 8;
      if (size > bytes.length - at - 8) throw new Error(invalid);
      if (kind === "ANIM" || kind === "ANMF") throw new Error(animated);
      if (kind === "VP8X") {
        if (size !== 10) throw new Error(invalid);
        if (bytes[offset] & 2) throw new Error(animated);
        width = 1 + bytes[offset + 4] + (bytes[offset + 5] << 8) + (bytes[offset + 6] << 16);
        height = 1 + bytes[offset + 7] + (bytes[offset + 8] << 8) + (bytes[offset + 9] << 16);
      } else if (kind === "VP8 " && !width) {
        if (
          size < 10 ||
          bytes[offset + 3] !== 157 ||
          bytes[offset + 4] !== 1 ||
          bytes[offset + 5] !== 42
        )
          throw new Error(invalid);
        width = view.getUint16(offset + 6, true) & 0x3fff;
        height = view.getUint16(offset + 8, true) & 0x3fff;
      } else if (kind === "VP8L" && !width) {
        if (size < 5 || bytes[offset] !== 47) throw new Error(invalid);
        const bits = view.getUint32(offset + 1, true);
        width = (bits & 0x3fff) + 1;
        height = ((bits >>> 14) & 0x3fff) + 1;
      }
      at += 8 + size + (size & 1);
      if (at > bytes.length) throw new Error(invalid);
    }
  }
  if (!width || !height) throw new Error(invalid);
  if (width > MAX_EDGE || height > MAX_EDGE || width * height > MAX_WORKER_IMAGE_PIXELS)
    throw new Error(
      "사진 크기가 너무 커요. 가로·세로 8,192px 이하, 1,600만 화소 이하 사진을 선택해 주세요.",
    );
  return { width, height };
}

function thumbnail(image: ImageData): ImageData {
  const scale = Math.min(1, 1024 / Math.max(image.width, image.height));
  const width = Math.max(1, Math.round(image.width * scale)),
    height = Math.max(1, Math.round(image.height * scale));
  if (scale === 1) return image;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const source =
        (Math.min(image.height - 1, Math.floor(y / scale)) * image.width +
          Math.min(image.width - 1, Math.floor(x / scale))) *
        4;
      data.set(image.data.subarray(source, source + 4), (y * width + x) * 4);
    }
  return { data, width, height, colorSpace: "srgb" } as ImageData;
}

export function createWorkerImageProcessor(
  modules: Record<"png" | "jpeg" | "webp", WebAssembly.Module>,
) {
  let busy = false;
  let pngReady: Promise<unknown> | undefined;
  return async (bytes: Uint8Array, declaredType: string) => {
    const verified = validateAvatarBytes(bytes, declaredType);
    const dimensions = imageDimensions(bytes, verified.contentType);
    if (busy) throw new Error("사진을 처리 중이에요. 잠시 뒤 다시 선택해 주세요.");
    busy = true;
    const started = performance.now();
    try {
      pngReady ??= Promise.all([pngInit(modules.png), pngEncodeInit(modules.png)]);
      await pngReady;
      const buffer = bytes.slice().buffer;
      let image: ImageData;
      if (verified.contentType === "image/png") image = await pngDecode(buffer);
      else if (verified.contentType === "image/jpeg") {
        // A malformed input can abort Emscripten; a fresh instance prevents poisoning later requests.
        await jpegInit(modules.jpeg);
        image = await jpegDecode(buffer, { preserveOrientation: true });
      } else {
        await webpInit(modules.webp);
        image = await webpDecode(buffer);
      }
      if (
        image.width * image.height !== dimensions.width * dimensions.height ||
        image.data.length !== image.width * image.height * 4
      )
        throw new Error(invalid);
      // Bounds late results, but does not interrupt synchronous Wasm execution.
      if (performance.now() - started > 5000) throw new Error(invalid);
      const output = new Uint8Array(await pngEncode(thumbnail(image)));
      if (performance.now() - started > 5000 || output.length > MAX_AVATAR_BYTES)
        throw new Error(invalid);
      return { bytes: output, contentType: "image/png" as const, extension: "png" };
    } catch {
      throw new Error(invalid);
    } finally {
      busy = false;
    }
  };
}
