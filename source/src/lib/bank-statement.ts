// A deliberately narrow interchange format. No network call, browser storage or
// raw statement logging. Never guess which column is the credit side.
export const transferReference = /^[A-Z0-9][A-Z0-9_-]{5,63}$/;
export type Credit = { reference: string; name: string; amount: number };
export function readCredits(text: string): Credit[] {
  const [header, ...rows] = text.trim().split(/\r?\n/);
  const sep = header.includes("\t") ? "\t" : ",";
  const unquote = (field: string) =>
    field
      .trim()
      .replace(/^"([^"]*)"$/, "$1")
      .trim();
  const columns = header.split(sep).map(unquote);
  if (
    columns.length !== 3 ||
    !["거래번호", "입금자명", "입금액"].every((name) => columns.includes(name)) ||
    !rows.length ||
    rows.length > 3000
  )
    throw new Error(
      "거래번호, 입금자명, 입금액 세 열만 포함한 UTF-8 파일을 사용해 주세요. 최대 3,000행까지 가능합니다.",
    );
  const seen = new Set<string>();
  return rows.map((row, i) => {
    const cells = row.split(sep).map(unquote);
    const cell = (name: string) => cells[columns.indexOf(name)] || "";
    const reference = cell("거래번호").toUpperCase(),
      name = cell("입금자명"),
      value = cell("입금액");
    if (
      cells.length !== 3 ||
      !transferReference.test(reference) ||
      seen.has(reference) ||
      !name ||
      name.length > 30 ||
      !/^\d{1,10}$/.test(value) ||
      Number(value) <= 0
    )
      throw new Error(
        i +
          2 +
          "행의 거래번호 중복, 입금자명과 입금액을 확인해 주세요. 금액은 쉼표 없이 숫자만 써 주세요.",
      );
    seen.add(reference);
    return { reference, name, amount: Number(value) };
  });
}
export function matchReceipt(
  rows: Credit[],
  bookings: { depositor: string | null; price: number }[],
  b: { depositor: string | null; price: number },
) {
  if (!b.depositor) return null;
  const matches = rows.filter((r) => r.name === b.depositor && r.amount === b.price);
  if (!matches.length) return null;
  if (
    matches.length !== 1 ||
    bookings.filter((x) => x.depositor === b.depositor && x.price === b.price).length !== 1
  )
    return "ambiguous";
  return matches[0];
}
