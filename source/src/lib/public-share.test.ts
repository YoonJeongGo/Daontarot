import { describe, expect, it, vi } from "vitest";
import {
  eventShareUrl,
  intentShareUrl,
  videoShareUrl,
  runPublicShare,
  clipboardShareAdapter,
  nativeShareAdapter,
} from "./public-share";

const id = "10000000-0000-4000-8000-000000000001";
describe("public share allowlist and injected provider boundary", () => {
  it("builds clean event and invite URLs from only intentional public fields", () => {
    const origin = "https://app.example.invalid/private?access_token=secret#session";
    expect(eventShareUrl(origin, id)).toBe(`https://app.example.invalid/events/${id}`);
    expect(eventShareUrl(origin, id, "a".repeat(32))).toBe(
      `https://app.example.invalid/events/${id}?invite=${"a".repeat(32)}`,
    );
    expect(intentShareUrl(origin, "wish", id)).toBe(
      `https://app.example.invalid/wishes?postId=${id}`,
    );
  });
  it.each([
    "javascript:alert(1)",
    "https://user:pass@app.example.invalid",
    "http://app.example.invalid",
  ])("rejects unsafe origin %s", (origin) => {
    expect(() => eventShareUrl(origin, id)).toThrow();
  });
  it("rejects injected paths, invite query fields and malformed identifiers", () => {
    expect(() => eventShareUrl("https://app.example.invalid", "../login?token=x")).toThrow();
    expect(() =>
      eventShareUrl("https://app.example.invalid", id, `${"a".repeat(32)}&token=x`),
    ).toThrow();
    expect(eventShareUrl("http://127.0.0.1:8080", id)).toBe(`http://127.0.0.1:8080/events/${id}`);
  });
  it("distinguishes unsupported, failed, cancelled and provider hand-off without auto-copy or retry", async () => {
    const send = vi.fn();
    const payload = {
      url: eventShareUrl("https://app.example.invalid", id),
      title: "공개 행사",
      token: "excluded",
    };
    expect(await runPublicShare({ supported: () => false, send }, payload, "share")).toEqual({
      status: "unsupported",
      url: payload.url,
    });
    expect(send).not.toHaveBeenCalled();
    send.mockRejectedValueOnce(new DOMException("cancelled", "AbortError"));
    expect(await runPublicShare({ supported: () => true, send }, payload, "share")).toEqual({
      status: "cancelled",
    });
    send.mockRejectedValueOnce(Error("provider secret detail"));
    expect(await runPublicShare({ supported: () => true, send }, payload, "share")).toEqual({
      status: "failed",
      url: payload.url,
    });
    send.mockResolvedValueOnce(undefined);
    expect(await runPublicShare({ supported: () => true, send }, payload, "share")).toEqual({
      status: "handed-off",
    });
    expect(send).toHaveBeenLastCalledWith({ url: payload.url, title: payload.title });
    expect(send).toHaveBeenCalledTimes(3);
  });
  it("reports copied only after clipboard resolves, and a clipboard AbortError remains failure", async () => {
    const payload = { url: eventShareUrl("https://app.example.invalid", id) };
    const writeText = vi.fn().mockResolvedValue(undefined);
    const adapter = clipboardShareAdapter({ clipboard: { writeText } } as unknown as Navigator);
    expect(await runPublicShare(adapter, payload, "copy")).toEqual({ status: "copied" });
    writeText.mockRejectedValueOnce(new DOMException("denied", "AbortError"));
    expect(await runPublicShare(adapter, payload, "copy")).toEqual({
      status: "failed",
      url: payload.url,
    });
  });
  it("checks real browser support without activating any SDK", async () => {
    const share = vi.fn();
    const payload = { url: eventShareUrl("https://app.example.invalid", id) };
    const adapter = nativeShareAdapter({ share, canShare: () => false } as unknown as Navigator);
    expect(await runPublicShare(adapter, payload, "share")).toEqual({
      status: "unsupported",
      url: payload.url,
    });
    expect(share).not.toHaveBeenCalled();
  });
  it.each([
    "?access_token=private",
    "#session",
    "?invite=" + "a".repeat(32) + "&redirectTo=/mypage",
  ])("rejects extra URL state before provider or fallback: %s", async (suffix) => {
    const send = vi.fn();
    await expect(
      runPublicShare(
        { supported: () => true, send },
        { url: eventShareUrl("https://app.example.invalid", id) + suffix },
        "copy",
      ),
    ).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
  });
});

describe("public video introduction sharing", () => {
  it("builds only the public video introduction URL and drops current-page private state", async () => {
    const url = videoShareUrl(
      "http://127.0.0.1:8080/play/relationship?recordId=private&access_token=private#session",
      id,
    );
    expect(url).toBe(`http://127.0.0.1:8080/videos/${id}`);
    const send = vi.fn().mockResolvedValue(undefined);
    const payload = { url, title: "공개 영상 소개", recordId: "not-shared", result: ["private"] };
    expect(await runPublicShare({ supported: () => true, send }, payload, "copy")).toEqual({
      status: "copied",
    });
    expect(send).toHaveBeenCalledExactlyOnceWith({ url, title: "공개 영상 소개" });
  });
  it.each([
    "/videos/history",
    "/admin/videos",
    `/play/relationship?videoId=${id}`,
    `/videos/${id}?recordId=private`,
    `/videos/${id}?executionId=private`,
    `/videos/${id}?access_token=private`,
    `/videos/${id}?redirectTo=/mypage`,
    `/videos/${id}#session`,
    `/videos/${id}/extra`,
    `/videos/${id}?`,
  ])(
    "rejects noncanonical or private video paths before adapter and fallback: %s",
    async (route) => {
      const send = vi.fn();
      await expect(
        runPublicShare(
          { supported: () => false, send },
          { url: "https://app.example.invalid" + route },
          "copy",
        ),
      ).rejects.toThrow();
      expect(send).not.toHaveBeenCalled();
    },
  );
  it("rejects malformed video identities and origins, without calling any external adapter", () => {
    for (const value of [
      "history",
      "../admin/videos",
      `${id}?recordId=private`,
      "https://outside.invalid",
    ])
      expect(() => videoShareUrl("https://app.example.invalid", value)).toThrow();
    for (const origin of [
      "javascript:alert(1)",
      "https://user:pass@app.example.invalid",
      "http://outside.invalid",
    ])
      expect(() => videoShareUrl(origin, id)).toThrow();
  });
  it("keeps unsupported and cancelled video sharing distinct from completed delivery", async () => {
    const url = videoShareUrl("https://app.example.invalid", id);
    const send = vi.fn().mockRejectedValue(new DOMException("cancelled", "AbortError"));
    expect(await runPublicShare({ supported: () => false, send }, { url }, "share")).toEqual({
      status: "unsupported",
      url,
    });
    expect(send).not.toHaveBeenCalled();
    expect(await runPublicShare({ supported: () => true, send }, { url }, "share")).toEqual({
      status: "cancelled",
    });
  });
});
