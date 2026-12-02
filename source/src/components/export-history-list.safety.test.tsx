import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { makeSupabaseClient } from "@/test/route-harness";

const { toastError } = vi.hoisted(() => ({ toastError: vi.fn() }));
vi.mock("@/lib/toast-dedupe", () => ({ toast: { error: toastError, success: vi.fn() } }));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
  toastError.mockReset();
});

async function renderHistory(content: string) {
  const fixture = {
    id: "synthetic-export",
    kind: "selected",
    format: "csv",
    title: "과거 합성 내보내기",
    filename: "synthetic-history.csv",
    content,
    row_count: 1,
    filters: null,
    created_at: "2026-10-25T00:00:00Z",
  };
  const supabase = makeSupabaseClient({ export_history: { list: [fixture] } });
  vi.doMock("@/integrations/supabase/client", () => ({ supabase }));
  const createObjectURL = vi.fn().mockReturnValue("blob:synthetic-export");
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL = createObjectURL;
      static revokeObjectURL = vi.fn();
    },
  );
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  const { ExportHistoryList } = await import("./export-history-list");
  render(<ExportHistoryList userId="synthetic-user" />);
  fireEvent.click(await screen.findByRole("button", { name: "다운로드" }));
  return createObjectURL;
}

it("neutralizes formula cells when downloading a legacy CSV record", async () => {
  const createObjectURL = await renderHistory(
    '\uFEFF예약자,메모\r\n"=HYPERLINK(""https://formula.invalid"")","첫 줄\r\n둘째 줄, ""인용"""\r\n',
  );
  expect(createObjectURL).toHaveBeenCalledOnce();
  const blob = createObjectURL.mock.calls[0]![0] as Blob;
  const content = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });
  // FileReader decodes and removes the UTF-8 BOM; all CSV delimiters and quoted
  // customer content must otherwise stay unchanged except the safety prefix.
  expect(content).toBe(
    '예약자,메모\r\n"\'=HYPERLINK(""https://formula.invalid"")","첫 줄\r\n둘째 줄, ""인용"""\r\n',
  );
});

it("does not download an ambiguous malformed legacy CSV", async () => {
  const createObjectURL = await renderHistory('예약자,메모\n"닫히지 않은 값,=1+1');
  expect(createObjectURL).not.toHaveBeenCalled();
  expect(toastError).toHaveBeenCalledWith(
    "저장된 CSV 형식을 확인할 수 없어 다운로드하지 못했습니다",
  );
});
