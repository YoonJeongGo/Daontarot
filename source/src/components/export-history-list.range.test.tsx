import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseClient } from "@/test/route-harness";

vi.mock("@/lib/toast-dedupe", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
type Result = { data: unknown[]; error: null };
function deferred() {
  let resolve!: (value: Result) => void;
  const promise = new Promise<Result>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const row = (title: string) => ({
  id: title,
  title,
  filename: `${title}.csv`,
  content: "",
  row_count: 1,
  format: "csv",
  kind: "selected",
  created_at: "2026-10-26T01:00:00Z",
  filters: null,
});
beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(new Date("2026-10-26T15:01:00Z"));
});
afterEach(() => vi.useRealTimers());

describe("export history query and account isolation", () => {
  it("defaults to past seven Korean calendar days, and applies 14/30 day presets", async () => {
    const calls: Array<[string, unknown]> = [];
    const base = makeSupabaseClient();
    vi.doMock("@/integrations/supabase/client", () => ({
      supabase: {
        ...base,
        from: (table: string) => {
          const query = base.from(table);
          query.gte = (_column: string, value: string) => {
            calls.push(["from", value]);
            return query;
          };
          query.lte = (_column: string, value: string) => {
            calls.push(["to", value]);
            return query;
          };
          return query;
        },
      },
    }));
    const { ExportHistoryList } = await import("./export-history-list");
    render(<ExportHistoryList userId="synthetic-customer" />);
    await waitFor(() => expect(calls).toContainEqual(["from", "2026-10-20T15:00:00.000Z"]));
    expect(calls).toContainEqual(["to", "2026-10-27T14:59:59.999Z"]);
    fireEvent.click(screen.getByRole("button", { name: "최근 14일" }));
    await waitFor(() => expect(calls).toContainEqual(["from", "2026-10-13T15:00:00.000Z"]));
    fireEvent.click(screen.getByRole("button", { name: "최근 30일" }));
    await waitFor(() => expect(calls).toContainEqual(["from", "2026-09-27T15:00:00.000Z"]));
    expect(screen.getByLabelText("내보내기 이력 종료일")).toHaveValue("2026-10-27");
  });
  it("never renders an old account's delayed history after an account change", async () => {
    const a = deferred(),
      b = deferred();
    const base = makeSupabaseClient();
    vi.doMock("@/integrations/supabase/client", () => ({
      supabase: {
        ...base,
        from: (table: string) => {
          const query = base.from(table);
          let owner = "";
          query.eq = (_column: string, value: string) => {
            owner = value;
            return query;
          };
          query.then = (resolve: (value: Result) => unknown) =>
            (owner === "a" ? a.promise : b.promise).then(resolve);
          return query;
        },
      },
    }));
    const { ExportHistoryList } = await import("./export-history-list");
    const view = render(<ExportHistoryList userId="a" />);
    view.rerender(<ExportHistoryList userId="b" />);
    await act(async () => {
      b.resolve({ data: [row("B내보내기")], error: null });
    });
    expect(await screen.findByText("B내보내기")).toBeInTheDocument();
    await act(async () => {
      a.resolve({ data: [row("A비공개이력")], error: null });
    });
    expect(screen.queryByText("A비공개이력")).not.toBeInTheDocument();
    expect(screen.getByText("B내보내기")).toBeInTheDocument();
  });
});
