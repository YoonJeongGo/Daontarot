import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { parseProfileInput, validateProfileName } from "@/lib/profile-validation";

export const saveProfileFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => parseProfileInput(input))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const { data: saved, error } = await supabase
      .from("profiles")
      .update({ display_name: data.displayName, phone: data.phone })
      .eq("user_id", userId)
      .select("display_name, phone")
      .maybeSingle();

    if (error || !saved) {
      throw new Error("프로필 저장에 실패했어요");
    }

    return { ok: true, displayName: data.displayName, phone: data.phone };
  });

export const saveDisplayNameFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => {
    const name = (input as { displayName?: unknown } | null)?.displayName;
    const error = validateProfileName(name);
    if (error) throw new Error(error);
    return { displayName: (name as string).trim() };
  })
  .handler(async ({ data, context }) => {
    const { data: saved, error } = await context.supabase
      .from("profiles")
      .update({ display_name: data.displayName })
      .eq("user_id", context.userId)
      .select("display_name")
      .maybeSingle();
    if (error || !saved) throw new Error("프로필 저장에 실패했어요");
    return { ok: true, displayName: saved.display_name };
  });
