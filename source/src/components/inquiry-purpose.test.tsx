import { useState, type ReactNode } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { InquiryRoom } from "@/lib/inquiry-chat";
import type { InquiryPurpose } from "@/lib/inquiry-purpose";
import { inquiryInboxHref, readInquiryInboxSearch } from "@/lib/inquiry-inbox-state";
const mocks = vi.hoisted(() => ({
  open: vi.fn(),
  update: vi.fn(),
  get: vi.fn(),
  navigate: vi.fn(),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => mocks.navigate,
  Link: ({
    to,
    search,
    children,
  }: {
    to: string;
    search?: Record<string, string>;
    children: ReactNode;
  }) => <a href={to + (search ? "?" + new URLSearchParams(search) : "")}>{children}</a>,
}));
vi.mock("@/lib/inquiry-chat.functions", () => ({
  openInquiryRoomWithPurposeFn: mocks.open,
  updateInquiryPurposeFn: mocks.update,
}));
vi.mock("@/lib/catalog.functions", () => ({ getCounselorProfileFn: mocks.get }));
import { InquiryPurposeLauncher } from "./inquiry-purpose-choice";
import { InquiryPurposePanel, InquiryPurposeStart } from "./inquiry-purpose";
const actor = "10000000-0000-4000-8000-000000000001",
  counselor = "20000000-0000-4000-8000-000000000001",
  id = "30000000-0000-4000-8000-000000000001";
