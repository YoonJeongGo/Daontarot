import type { ComponentType } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { installRouteHarness, makeSupabaseClient } from "@/test/route-harness";

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.resetModules();
});

it("re-signs an owned legacy public avatar URL after the bucket becomes private", async () => {
  const userId = "33333333-3333-3333-3333-333333333333";
  const origin = "https://synthetic-project.supabase.co";
  const path = `${userId}/avatar-previous.png`;
  const signedUrl = `${origin}/storage/v1/object/sign/avatars/${path}?token=synthetic`;
  const createSignedUrl = vi.fn().mockResolvedValue({ data: { signedUrl }, error: null });
  vi.stubEnv("VITE_SUPABASE_URL", origin);
  const client = {
    ...makeSupabaseClient({
      profiles: {
        single: {
          display_name: "합성 사용자",
          avatar_url: `${origin}/storage/v1/object/public/avatars/${path}`,
        },
      },
    }),
    storage: { from: vi.fn().mockReturnValue({ createSignedUrl }) },
  };
  installRouteHarness({ reset: true, auth: { user: { id: userId } }, supabase: client });
  const { Route } = await import("./mypage");
  const MyPage = Route.options.component as ComponentType;
  render(<MyPage />);

  await waitFor(() => expect(screen.getByAltText("프로필")).toHaveAttribute("src", signedUrl));
  expect(client.storage.from).toHaveBeenCalledWith("avatars");
  expect(createSignedUrl).toHaveBeenCalledWith(path, 60 * 60);
});

it("ignores the previous account's delayed signed avatar after an account change", async () => {
  const origin = "https://synthetic-project.supabase.co";
  const userId = "33333333-3333-3333-3333-333333333333";
  const auth = { user: { id: userId } };
  const profile = {
    single: { display_name: "이전 합성 사용자", avatar_url: `${userId}/avatar.png` },
  };
  let completeSignature!: (value: { data: { signedUrl: string }; error: null }) => void;
  const createSignedUrl = vi.fn().mockReturnValue(
    new Promise((resolve) => {
      completeSignature = resolve;
    }),
  );
  vi.stubEnv("VITE_SUPABASE_URL", origin);
  const client = {
    ...makeSupabaseClient({ profiles: profile }),
    storage: { from: vi.fn().mockReturnValue({ createSignedUrl }) },
  };
  installRouteHarness({ reset: true, auth, supabase: client });
  const { Route } = await import("./mypage");
  const MyPage = Route.options.component as ComponentType;
  const { rerender } = render(<MyPage />);
  await waitFor(() => expect(createSignedUrl).toHaveBeenCalledOnce());

  auth.user = { id: "44444444-4444-4444-4444-444444444444" };
  profile.single = {
    display_name: "현재 합성 사용자",
    avatar_url: "https://k.kakaocdn.net/dn/synthetic/current.jpg",
  };
  rerender(<MyPage />);
  await waitFor(() =>
    expect(screen.getByAltText("프로필")).toHaveAttribute("src", profile.single.avatar_url),
  );
  await act(async () => {
    completeSignature({ data: { signedUrl: `${origin}/previous-signed.png` }, error: null });
  });
  expect(screen.getByAltText("프로필")).toHaveAttribute("src", profile.single.avatar_url);
  expect(screen.getByText("현재 합성 사용자 님")).toBeInTheDocument();
});
