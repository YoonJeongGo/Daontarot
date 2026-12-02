import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CounselorChatTrialOffer } from "./counselor-chat-trial-offer";
import { CHAT_TRIAL_MAX_UNIT_PRICE } from "@/lib/manage-chat-trial-offer";

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc } }));
const empty = { price: null, published: false, revision: 0 };
const saved = (data: unknown) => ({ data, error: null });
const open = () =>
  fireEvent.click(screen.getByRole("button", { name: "15분 채팅 시험 예약 설정" }));
const submit = () => screen.getByRole("button", { name: "시험 예약 설정 저장" });
beforeEach(() => rpc.mockReset());

describe("counselor 15-minute trial offer", () => {
  it("requires an explicit per-person price and publishes only on a confirmed save", async () => {
    rpc
      .mockResolvedValueOnce(saved(empty))
      .mockResolvedValueOnce(saved({ price: 1300, published: true, revision: 1 }));
    render(<CounselorChatTrialOffer userId="owner-a" counselorId="profile-a" />);
    expect(rpc).not.toHaveBeenCalled();
    open();
    const price = await screen.findByRole("textbox", { name: "1인당 시험 금액 (원)" });
    expect(rpc).toHaveBeenCalledWith("manage_chat_trial_offer", {
      _actor: "owner-a",
      _counselor_id: "profile-a",
    });
    expect(price).toHaveValue("");
    expect(submit()).toBeDisabled();
    fireEvent.change(price, { target: { value: "1300" } });
    expect(submit()).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox"));
    for (const value of ["0", "-4", "2.5", String(CHAT_TRIAL_MAX_UNIT_PRICE + 1)]) {
      fireEvent.change(price, { target: { value } });
      expect(submit()).toBeDisabled();
    }
    fireEvent.change(price, { target: { value: "1300" } });
    fireEvent.click(submit());
    expect(await screen.findByText("시험 예약 접수를 열었습니다.")).toBeVisible();
    expect(rpc).toHaveBeenLastCalledWith("manage_chat_trial_offer", {
      _actor: "owner-a",
      _counselor_id: "profile-a",
      _price: 1300,
      _published: true,
      _revision: 0,
    });
    expect(submit()).toBeDisabled();
  });
  it("refetches the saved revision after a failed update and then allows closing the offer", async () => {
    rpc
      .mockResolvedValueOnce(saved({ price: 700, published: true, revision: 3 }))
      .mockResolvedValueOnce({ data: null, error: { message: "stale revision" } })
      .mockResolvedValueOnce(saved({ price: 800, published: true, revision: 4 }))
      .mockResolvedValueOnce(saved({ price: 800, published: false, revision: 5 }));
    render(<CounselorChatTrialOffer userId="owner-a" counselorId="profile-a" />);
    open();
    fireEvent.click(await screen.findByRole("checkbox"));
    fireEvent.click(submit());
    expect(await screen.findByRole("alert")).toHaveTextContent("저장 결과");
    expect(screen.queryByText("시험 예약 접수를 닫은 상태로 저장했습니다.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "최신 설정 다시 불러오기" }));
    await waitFor(() => expect(screen.getByRole("textbox")).toHaveValue("800"));
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(submit());
    expect(await screen.findByText("시험 예약 접수를 닫은 상태로 저장했습니다.")).toBeVisible();
    expect(rpc).toHaveBeenLastCalledWith("manage_chat_trial_offer", {
      _actor: "owner-a",
      _counselor_id: "profile-a",
      _price: 800,
      _published: false,
      _revision: 4,
    });
  });
  it("does not offer editing after an unreadable or malformed configuration", async () => {
    rpc
      .mockResolvedValueOnce(saved({ price: null, published: true, revision: 2 }))
      .mockResolvedValueOnce(saved(empty));
    render(<CounselorChatTrialOffer userId="owner-b" counselorId="profile-b" />);
    open();
    expect(await screen.findByRole("alert")).toBeVisible();
    expect(screen.queryByRole("textbox")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "다시 불러오기" }));
    expect(await screen.findByRole("textbox")).toHaveValue("");
  });
});
