// @vitest-environment node
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import sharp from "sharp";
import { createWorkerImageProcessor } from "./avatar-codec";
const require = createRequire(import.meta.url);
const moduleFrom = (name: string) => new WebAssembly.Module(readFileSync(require.resolve(name)));
const prepareAvatarImage = createWorkerImageProcessor({
  png: moduleFrom("@jsquash/png/codec/pkg/squoosh_png_bg.wasm"),
  jpeg: moduleFrom("@jsquash/jpeg/codec/dec/mozjpeg_dec.wasm"),
  webp: moduleFrom("@jsquash/webp/codec/dec/webp_dec.wasm"),
});

describe("Worker Wasm image processor", () => {
  it("applies JPEG orientation before discarding EXIF", async () => {
    const bytes = await sharp({ create: { width: 12, height: 8, channels: 3, background: "red" } })
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toBuffer();
    const output = await prepareAvatarImage(bytes, "image/jpeg");
    expect(await sharp(output.bytes).metadata()).toMatchObject({ width: 8, height: 12 });
    expect((await sharp(output.bytes).metadata()).exif).toBeUndefined();
  });
  it("rejects PNG CRC damage even when the codec can decode its pixels", async () => {
    const corrupt = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZlY8AAAAASUVORK5CYII=",
      "base64",
    );
    await expect(prepareAvatarImage(corrupt, "image/png")).rejects.toThrow(
      "이미지를 읽을 수 없어요",
    );
  });
  it("decodes a valid PNG and strips metadata by re-encoding", async () => {
    const png = new Uint8Array(
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEklEQVQImWNIDZqYGjSRAUIBACM+BSF50jzuAAAAAElFTkSuQmCC",
        "base64",
      ),
    );
    const result = await prepareAvatarImage(png, "image/png");
    const decoded = await sharp(result.bytes).metadata();
    expect(decoded.width).toBe(2);
    expect(decoded.height).toBe(2);
    expect(decoded.exif).toBeUndefined();
    expect(decoded.icc).toBeUndefined();
  });
  it.each(["png", "jpeg", "webp"] as const)(
    "normal %s survives rejection and re-encodes into a fresh PNG",
    async (format) => {
      const bytes = await sharp({
        create: {
          width: 40,
          height: 30,
          channels: 4,
          background: { r: 50, g: 120, b: 90, alpha: 0.4 },
        },
      })
        [format]()
        .toBuffer();
      await expect(
        prepareAvatarImage(bytes.subarray(0, bytes.length - 10), `image/${format}`),
      ).rejects.toThrow();
      const output = await prepareAvatarImage(bytes, `image/${format}`);
      expect(output.contentType).toBe("image/png");
      const image = await sharp(output.bytes).metadata();
      expect([image.width, image.height]).toEqual([40, 30]);
      expect(image.exif).toBeUndefined();
      if (format !== "jpeg") expect(image.hasAlpha).toBe(true);
    },
  );
  it.each([new Uint8Array(), new TextEncoder().encode("<svg/>"), new Uint8Array(5242881)])(
    "rejects invalid input before allocating a decoder",
    async (bytes) => {
      await expect(prepareAvatarImage(bytes, "image/png")).rejects.toThrow();
    },
  );
});
