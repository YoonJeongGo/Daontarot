import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { staffLoginDestination } from "./staff-login";

export const staffLoginDestinationFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({ redirectTo: z.string().max(2048).nullable().optional() })
      .strict()
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const verified = await context.supabase.auth.getUser();
    if (verified.error || verified.data.user?.id !== context.userId)
      throw new Error("다시 로그인해 주세요.");
    const [roles, counselors, permissions] = await Promise.all([
      context.supabase.from("user_roles").select("role").eq("user_id", context.userId),
      context.supabase.from("tarotists").select("id").eq("user_id", context.userId).limit(1),
      (
        context.supabase as unknown as {
          rpc(name: string): PromiseLike<{ data: { permission: string }[] | null; error: unknown }>;
        }
      ).rpc("my_permissions"),
    ]);
    if (
      roles.error ||
      counselors.error ||
      permissions.error ||
      !roles.data ||
      !counselors.data ||
      !permissions.data
    )
      throw new Error("계정 권한을 확인하지 못했어요. 다시 시도해 주세요.");
    return {
      actorId: context.userId,
      destination: staffLoginDestination(data.redirectTo, {
        admin: roles.data.some((row) => row.role === "admin"),
        operations: permissions.data.some((row) => row.permission === "ops.view"),
        counselor: counselors.data.length > 0,
      }),
    };
  });
