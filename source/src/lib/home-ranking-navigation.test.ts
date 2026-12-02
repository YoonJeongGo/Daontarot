import { describe, expect, it } from "vitest";
import { homeRankingAnchor, homeRankingKind, resolveHomeRankingHash } from "./community-types";

const id = "20000000-0000-4000-8000-000000000001";
describe("home ranking navigation metadata", () => {
  it.each(["hot", "top"] as const)("retains the exact %s list and card", (kind) => {
    expect(homeRankingKind(kind)).toBe(kind);
    expect(homeRankingAnchor(kind, id)).toBe(`home-ranking-${kind}-${id}`);
    expect(resolveHomeRankingHash(`#home-ranking-${kind}-${id}`)).toEqual({
      target: `home-ranking-${kind}-${id}`,
      fallback: `home-ranking-${kind}`,
    });
    expect(resolveHomeRankingHash(`home-ranking-${kind}`)).toEqual({
      target: `home-ranking-${kind}`,
      fallback: `home-ranking-${kind}`,
    });
  });
  it.each([undefined, null, "HOT", " hot ", "https://untrusted.invalid", ["hot"], {}, "top/../"])(
    "does not interpret untrusted origin %j as a home rank",
    (value) => expect(homeRankingKind(value)).toBeUndefined(),
  );
  it.each([
    "home-ranking-other",
    "home-ranking-hot-../../admin",
    "home-ranking-top-//untrusted.invalid",
    "home-ranking-hot-not-a-uuid",
    "https://untrusted.invalid/#home-rankings",
  ])("rejects a malformed or foreign anchor %s", (hash) =>
    expect(resolveHomeRankingHash(hash)).toBeNull(),
  );
  it("uses only a verified UUID in a card anchor and supports the home shortcut", () => {
    expect(homeRankingAnchor("hot", "../../admin")).toBe("home-ranking-hot");
    expect(resolveHomeRankingHash("#home-rankings")).toEqual({
      target: "home-rankings",
      fallback: "home-rankings",
    });
  });
});
