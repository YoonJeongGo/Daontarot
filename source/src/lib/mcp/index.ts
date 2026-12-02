import { auth, defineMcp } from "@lovable.dev/mcp-js";
import listTarotistsTool from "./tools/list-tarotists";
import interpretTarotCardsTool from "./tools/interpret-tarot-cards";

const projectRef = import.meta.env["VITE_SUPABASE_PROJECT_ID"] ?? "project-ref-unset";

export default defineMcp({
  name: "daon-tarot-mcp",
  title: "다온신타로 MCP",
  version: "0.1.0",
  instructions:
    "Tools for 다온신타로. Use `list_tarotists` to browse active tarot masters and their pricing, or `interpret_tarot_cards` to generate a Korean past/present/future tarot reading from a question and 3 drawn cards.",
  auth: auth.oauth.issuer({
    issuer: `https://${projectRef}.supabase.co/auth/v1`,
    acceptedAudiences: "authenticated",
  }),
  tools: [listTarotistsTool, interpretTarotCardsTool],
});
