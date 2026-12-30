import { fireEvent, render, screen, within, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { VoiceEditor } from "./voice-editor";
import { SampleReplies, InstantReplies, VoiceMatch } from "./voice-samples";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc } }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({
    to,
    params,
    search,
    children,
    ...props
  }: {
    to: string;
    params?: { tarotistId: string };
    search?: { counselorId?: string };
    children: ReactNode;
  }) => (
    <a
      {...props}
      href={
        to.replace("$tarotistId", params?.tarotistId ?? "") +
        (search?.counselorId ? "?counselorId=" + search.counselorId : "")
      }
    >
      {children}
    </a>
  ),
}));
const idA = "20000000-0000-4000-8000-000000000001";
const idB = "20000000-0000-4000-8000-000000000002";
const idC = "20000000-0000-4000-8000-000000000003";
const actorId = "10000000-0000-4000-8000-000000000001";
const bookingId = "30000000-0000-4000-8000-000000000001";
const love = "한 달간 힘드셨겠어요. 먼저 마음을 살펴볼까요?";
const second = "다시 만나고 싶은 이유를 함께 찾아볼게요.";
const career = "지금 직장에서 가장 아쉬운 점은 무엇인가요?";
const cards = [idA, idB, idC].map((id, i) => ({
  id,
  name: ["가람", "나래", "다온"][i],
  price30min: 30000,
  todayAvailable: i === 1,
}));
const samples = [
  { counselorId: idA, answers: { love, career }, summary: null },
  { counselorId: idB, answers: { love: second }, summary: { matched: 4, total: 5 } },
];
const ok = (data: unknown) => ({ data, error: null });
const snapshot = { actorId, counselorId: idA, canWrite: true, revision: 1, answers: { love } };

