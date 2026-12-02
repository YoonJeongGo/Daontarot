/** Encode customer-entered text before interpolation into a print document. */
export function escapeExportHtml(value: unknown): string {
  return String(value ?? "").replace(
    /[&<>"']/g,
    (char) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[char]!,
  );
}

function needsCsvSafetyPrefix(text: string): boolean {
  if (["\t", "\r", "\n"].includes(text[0])) return true;
  for (const char of text) {
    if (char.charCodeAt(0) <= 31 || /\s/.test(char)) continue;
    return "=+-@".includes(char);
  }
  return false;
}

/** Preserve numeric data while preventing spreadsheet formula execution in text. */
export function escapeCsvCell(value: string | number): string {
  let text = String(value ?? "");
  if (typeof value === "string" && needsCsvSafetyPrefix(text)) text = "'" + text;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Legacy rows have no cell types. Parse comma-separated CSV, then add only a
 * safety prefix inside the original cell representation. Keep BOM, line endings,
 * quoted newlines, doubled quotes and empty cells byte-for-byte otherwise. */
export function sanitizeExportCsv(content: string): string {
  const bom = content.startsWith("\uFEFF") ? "\uFEFF" : "";
  const csv = content.slice(bom.length);
  // Excel's separator directive changes how subsequent cells are interpreted.
  // This app exports comma-separated CSV and must not guess another dialect.
  if (/^sep=/i.test(csv)) throw new Error("Unsupported CSV separator directive");
  const output: string[] = [bom];
  let cursor = 0;
  const isDelimiter = (char: string) => char === "," || char === "\r" || char === "\n";
  while (cursor <= csv.length) {
    const start = cursor;
    const quoted = csv[cursor] === '"';
    let cell = "";
    if (quoted) {
      cursor++;
      let closed = false;
      while (cursor < csv.length) {
        const char = csv[cursor++];
        if (char !== '"') {
          cell += char;
        } else if (csv[cursor] === '"') {
          cell += '"';
          cursor++;
        } else {
          closed = true;
          break;
        }
      }
      if (!closed || (cursor < csv.length && !isDelimiter(csv[cursor]))) {
        throw new Error("Malformed quoted CSV cell");
      }
    } else {
      while (cursor < csv.length && !isDelimiter(csv[cursor])) {
        if (csv[cursor] === '"') throw new Error("Unexpected CSV quote");
        cell += csv[cursor++];
      }
    }
    const original = csv.slice(start, cursor);
    output.push(
      needsCsvSafetyPrefix(cell) ? (quoted ? `"'${original.slice(1)}` : "'" + original) : original,
    );
    if (cursor === csv.length) break;
    const delimiter = csv[cursor++];
    output.push(delimiter);
    if (delimiter === "\r" && csv[cursor] === "\n") output.push(csv[cursor++]);
  }
  return output.join("");
}

const PRINT_TAGS = new Set([
  "HTML",
  "HEAD",
  "BODY",
  "TITLE",
  "STYLE",
  "DIV",
  "SPAN",
  "P",
  "BR",
  "HR",
  "H1",
  "H2",
  "H3",
  "TABLE",
  "THEAD",
  "TBODY",
  "TFOOT",
  "TR",
  "TH",
  "TD",
  "COLGROUP",
  "COL",
  "B",
  "STRONG",
  "I",
  "EM",
  "SMALL",
  "UL",
  "OL",
  "LI",
]);
const PRINT_ATTRIBUTES = new Set(["class", "style", "colspan", "rowspan", "scope", "lang"]);
const PRINT_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-src 'none'; object-src 'none'";

/**
 * Old export_history rows can contain arbitrary HTML. Keep only inert print
 * markup, then apply CSP before any stored content. No scripts, event handlers,
 * forms, navigation, remote resources or named DOM properties survive.
 */
export function sanitizeExportHtml(html: string): string {
  // Template contents remain inert while parsing: images, frames, scripts and
  // styles cannot start resource requests before we remove unsafe elements.
  // Never attach this fragment to the active document or use DOMParser here.
  const template = document.createElement("template");
  template.innerHTML = html;
  for (const element of Array.from(template.content.querySelectorAll("*"))) {
    if (!PRINT_TAGS.has(element.tagName)) {
      element.remove();
      continue;
    }
    for (const attribute of Array.from(element.attributes)) {
      if (!PRINT_ATTRIBUTES.has(attribute.name)) element.removeAttribute(attribute.name);
    }
  }
  const headNodes = Array.from(template.content.children).filter((element) =>
    ["TITLE", "STYLE"].includes(element.tagName),
  );
  const head = headNodes.map((element) => element.outerHTML).join("");
  for (const element of headNodes) element.remove();
  return (
    '<!doctype html><html lang="ko"><head><meta charset="utf-8">' +
    `<meta http-equiv="Content-Security-Policy" content="${escapeExportHtml(PRINT_CSP)}">` +
    head +
    "</head><body>" +
    template.innerHTML +
    "</body></html>"
  );
}

export function openSafePrintPreview(html: string, popup: Window): void {
  popup.opener = null;
  popup.document.open();
  popup.document.write(sanitizeExportHtml(html));
  popup.document.close();
  const print = popup.document.createElement("button");
  print.type = "button";
  print.className = "no-print";
  print.textContent = "인쇄 / PDF 저장";
  print.addEventListener("click", () => popup.print());
  popup.document.body.append(print);
}
