import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createAppQueryClient } from "@/lib/query-client";

const state = vi.hoisted(() => ({
  user: { id: "customer-a" } as { id: string } | null,
  load: vi.fn(),
  save: vi.fn(),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/lib/consultation.functions", () => ({
  loadConsultationFn: state.load,
  saveConsultationNoteFn: state.save,
}));
vi.mock("@/lib/auth", () => ({ useAuth: () => ({ user: state.user, loading: false }) }));
vi.mock("@/components/site-header", () => ({ SiteHeader: () => null }));
vi.mock("@/components/site-footer", () => ({ SiteFooter: () => null }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => ({
    options,
    useParams: () => ({ bookingId: "booking" }),
  }),
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
  useNavigate: () => vi.fn(),
  useBlocker: () => undefined,
}));
import { Route } from "./consultation.$bookingId";

function result(canEdit = true) {
  return {
    viewerRole: "customer",
    canEdit,
    booking: {
      id: "booking",
      status: canEdit ? "confirmed" : "completed",
      bookingDate: "2026-11-01",
      bookingTime: "10:00",
      durationMin: 30,
      tarotist: null,
    },
    customerNote: {
      id: "note",
      updatedAt: "2026-10-25T12:00:00Z",
      question: "기존 질문",
      cards: [],
      resultSummary: "기존 기록",
    },
    tarotistNote: null,
  };
}
function mount() {
  const Component = Route.options.component!;
  const client = createAppQueryClient();
  const view = render(
    <QueryClientProvider client={client}>
      <Component />
    </QueryClientProvider>,
  );
  return { client, ...view };
}
beforeEach(() => {
  state.user = { id: "customer-a" };
  state.load.mockReset();
  state.save.mockReset();
});
describe("consultation screen lifecycle (mock server)", () => {
  it("preserves unsaved text on background refresh and labels each card input", async () => {
    state.load.mockResolvedValue(result());
    const { client } = mount();
    const input = await screen.findByLabelText("질문 / 고민");
    fireEvent.change(input, { target: { value: "아직 저장하지 않은 내용" } });
    const refreshed = result();
    refreshed.customerNote.updatedAt = "2026-10-25T12:05:00Z";
    refreshed.customerNote.question = "다른 탭에서 저장한 질문";
    state.load.mockResolvedValue(refreshed);
    await client.invalidateQueries({ queryKey: ["consultation"] });
    await waitFor(() => expect(state.load).toHaveBeenCalledTimes(2));
    expect(input).toHaveValue("아직 저장하지 않은 내용");
    fireEvent.click(screen.getByRole("button", { name: "카드 추가" }));
    expect(screen.getByRole("textbox", { name: "1번째 카드 이름" })).toBeVisible();
    expect(state.save).not.toHaveBeenCalled();
  });
  it("opens confirmed notes, saves changes, and reloads saved data", async () => {
    let data = result();
    state.load.mockImplementation(async () => data);
    state.save.mockImplementation(async ({ data: saved }) => {
      data = {
        ...data,
        customerNote: {
          ...data.customerNote,
          question: saved.question,
          updatedAt: "2026-10-25T12:01:00Z",
        },
      };
      return { ok: true };
    });
    mount();
    fireEvent.change(await screen.findByLabelText("질문 / 고민"), {
      target: { value: "저장할 합성 질문" },
    });
    fireEvent.click(screen.getByRole("button", { name: "저장" }));
    await waitFor(() => expect(state.load).toHaveBeenCalledTimes(2));
    expect(state.save).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ authorRole: "customer", question: "저장할 합성 질문" }),
      }),
    );
    await waitFor(() => expect(screen.getByRole("button", { name: "저장" })).toBeDisabled());
  });
  it("renders completed notes without editable inputs or save actions", async () => {
    state.load.mockResolvedValue(result(false));
    mount();
    expect(await screen.findByText("상담 완료 · 읽기 전용")).toBeInTheDocument();
    expect(screen.getByText("기존 기록")).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "저장" })).not.toBeInTheDocument();
    expect(state.save).not.toHaveBeenCalled();
  });
  it("does not request protected notes without an authenticated user", async () => {
    state.user = null;
    mount();
    expect(await screen.findByText("로그인 후 상담 기록을 확인해주세요.")).toBeInTheDocument();
    expect(state.load).not.toHaveBeenCalled();
  });
});
