import { createClient } from "@supabase/supabase-js";
import { defineTool } from "@lovable.dev/mcp-js";
import { z } from "zod";

export default defineTool({
  name: "list_tarotists",
  title: "List tarotists",
  description:
    "List active tarot masters ('타로 선생님') available for consultations, including name, title, specialty, years of experience, rating, and 30-minute session price.",
  inputSchema: {
    limit: z
      .number()
      .int()
      .min(1)
      .max(50)
      .optional()
      .describe("Maximum number of tarotists to return (default 20)."),
  },
  annotations: {
    readOnlyHint: true,
    idempotentHint: true,
    openWorldHint: false,
  },
  handler: async ({ limit }) => {
    const url = process.env.SUPABASE_URL;
    const key = process.env.SUPABASE_PUBLISHABLE_KEY;
    if (!url || !key) {
      return {
        content: [{ type: "text", text: "Server is missing Supabase configuration." }],
        isError: true,
      };
    }
    const client = createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data, error } = await client
      .from("tarotists")
      .select("id, slug, name, title, specialty, years, rating, reviews_count, price_30min")
      .eq("is_active", true)
      .order("rating", { ascending: false })
      .limit(limit ?? 20);
    if (error) {
      return {
        content: [{ type: "text", text: error.message }],
        isError: true,
      };
    }
    const rows = data ?? [];
    return {
      content: [
        {
          type: "text",
          text:
            rows.length === 0
              ? "No active tarotists found."
              : rows
                  .map(
                    (r) =>
                      `- ${r.name} (${r.title ?? "—"}) · ${r.specialty ?? "—"} · ${r.years ?? 0}y · ★${r.rating ?? 0} (${r.reviews_count ?? 0}) · 30분 ${r.price_30min ?? 0}원`,
                  )
                  .join("\n"),
        },
      ],
      structuredContent: { tarotists: rows },
    };
  },
});
