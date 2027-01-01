import { supabase } from "@/integrations/supabase/client";
import { resolveAvatarDisplayUrl } from "@/lib/avatar-url";

export function loadAccountProfile(userId: string) {
  return supabase
    .from("profiles")
    .select("display_name, avatar_url")
    .eq("user_id", userId)
    .maybeSingle();
}

export function updateAccountPassword(password: string) {
  return supabase.auth.updateUser({ password });
}

/**
 * avatar_url 은 비공개 avatars 버킷의 스토리지 경로이거나,
 * 이전 공개 버킷 URL 또는 카카오 등 외부 제공자의 절대 URL 일 수 있습니다.
 * 소유한 스토리지 객체는 현재 권한으로 짧은 수명의 서명 URL 을 생성합니다.
 */
export async function resolveAvatarUrl(value: string, userId: string): Promise<string> {
  return resolveAvatarDisplayUrl({
    value,
    userId,
    supabaseUrl: import.meta.env.VITE_SUPABASE_URL,
    signPath: async (path) => {
      const { data, error } = await supabase.storage.from("avatars").createSignedUrl(path, 60 * 60);
      return error ? "" : data?.signedUrl;
    },
  });
}
