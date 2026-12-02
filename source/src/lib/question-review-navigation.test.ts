import { describe, expect, it } from "vitest";
import { questionReviewReturn, questionReviewsHref } from "./question-review-navigation";
const id = "12345678-1234-4000-8000-123456789abc";
describe("question review return path", () => {
  it("preserves a validated question and its list filters/position", () => {
    const from = `/question-requests?scope=all&kind=choice&status=closed&sort=answers&page=2&id=${id}&position=800`;
    expect(questionReviewReturn(from)).toBe(from);
    const to = new URL(questionReviewsHref(id, "followup", from), "https://local.invalid");
    expect(to.pathname).toBe("/reviews");
    expect(to.searchParams.get("tarotistId")).toBe(id);
    expect(to.searchParams.get("mode")).toBe("followup");
    expect(to.searchParams.get("questionReturn")).toBe(from);
    expect(questionReviewReturn(`/questions/${id}`)).toBe(`/questions/${id}`);
  });
  it("rejects external, login, malformed and fragment navigation", () => {
    for (const value of [
      "https://evil.invalid",
      "//evil.invalid",
      "/login?redirectTo=/admin",
      "/question-requests#x",
      "/questions/not-an-id",
      "/%2fquestion-requests",
      "/question-requests\\evil",
      "/question-requests\n",
    ]) {
      expect(questionReviewReturn(value)).toBeUndefined();
    }
    expect(questionReviewReturn(`/question-requests?id=no&next=https://evil.invalid`)).toBe(
      "/question-requests",
    );
  });
});
