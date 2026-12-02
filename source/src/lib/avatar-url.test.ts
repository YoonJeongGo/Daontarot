import { describe, expect, it, vi } from "vitest";
import { resolveAvatarDisplayUrl } from "./avatar-url";

const userId = "33333333-3333-3333-3333-333333333333";
const origin = "https://synthetic-project.supabase.co";
const path = `${userId}/avatar-previous.png`;
const signedUrl = `${origin}/storage/v1/object/sign/avatars/${path}?token=new-synthetic`;

function resolve(value: string, supabaseUrl: string | undefined = origin) {
  const signPath = vi.fn().mockResolvedValue(signedUrl);
  return { result: resolveAvatarDisplayUrl({ value, userId, supabaseUrl, signPath }), signPath };
}

describe("avatar display URL compatibility and ownership", () => {
  it.each([
    path,
    `${origin}/storage/v1/object/public/avatars/${path}`,
    `${origin}/storage/v1/object/sign/avatars/${path}?token=expired-synthetic`,
    `${origin}/storage/v1/object/authenticated/avatars/${path}`,
  ])("signs the owned object path in %s", async (value) => {
    const { result, signPath } = resolve(value);
    expect(await result).toBe(signedUrl);
    expect(signPath).toHaveBeenCalledExactlyOnceWith(path);
  });

  it("keeps an external HTTPS provider photo without signing", async () => {
    const value = "https://k.kakaocdn.net/dn/synthetic/img_640x640.jpg";
    const { result, signPath } = resolve(value);
    expect(await result).toBe(value);
    expect(signPath).not.toHaveBeenCalled();
  });

  it.each([
    `${origin}/storage/v1/object/public/avatars/another-user/avatar.png`,
    `${origin}/storage/v1/object/public/another-bucket/${path}`,
    `${origin}/storage/v1/object/public/avatars/${userId}/bad%252fpath.png`,
    `${origin}/storage/v1/object/public/avatars/${userId}/bad%5cpath.png`,
    `${origin}/storage/v1/object/public/avatars/${userId}/bad%ZZ.png`,
    `${origin}/storage/v1/object/public/avatars/${userId}/`,
    `https://another-project.supabase.co/storage/v1/object/public/avatars/${path}`,
    `https://user:password@synthetic-project.supabase.co/storage/v1/object/public/avatars/${path}`,
    `https://synthetic-project.supabase.co/unknown/${path}`,
    `http://k.kakaocdn.net/dn/synthetic/image.jpg`,
    `javascript:alert(1)`,
    `${userId}/../another-user/avatar.png`,
    `${userId}/`,
    `//another.example/avatar.png`,
  ])("rejects unsafe or non-owned input %s", async (value) => {
    const { result, signPath } = resolve(value);
    expect(await result).toBe("");
    expect(signPath).not.toHaveBeenCalled();
  });

  it("fails closed for an unconfigured project storage URL", async () => {
    const { result, signPath } = resolve(`${origin}/storage/v1/object/public/avatars/${path}`, "");
    expect(await result).toBe("");
    expect(signPath).not.toHaveBeenCalled();
  });

  it("supports only the explicitly configured localhost HTTP storage origin", async () => {
    const localOrigin = "http://127.0.0.1:54321";
    const { result, signPath } = resolve(
      `${localOrigin}/storage/v1/object/public/avatars/${path}`,
      localOrigin,
    );
    expect(await result).toBe(signedUrl);
    expect(signPath).toHaveBeenCalledWith(path);
  });

  it("does not leave profile load rejected when storage signing fails", async () => {
    expect(
      await resolveAvatarDisplayUrl({
        value: path,
        userId,
        supabaseUrl: origin,
        signPath: vi.fn().mockRejectedValue(new Error("synthetic storage denied")),
      }),
    ).toBe("");
  });
});
