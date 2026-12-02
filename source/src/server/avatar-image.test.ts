// @vitest-environment node
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { prepareAvatarImage, MAX_AVATAR_EDGE } from "./avatar-image";
const image = () => sharp({ create: { width: 3, height: 2, channels: 3, background: "#655291" } });
describe("avatar complete decoder and sanitized output", () => {
  it.each(["png", "jpeg", "webp"] as const)(
    "decodes and reencodes an ordinary %s photo",
    async (format) => {
      const bytes = await image().toFormat(format).toBuffer();
      const result = await prepareAvatarImage(bytes, `image/${format}`);
      const meta = await sharp(result.bytes).metadata();
      expect(meta).toMatchObject({ format, width: 3, height: 2 });
      expect((await sharp(result.bytes).raw().toBuffer()).length).toBe(18);
      expect(result.extension).toBe(format === "jpeg" ? "jpg" : format);
    },
  );
  it("removes EXIF/ICC metadata and applies orientation before storing new image bytes", async () => {
    const bytes = await image()
      .jpeg()
      .withExif({
        IFD0: { Artist: "Synthetic author", ImageDescription: "Private synthetic metadata" },
      })
      .withMetadata({ orientation: 6 })
      .toBuffer();
    expect((await sharp(bytes).metadata()).exif).toBeDefined();
    const result = await prepareAvatarImage(bytes, "image/jpeg");
    const meta = await sharp(result.bytes).metadata();
    expect(meta).toMatchObject({ width: 2, height: 3 });
    expect(meta.exif).toBeUndefined();
    expect(meta.xmp).toBeUndefined();
    expect(meta.icc).toBeUndefined();
    expect(meta.orientation).toBeUndefined();
    expect(Buffer.from(result.bytes).includes(Buffer.from("Synthetic author"))).toBe(false);
  });
  it("rejects oversized dimensions before image output", async () => {
    const bytes = await sharp({
      create: { width: MAX_AVATAR_EDGE + 1, height: 1, channels: 3, background: "black" },
    })
      .png()
      .toBuffer();
    await expect(prepareAvatarImage(bytes, "image/png")).rejects.toThrow("사진 크기가 너무 커요");
    const largePixels = await sharp({
      create: { width: 4096, height: 4096, channels: 3, background: "black" },
    })
      .png()
      .toBuffer();
    await expect(prepareAvatarImage(largePixels, "image/png")).rejects.toThrow();
  });
  it("rejects a real two-frame WebP instead of silently turning it into a static picture", async () => {
    const bytes = await sharp(Buffer.from([255, 0, 0, 0, 0, 255]), {
      raw: { width: 1, height: 2, channels: 3, pageHeight: 1 },
    })
      .webp({ loop: 0, delay: [100, 100] })
      .toBuffer();
    expect((await sharp(bytes, { animated: true }).metadata()).pages).toBe(2);
    await expect(prepareAvatarImage(bytes, "image/webp")).rejects.toThrow("움직이지 않는 사진");
  });
  it("rejects damaged image data even when its wrapper signature and MIME agree", async () => {
    const damaged = new Uint8Array(
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZlY8AAAAASUVORK5CYII=",
        "base64",
      ),
    );
    await expect(prepareAvatarImage(damaged, "image/png")).rejects.toThrow(
      "이미지를 읽을 수 없어요",
    );
    await expect(prepareAvatarImage(await image().png().toBuffer(), "image/jpeg")).rejects.toThrow(
      "파일 내용과 형식",
    );
  });
});
