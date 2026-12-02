import { createClient } from "@supabase/supabase-js";
import { defineTool } from "@lovable.dev/mcp-js";
import { tarotReadingShape } from "@/lib/tarot-reading-input";
import { runTarotReading, TarotReadingError } from "@/server/tarot-reading";

export default defineTool({
  name: "interpret_tarot_cards",
  title: "Interpret tarot cards",
  description:
    "Generate and save a Korean three-card reading for the authenticated customer. Use a new requestId UUID for a new intentional reading, and reuse the same requestId and payload to check/retry that request without another AI call.",
  inputSchema: tarotReadingShape,
  annotations: { readOnlyHint: false, idempotentHint: true, openWorldHint: true },
  handler: async (input, context) => {
    if (!context.isAuthenticated() || !context.getToken() || !context.getUserId()) {
      return { content: [{ type: "text", text: "로그인 후 이용해주세요." }], isError: true };
    }
    const url = process.env.SUPABASE_URL;
    const key = process.env.SUPABASE_PUBLISHABLE_KEY;
    if (!url || !key)
      return {
        content: [{ type: "text", text: "AI 서비스가 구성되지 않았습니다." }],
        isError: true,
      };
    try {
      const token = context.getToken()!;
      const userId = context.getUserId()!;
      const client = createClient(url, key, {
        global: { headers: { Authorization: `Bearer ${token}` } },
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const { data, error } = await client.auth.getClaims(token);
      if (error || data?.claims?.sub !== userId)
        return {
          content: [{ type: "text", text: "로그인 세션을 확인하지 못했습니다." }],
          isError: true,
        };
      const result = await runTarotReading(input, { supabase: client, userId });
      return {
        content: [{ type: "text", text: result.interpretation }],
        structuredContent: result,
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text:
              error instanceof TarotReadingError ? error.message : "AI 요청을 완료하지 못했습니다.",
          },
        ],
        isError: true,
      };
    }
  },
});
