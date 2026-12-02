import { describe, expect, it } from "vitest";
import { defaultParseSearch, defaultStringifySearch } from "@tanstack/router-core";
import { parseSupportTicketSearch, supportTicketReturn } from "./support-ticket-navigation";

describe("support inquiry topic navigation", () => {
  it("roundtrips the existing onboarding topic without private inquiry text or a redirect", () => {
    const raw = defaultParseSearch(
      defaultStringifySearch({
        topic: "onboarding",
        subject: "private title",
        body: "private text",
        redirectTo: "https://outside.invalid",
      }),
    );
    const safe = parseSupportTicketSearch(raw);
    expect(safe).toEqual({ topic: "onboarding" });
    expect(supportTicketReturn(safe)).toBe("/support?topic=onboarding");
  });

  it.each([
    undefined,
    null,
    true,
    ["onboarding"],
    { topic: "onboarding" },
    "unknown",
    "__proto__",
    "constructor",
  ])("ignores unsupported or ambiguous topic %j", (topic) => {
    expect(parseSupportTicketSearch({ topic })).toEqual({});
    expect(supportTicketReturn(parseSupportTicketSearch({ topic }))).toBe("/support");
  });
});
