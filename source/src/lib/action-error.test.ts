import { describe, expect, it } from "vitest";
import { safeActionError } from "./action-error";
describe("safe user-facing action errors", () => {
  it("preserves the exact reviewed image-file instructions", () => {
    for (const notice of [
      "비어 있지 않은 5MB 이하 이미지를 선택해주세요",
      "파일 내용과 형식이 일치하는 PNG, JPEG, WebP 이미지만 사용할 수 있어요",
      "이미지를 읽을 수 없어요. 손상되지 않은 PNG, JPEG, WebP 파일을 선택해 주세요.",
      "움직이지 않는 사진을 선택해 주세요.",
      "사진 크기가 너무 커요. 가로·세로 8,192px 이하, 1,600만 화소 이하 사진을 선택해 주세요.",
      "사진 크기가 너무 커요. 1,600만 화소 이하 사진을 선택해 주세요.",
      "저장할 사진이 5MB를 넘어요. 더 작은 사진을 선택해 주세요.",
    ])
      expect(safeActionError(new Error(notice))).toBe(notice);
  });
  it("separates authentication, authority, conflict, rate and connection failures", () => {
    expect(safeActionError({ code: "PGRST301", message: "secret jwt" })).toContain("다시 로그인");
    expect(safeActionError({ code: "42501", message: "private.table" })).toBe(
      "이 작업을 할 권한이 없습니다.",
    );
    expect(safeActionError(new Error("FORUM_CONFLICT private.table"))).toContain("최신 내용");
    expect(safeActionError({ status: 429, message: "raw secret-token" })).toContain("잠시 후");
    expect(safeActionError(new TypeError("Failed to fetch http://private-host"))).toContain(
      "네트워크",
    );
    expect(safeActionError({ code: "23514", message: "private constraint value" })).toBe(
      "입력 내용을 확인해 주세요.",
    );
    expect(safeActionError(new Error("QNA_NOT_FOUND"))).toContain("목록을 새로");
  });
  it("never forwards raw Korean/English SQL details or arbitrary string payloads", () => {
    for (const error of [
      new Error("private.messages token=secret-value"),
      new Error("오류: 계좌·키 secret-value"),
      { message: "relation private.table does not exist", code: "42P01" },
      "secret-value",
      null,
      undefined,
    ]) {
      expect(safeActionError(error, "일정을 불러오지 못했습니다.")).toBe(
        "일정을 불러오지 못했습니다.",
      );
    }
  });
  it("preserves exact local business-result checks without trusting appended server text", () => {
    const notice = "예약 취소 결과를 확인하지 못했어요. 예약 내역을 다시 확인해주세요.";
    expect(safeActionError(new Error(notice))).toBe(notice);
    expect(safeActionError(new Error(notice + " token=secret-value"))).not.toContain(
      "secret-value",
    );
    expect(safeActionError(new Error("화면이 변경되어 내보내기를 중단했습니다"))).toBe(
      "화면이 변경되어 내보내기를 중단했습니다",
    );
  });
});