const purpose: InquiryPurpose = {
  kind: "usage",
  bookingId: null,
  revision: 7,
  updatedAt: "2026-10-29T00:00:00Z",
};
const room: InquiryRoom = {
  id,
  counselorId: counselor,
  peerLabel: "합성 상담사",
  amCustomer: true,
  lastSeq: 0,
  updatedAt: "2026-10-29T00:00:00Z",
  lastMessagePreview: null,
  readSeq: 0,
  peerReadSeq: 0,
  unreadCount: 0,
  canSend: true,
  peerRestrictedByMe: false,
  bookingIds: [],
  purpose,
};
function Start({ initial = "phone_availability" }: { initial?: string }) {
  const [state, setState] = useState(
    readInquiryInboxSearch({ counselorId: counselor, purpose: initial }),
  );
  return (
    <InquiryPurposeStart
      actorId={actor}
      counselorId={counselor}
      inboxSearch={state}
      onPurposeChange={(next) => setState({ ...state, purpose: next })}
    />
  );
}
beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  mocks.get.mockResolvedValue({ name: "합성 상담사" });
  mocks.open.mockResolvedValue({ actorId: actor, room, purpose, created: false });
  mocks.update.mockImplementation(({ data }) =>
    Promise.resolve({
      actorId: actor,
      room: { ...room, purpose: { ...purpose, kind: data.purpose, revision: 8 } },
      purpose: { ...purpose, kind: data.purpose, revision: 8 },
    }),
  );
});
describe("inquiry purpose UI", () => {
  it("carries the guest's 15-minute chat preference through the inquiry login return", () => {
    render(<InquiryPurposeLauncher counselorId={counselor} />);
    fireEvent.change(screen.getByRole("combobox", { name: "문의 목적" }), {
      target: { value: "booking_availability" },
    });
    fireEvent.click(screen.getByRole("checkbox", { name: /채팅 상담 15분/ }));
    fireEvent.change(screen.getByRole("combobox", { name: "희망 인원" }), {
      target: { value: "2" },
    });
    const url = new URL(
      screen.getByRole("link", { name: "문의하기" }).getAttribute("href")!,
      "http://localhost",
    );
    const query = Object.fromEntries(url.searchParams);
    expect(inquiryInboxHref(readInquiryInboxSearch(query))).toBe(url.pathname + url.search);
    expect(readInquiryInboxSearch(query).chat15Party).toBe(2);
    expect(readInquiryInboxSearch({ ...query, purpose: "usage" }).chat15Party).toBeUndefined();
    expect(readInquiryInboxSearch({ ...query, chat15Party: "9" }).chat15Party).toBeUndefined();
    expect(mocks.open).not.toHaveBeenCalled();
  });
  it.each(["phone_availability", "visit_availability"])(
    "offers %s as an inquiry purpose and keeps unsupported service honest before login",
    (kind) => {
      render(<InquiryPurposeLauncher counselorId={counselor} />);
      expect(screen.getByRole("combobox", { name: "문의 목적" })).toHaveValue("");
      fireEvent.change(screen.getByRole("combobox", { name: "문의 목적" }), {
        target: { value: kind },
      });
      const url = new URL(
        screen.getByRole("link", { name: "문의하기" }).getAttribute("href")!,
        "https://local.invalid",
      );
      expect(url.searchParams.get("purpose")).toBe(kind);
      expect(url.searchParams.get("counselorId")).toBe(counselor);
      expect(screen.getByTestId("inquiry-purpose-support")).toHaveTextContent("제공하지 않아요");
    },
  );
  it("does not default a user's missing purpose or open a room without explicit selection", async () => {
    render(<Start initial="" />);
    expect(await screen.findByTestId("inquiry-open")).toBeDisabled();
    expect(mocks.open).not.toHaveBeenCalled();
  });
  it("never overwrites an existing purpose until the customer explicitly confirms the selected change", async () => {
    render(<Start />);
    fireEvent.click(await screen.findByTestId("inquiry-open"));
    await screen.findByTestId("inquiry-purpose-existing");
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(screen.getByText("현재 문의 목적: 이용 방법 문의")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "변경하고 대화 열기" }));
    await waitFor(() =>
      expect(mocks.update).toHaveBeenCalledWith({
        data: expect.objectContaining({
          roomId: id,
          purpose: "phone_availability",
          expectedRevision: 7,
          bookingId: null,
        }),
      }),
    );
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledTimes(1));
  });
  it("uses a replay's current purpose even when created was true", async () => {
    mocks.open.mockResolvedValue({ actorId: actor, room, purpose, created: true, replayed: true });
    render(<Start />);
    fireEvent.click(await screen.findByTestId("inquiry-open"));
    await screen.findByTestId("inquiry-purpose-existing");
    expect(mocks.navigate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "기존 대화 열기" }));
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.navigate).toHaveBeenCalledTimes(1);
  });
  it("keeps the linked booking when a customer confirms an add-on question from the profile", async () => {
    const linked = { ...purpose, bookingId: id };
    mocks.open.mockResolvedValue({ actorId: actor, room, purpose: linked, created: false });
    render(<Start initial="addon_service" />);
    fireEvent.click(await screen.findByTestId("inquiry-open"));
    await screen.findByTestId("inquiry-purpose-existing");
    expect(mocks.update).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "변경하고 대화 열기" }));
    await waitFor(() =>
      expect(mocks.update).toHaveBeenCalledWith({
        data: expect.objectContaining({
          expectedActorId: actor,
          purpose: "addon_service",
          bookingId: id,
          expectedRevision: 7,
        }),
      }),
    );
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledTimes(1));
  });
  it("retains a failed selected purpose and reuses its request while blocking duplicate submits", async () => {
    let fail!: (error: Error) => void;
    mocks.open.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          fail = reject;
        }),
    );
    render(<Start />);
    const button = await screen.findByTestId("inquiry-open");
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(mocks.open).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("combobox", { name: "문의 목적" })).toBeDisabled();
    await act(async () => fail(new Error("연결이 끊겼어요.")));
    expect(screen.getByRole("combobox", { name: "문의 목적" })).toHaveValue("phone_availability");
    fireEvent.click(button);
    await screen.findByTestId("inquiry-purpose-existing");
    expect(mocks.open.mock.calls[1][0].data.requestId).toBe(
      mocks.open.mock.calls[0][0].data.requestId,
    );
  });
  it("shows the stored purpose to the counselor without exposing a customer edit control or an unauthorized booking", () => {
    render(
      <InquiryPurposePanel
        actorId="counselor"
        room={{ ...room, amCustomer: false, purpose: { ...purpose, bookingId: "hidden" } }}
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByTestId("inquiry-purpose-current")).toHaveTextContent("이용 방법 문의");
    expect(screen.queryByRole("button", { name: "문의 목적 변경" })).toBeNull();
    expect(screen.queryByRole("link", { name: "관련 예약 보기" })).toBeNull();
  });
  it("keeps the edit's original revision during a concurrent update and preserves rejected input", async () => {
    mocks.update.mockRejectedValue(new Error("다른 변경이 먼저 저장되었습니다."));
    const view = render(<InquiryPurposePanel actorId={actor} room={room} onChange={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "문의 목적 변경" }));
    fireEvent.change(screen.getByRole("combobox", { name: "문의 목적" }), {
      target: { value: "visit_availability" },
    });
    view.rerender(
      <InquiryPurposePanel
        actorId={actor}
        room={{ ...room, purpose: { ...purpose, revision: 8 } }}
        onChange={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "문의 목적 저장" }));
    await screen.findByRole("alert");
    expect(mocks.update.mock.calls[0][0].data.expectedRevision).toBe(7);
    expect(screen.getByRole("combobox", { name: "문의 목적" })).toHaveValue("visit_availability");
  });
  it("ignores an old account's delayed purpose save after its session is unmounted", async () => {
    let finish!: (value: unknown) => void;
    mocks.update.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const changed = vi.fn();
    const view = render(
      <InquiryPurposePanel key={actor} actorId={actor} room={room} onChange={changed} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "문의 목적 변경" }));
    fireEvent.click(screen.getByRole("button", { name: "문의 목적 저장" }));
    await waitFor(() => expect(mocks.update).toHaveBeenCalledTimes(1));
    view.rerender(
      <InquiryPurposePanel
        key="other"
        actorId="other"
        room={{ ...room, amCustomer: false, purpose: null }}
        onChange={changed}
      />,
    );
    await act(async () => finish({ actorId: actor, room, purpose }));
    expect(changed).not.toHaveBeenCalled();
    expect(screen.getByTestId("inquiry-purpose-current")).toHaveTextContent("미선택");
  });
});
