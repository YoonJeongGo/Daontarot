import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { tarotReadingSchema, type TarotReadingInput } from "@/lib/tarot-reading-input";

export const generateTarotReading = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: TarotReadingInput) => tarotReadingSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { runTarotReading } = await import("@/server/tarot-reading");
    return runTarotReading(data, {
      userId: context.userId,
      supabase: context.supabase as unknown as import("@/server/tarot-reading").TarotRpcClient,
    });
  });
