import { describe, expect, it } from "vitest";
import { fortuneSaveSchema, fortunePersonSchema, solarDateSchema } from "./fortune";
const person = { birthDate: "2000-02-29", birthTime: null, sex: "unspecified" };
const input = { label: "", calendar: "solar", people: [person], relationship: null, consent: true };
const save = {
  id: null,
  kind: "daily",
  input,
  revision: 0,
  requestId: "40000000-0000-4000-8000-000000000001",
};
describe("fortune input is explicit data, never an invented analysis", () => {
  it.each(["2001-02-29", "2000-02-30", "2020-13-01", "9999-01-01", "0000-01-01", "2000-2-1"])(
    "rejects invalid or future solar date %s",
    (value) => expect(solarDateSchema.safeParse(value).success).toBe(false),
  );
  it("accepts leap dates and preserves unknown time and unspecified gender", () => {
    expect(fortuneSaveSchema.parse(save).input.people[0]).toEqual(person);
    expect(fortunePersonSchema.safeParse({ ...person, birthTime: "23:59" }).success).toBe(true);
    expect(fortunePersonSchema.safeParse({ ...person, birthTime: "24:00" }).success).toBe(false);
  });
  it("rejects lunar impersonation, missing consent and client-supplied results", () => {
    for (const changed of [
      { ...input, calendar: "lunar" },
      { ...input, consent: false },
      { ...input, result: { score: 100 } },
    ])
      expect(fortuneSaveSchema.safeParse({ ...save, input: changed }).success).toBe(false);
    expect(fortuneSaveSchema.safeParse({ ...save, resultStatus: "complete" }).success).toBe(false);
  });
  it("requires two people and a relationship for compatibility, and one for daily", () => {
    expect(fortuneSaveSchema.safeParse({ ...save, kind: "compatibility" }).success).toBe(false);
    const pair = {
      ...input,
      people: [person, { ...person, birthDate: "1999-01-01" }],
      relationship: "friend",
    };
    expect(
      fortuneSaveSchema.safeParse({ ...save, kind: "compatibility", input: pair }).success,
    ).toBe(true);
    expect(fortuneSaveSchema.safeParse({ ...save, input: pair }).success).toBe(false);
  });
});