beforeEach(() => {
  rpc.mockReset();
});
describe("first replies", () => {
  it("compares one prompt, conceals identities, and reveals the selected teacher without ordering", async () => {
    rpc.mockResolvedValue(ok(samples));
    render(<SampleReplies selected={cards} />);
    expect(await screen.findByText(love)).toBeVisible();
    expect(screen.getByText(second)).toBeVisible();
    expect(screen.getByText(/응답 5명 중 4명/)).toBeVisible();
    expect(screen.getByText(/이 주제의 답변은 아직/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "이름 가리고 읽기" }));
    expect(screen.queryByText("나래")).toBeNull();
    expect(screen.queryAllByRole("link")).toHaveLength(0);
    const option = screen.getByText(second).parentElement!;
    fireEvent.click(within(option).getByRole("button", { name: "이 답변 선택" }));
    expect(screen.getByRole("status")).toHaveTextContent("나래 선생님의 답변");
    expect(screen.getByRole("link", { name: "나래 상담 시간 확인" })).toHaveAttribute(
      "href",
      "/counselors/" + idB,
    );
    fireEvent.click(screen.getByRole("button", { name: /진로/ }));
    expect(screen.getByText(career)).toBeVisible();
    expect(screen.queryByText(love)).toBeNull();
    expect(rpc).toHaveBeenCalledExactlyOnceWith("list_voice_samples", {
      _counselors: [idA, idB, idC],
    });
  });
  it("only opens comparison when at least two desks are eligible and reads after expansion", async () => {
    rpc.mockResolvedValue(ok(samples));
    const offers = cards.map((item, i) => ({
      ...item,
      price: item.price30min,
      free: true,
      mine: false,
      online: true,
      waiting: [1, 0, 20][i],
    }));
    const view = render(<InstantReplies offers={offers.slice(1)} />);
    expect(screen.queryByText(/첫 답변 비교/)).toBeNull();
    view.rerender(<InstantReplies offers={offers} />);
    expect(rpc).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText(/첫 답변 비교/));
    expect(await screen.findByText(second)).toBeVisible();
    expect(screen.getByRole("link", { name: "가람 대기 확인" })).toHaveAttribute(
      "href",
      "/instant?counselorId=" + idA,
    );
    expect(rpc).toHaveBeenCalledExactlyOnceWith("list_voice_samples", { _counselors: [idB, idA] });
  });
  it("does not display foreign data, and offers retry for comparison", async () => {
    rpc.mockResolvedValueOnce(ok([samples[0]])).mockResolvedValueOnce(ok([]));
    render(<SampleReplies selected={cards.slice(1)} />);
    fireEvent.click(await screen.findByRole("button", { name: "다시 불러오기" }));
    expect(await screen.findByText(/아직 공개된/)).toBeVisible();
    expect(screen.queryByText(love)).toBeNull();
  });
  it("uses only teacher-entered replies, validates before save, and permits explicit withdrawal", async () => {
    rpc
      .mockResolvedValueOnce(ok({ ...snapshot, answers: {}, revision: 0 }))
      .mockResolvedValueOnce(ok(snapshot))
      .mockResolvedValueOnce(ok({ ...snapshot, answers: {}, revision: 2 }));
    const onState = vi.fn();
    render(<VoiceEditor actorId={actorId} counselorId={idA} onState={onState} suspended={false} />);
    fireEvent.click(screen.getByRole("button", { name: "첫 답변 관리" }));
    const edit = await screen.findByRole("textbox", { name: /연애/ });
    fireEvent.change(edit, { target: { value: "010-0000-0000으로 연락 주세요" } });
    fireEvent.click(screen.getByRole("checkbox"));
    expect(screen.getByRole("button", { name: "첫 답변 공개 저장" })).toBeDisabled();
    fireEvent.change(edit, { target: { value: love } });
    expect(screen.getByRole("checkbox")).not.toBeChecked();
    expect(onState).toHaveBeenLastCalledWith({ dirty: true, pending: false });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "첫 답변 공개 저장" }));
    await screen.findByText(/공개용 첫 답변을 저장/);
    expect(rpc).toHaveBeenLastCalledWith("manage_voice_samples", {
      _actor: actorId,
      _counselor: idA,
      _revision: 0,
      _answers: { love },
    });
    fireEvent.change(edit, { target: { value: "" } });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "첫 답변 모두 내리기" }));
    await screen.findByText(/첫 답변을 모두 내렸어요/);
    expect(rpc).toHaveBeenLastCalledWith("manage_voice_samples", {
      _actor: actorId,
      _counselor: idA,
      _revision: 1,
      _answers: {},
    });
  });
  it("keeps a local edit through a conflicting revision", async () => {
    rpc
      .mockResolvedValueOnce(ok(snapshot))
      .mockResolvedValueOnce({ error: { message: "CHANGED" }, data: null })
      .mockResolvedValueOnce(ok({ ...snapshot, answers: { career }, revision: 2 }));
    render(<VoiceEditor actorId={actorId} counselorId={idA} onState={vi.fn()} suspended={false} />);
    fireEvent.click(screen.getByRole("button", { name: "첫 답변 관리" }));
    const edit = await screen.findByRole("textbox", { name: /연애/ });
    fireEvent.change(edit, { target: { value: second } });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "첫 답변 공개 저장" }));
    fireEvent.click(await screen.findByRole("button", { name: "최신 답변 확인" }));
    await screen.findByText(/작성 중인 내용/);
    expect(edit).toHaveValue(second);
    expect(screen.getByRole("checkbox")).not.toBeChecked();
    expect(screen.getByText(/진로 · 지금 직장/)).toBeInTheDocument();
  });
  it("only stores the voluntary choice for this booking and sample revision", async () => {
    const state = { actorId, bookingId, revision: 3 };
    rpc
      .mockResolvedValueOnce(ok({ ...state, state: "ready" }))
      .mockResolvedValueOnce(ok({ ...state, state: "done" }));
    render(<VoiceMatch actorId={actorId} bookingId={bookingId} />);
    fireEvent.click(await screen.findByText(/미리 본 첫 답변/));
    fireEvent.click(screen.getByRole("button", { name: "달랐어요" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("의견을 남겨"));
    expect(rpc).toHaveBeenLastCalledWith("voice_match", {
      _actor: actorId,
      _booking: bookingId,
      _revision: 3,
      _matches: false,
    });
  });
});
