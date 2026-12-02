import { describe, expect, it, vi } from "vitest";
import {
  escapeCsvCell,
  escapeExportHtml,
  sanitizeExportCsv,
  sanitizeExportHtml,
} from "./export-safety";

describe("customer text in exports", () => {
  it("renders customer HTML as text inside a table", () => {
    const input = "<img src=x onerror=\"window.opener.location='https://attacker.invalid'\">";
    const doc = new DOMParser().parseFromString(
      `<table><tbody><tr><td>${escapeExportHtml(input)}</td></tr></tbody></table>`,
      "text/html",
    );
    expect(doc.querySelector("img")).toBeNull();
    expect(doc.querySelector("td")?.textContent).toBe(input);
  });
  it.each([
    '=HYPERLINK("https://attacker.invalid")',
    " +1+1",
    "-1+2",
    "@SUM(1)",
    "\tformula",
    "\rformula",
    "\u0000\u001f =1+1",
  ])("neutralizes spreadsheet executable text: %s", (value) => {
    expect(escapeCsvCell(value).replace(/^"/, "").startsWith("'")).toBe(true);
  });
  it("keeps amounts numeric and quotes CSV punctuation", () => {
    expect(escapeCsvCell(-30000)).toBe("-30000");
    expect(escapeCsvCell('김, "고객"')).toBe('"김, ""고객"""');
  });
  it("removes active content from legacy stored print documents", () => {
    const original = `<html><head><meta http-equiv="refresh" content="0;url=https://attacker.invalid"><base href="https://attacker.invalid"><style>td{color:#111}</style></head><body onload="alert(1)"><table id="opener"><tr><td onclick="alert(1)">예약 내역</td></tr></table><script>alert(document.cookie)</script><iframe srcdoc="malicious"></iframe><svg onload="alert(1)"></svg><a href="javascript:alert(1)">이동</a><form action="https://attacker.invalid"><input name="token"></form></body></html>`;
    const doc = new DOMParser().parseFromString(sanitizeExportHtml(original), "text/html");
    expect(doc.querySelector("script,iframe,svg,a,form,input,base")).toBeNull();
    expect(doc.querySelector("[onclick],[onload],[id],[name]")).toBeNull();
    expect(doc.querySelector("td")?.textContent).toBe("예약 내역");
    const metas = Array.from(doc.querySelectorAll("meta[http-equiv]"));
    expect(metas).toHaveLength(1);
    expect(metas[0]?.getAttribute("content")).toContain("default-src 'none'");
    expect(doc.querySelector("style")?.textContent).toContain("td{color:#111}");
  });
  it("parses resource-bearing legacy HTML only through an inert template", () => {
    const parser = vi.spyOn(DOMParser.prototype, "parseFromString").mockImplementation(() => {
      throw new Error("Resource-bearing input must not reach DOMParser");
    });
    const createElement = vi.spyOn(document, "createElement");
    try {
      const safe = sanitizeExportHtml(
        '<img src="https://resource.invalid/image"><iframe src="https://resource.invalid/frame"></iframe><link rel="stylesheet" href="https://resource.invalid/style"><p>보존할 기록</p>',
      );
      expect(parser).not.toHaveBeenCalled();
      expect(createElement).toHaveBeenCalledWith("template");
      expect(safe).toContain("보존할 기록");
      expect(safe).not.toContain("resource.invalid");
    } finally {
      parser.mockRestore();
      createElement.mockRestore();
    }
  });
  it("places CSP before retained print styles and drops nested active templates", () => {
    const safe = sanitizeExportHtml(
      '<style>@import "https://resource.invalid/style"; td{color:#111}</style><template><img src="https://resource.invalid/image"></template><table><tr><td style="background:url(https://resource.invalid/bg)">기록</td></tr></table>',
    );
    expect(safe.indexOf("Content-Security-Policy")).toBeLessThan(safe.indexOf("<style>"));
    expect(safe).not.toContain("<template");
    expect(safe).not.toContain("<img");
    expect(safe).toContain("default-src &#39;none&#39;");
  });
});

describe("legacy CSV re-download", () => {
  it("preserves BOM, mixed line endings, empty cells and quoted punctuation exactly", () => {
    const original =
      '\uFEFF이름,메모,금액\r\n"김, ""고객""","첫 줄\n둘째 줄\r셋째 줄",30000\n,,\r\n';
    expect(sanitizeExportCsv(original)).toBe(original);
  });
  it("adds the safety prefix inside quoted cells without changing their CSV encoding", () => {
    const original =
      '\uFEFF이름,메모\r\n"=HYPERLINK(""https://formula.invalid"")","첫 줄\r\n둘째 줄, ""인용"""\r\n';
    const expected =
      '\uFEFF이름,메모\r\n"\'=HYPERLINK(""https://formula.invalid"")","첫 줄\r\n둘째 줄, ""인용"""\r\n';
    expect(sanitizeExportCsv(original)).toBe(expected);
    expect(sanitizeExportCsv(expected)).toBe(expected);
  });
  it.each([
    ["=1+1,+1+1,-1+1,@SUM(1)", "'=1+1,'+1+1,'-1+1,'@SUM(1)"],
    ['"\n=1+1","\r+1+1","\ttext"', '"\'\n=1+1","\'\r+1+1","\'\ttext"'],
    ["header,\u0000 \t=1+1", "header,'\u0000 \t=1+1"],
    ["'already safe,normal", "'already safe,normal"],
    ["", ""],
    ["\uFEFF", "\uFEFF"],
  ])("neutralizes only interpreted cell prefixes in %s", (original, expected) => {
    expect(sanitizeExportCsv(original)).toBe(expected);
  });
  it.each(['"unclosed', 'unquoted"quote', '"closed"unexpected,next', "sep=;\r\ntext;=1+1"])(
    "rejects ambiguous CSV instead of downloading raw input: %s",
    (original) => expect(() => sanitizeExportCsv(original)).toThrow(),
  );
});
