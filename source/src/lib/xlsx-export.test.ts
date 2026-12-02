// @vitest-environment node
import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";

describe("admin XLSX export compatibility", () => {
  it("preserves Korean sheets, amounts and customer text through an exported workbook", () => {
    const summary = [{ 예약자: "합성 고객", 예약건수: 2, 총금액: 60000 }];
    const details = [{ 예약자: '=HYPERLINK("https://example.invalid")', 인원: 2, 금액: 60000 }];
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(summary), "예약자");
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(details), "예약내역");
    expect(workbook.Sheets["예약내역"]?.["A2"]).toMatchObject({ t: "s", v: details[0]!.예약자 });
    expect(workbook.Sheets["예약내역"]?.["A2"].f).toBeUndefined();
    const bytes = XLSX.write(workbook, { type: "buffer", bookType: "xlsx" });
    // Only a synthetic workbook written by this test is parsed; the app's
    // external spreadsheet import remains outside the implemented feature set.
    const result = XLSX.read(bytes, { type: "buffer" });
    expect(XLSX.utils.sheet_to_json(result.Sheets["예약자"]!)).toEqual(summary);
    expect(XLSX.utils.sheet_to_json(result.Sheets["예약내역"]!)).toEqual(details);
  });
});
