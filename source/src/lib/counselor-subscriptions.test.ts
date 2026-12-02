import { describe, expect, it } from "vitest";
import {
  alertSaveSchema,
  subscriptionSetSchema,
  alertError,
  safeCounselorAlertReadError,
} from "./counselor-subscriptions";
import { notificationDestination } from "./notification-destination";
const id = "10000000-0000-4000-8000-000000000001";
describe("subscription input and internal destinations", () => {
  it("rejects caller-owned identities and invalid request contracts", () => {
    const base = { counselorId: id, kind: "return", active: true, revision: 0, requestId: id };
    expect(subscriptionSetSchema.parse(base)).toEqual(base);
    for (const input of [
      { ...base, ownerId: id },
      { ...base, kind: "sms" },
      { ...base, revision: -1 },
      { ...base, requestId: "bad" },
    ])
      expect(subscriptionSetSchema.safeParse(input).success).toBe(false);
  });
  it("rejects inverted windows, non-trial flash and arbitrary destinations", () => {
    const base = {
      id: null,
      counselorId: id,
      kind: "return",
      title: "휴가",
      startsAt: "2099-01-01T00:00:00Z",
      endsAt: "2099-01-01T01:00:00Z",
      isTest: true,
      revision: 0,
      requestId: id,
    };
    expect(alertSaveSchema.safeParse(base).success).toBe(true);
    expect(alertSaveSchema.safeParse({ ...base, endsAt: base.startsAt }).success).toBe(false);
    expect(alertSaveSchema.safeParse({ ...base, kind: "flash_trial", isTest: false }).success).toBe(
      false,
    );
    expect(notificationDestination("/counselor-events/" + id)).toBe("/counselor-events/" + id);
    for (const bad of [
      "https://evil.invalid/" + id,
      "//evil.invalid",
      "/counselor-events/" + id + "?redirect=https://evil.invalid",
      "/counselor-events/../private",
      "/counselor-events/%2f",
    ])
      expect(notificationDestination(bad)).toBeNull();
  });
  it("keeps booking conflicts distinct from permissions and unavailable data", () => {
    expect(alertError("ALERT_BOOKING_CONFLICT")).toContain("예약과 겹치는");
    expect(alertError("ALERT_FORBIDDEN")).toContain("권한");
    expect(alertError("ALERT_UNAVAILABLE")).toContain("지금 볼 수 없는");
  });
  it("allows only exact authored read notices and suppresses private error details", () => {
    for (const code of ["AUTH_REQUIRED", "ALERT_FORBIDDEN", "ALERT_UNAVAILABLE"]) {
      const notice = alertError(code);
      expect(safeCounselorAlertReadError(new Error(notice))).toBe(notice);
    }
    expect(safeCounselorAlertReadError(new Error("계정이 변경되었습니다."))).toBe(
      "다시 로그인해 주세요.",
    );
    for (const error of [
      new Error("ALERT_UNAVAILABLE internal_id=private-event"),
      new Error("지금 볼 수 없는 알림이에요. 비공개 일정=secret"),
      new Error("DB 오류: synthetic-secret-token"),
      { message: "지금 볼 수 없는 알림이에요." },
      "다시 로그인해 주세요.",
      null,
    ])
      expect(safeCounselorAlertReadError(error)).toBe(
        "알림 정보를 불러오지 못했어요. 다시 시도해 주세요.",
      );
  });
});
