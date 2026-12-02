import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { installRouteHarness, makeSupabaseClient } from "@/test/route-harness";
import { parseReserveSearch, reserveReturn } from "@/lib/consult-navigation";

vi.mock("@tanstack/react-start", async () => ({
  ...(await vi.importActual<typeof import("@tanstack/react-start")>("@tanstack/react-start")),
  useServerFn: (fn: unknown) => fn,
}));
vi.mock("@/components/site-header", () => ({ SiteHeader: () => null }));
vi.mock("@/components/site-footer", () => ({ SiteFooter: () => null }));
const actor = "10000000-0000-4000-8000-000000000001";
const counselor = "20000000-0000-4000-8000-000000000001";
const other = "20000000-0000-4000-8000-000000000002";
const date = "2099-01-05";
const courses = [
  { id: counselor, name: "합성 상담사", price_30min: 23000, chat_trial_price: 1370 },
  { id: other, name: "두 번째", price_30min: 26000 },
];
const openSlots = [
  { time: "11:00:00", available: true },
  { time: "11:15:00", available: false },
];
type Rpc = (
  name: string,
  args: Record<string, unknown>,
) => Promise<{ data: unknown; error: { message: string } | null }>;
async function mount(
  callback: Rpc,
  initial: {
    service?: "chat-trial";
    tarotistId?: string;
    partySize?: number | "invalid";
    time?: string;
  } = {},
  user: string | null = actor,
) {
  const client = makeSupabaseClient({ tarotists: { list: courses } });
  const base = client.rpc;
  const calls = vi.fn((name: string, args: Record<string, unknown>) =>
    ["get_available_booking_slots", "book_chat_trial"].includes(name)
      ? callback(name, args)
      : base(name, args),
  );
  Object.assign(client, { rpc: calls });
  installRouteHarness({
    reset: true,
    auth: { user: user ? { id: user } : null },
    supabase: client,
  });
  const { ReservePage } = await import("./reserve");
  render(<ReservePage selection={{ tarotistId: counselor, date, ...initial }} />);
  return calls;
}
it("selects a published trial through /reserve, totals the chosen party, retries with one id and reports its verified receipt", async () => {
  let attempts = 0;
  const calls = await mount(async (name, args) =>
    name === "get_available_booking_slots"
      ? { data: openSlots, error: null }
      : ++attempts === 1
        ? { data: null, error: { message: "접수 응답을 다시 확인해 주세요." } }
        : { data: args._id, error: null },
  );
  fireEvent.click(await screen.findByRole("button", { name: "15분 채팅 체험 예약" }));
  expect(screen.queryByRole("button", { name: "예약 접수하기" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "15분 체험 예약 접수" })).toBeDisabled();
  fireEvent.change(screen.getByLabelText("체험 예약일"), { target: { value: "2099-01-06" } });
  fireEvent.click(await screen.findByRole("button", { name: "11:00" }));
  expect(screen.queryByRole("button", { name: "11:15" })).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("체험 인원"), { target: { value: "3" } });
  expect(screen.getByText("4,110원")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "15분 체험 예약 접수" }));
  expect(await screen.findByText("접수 응답을 다시 확인해 주세요.")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "15분 체험 예약 접수" }));
  expect(await screen.findByText(/체험 예약을 접수했습니다/)).toBeVisible();
  const creates = calls.mock.calls.filter(([name]) => name === "book_chat_trial");
  expect(creates).toHaveLength(2);
  expect(creates[0][1]).toEqual(creates[1][1]);
  expect(creates[0][1]).toMatchObject({
    _actor: actor,
    _counselor_id: counselor,
    _date: "2099-01-06",
    _time: "11:00",
    _party: 3,
    _quote: 4110,
  });
  expect(calls).toHaveBeenCalledWith("get_available_booking_slots", {
    _tarotist_id: counselor,
    _booking_date: "2099-01-06",
    _duration_min: 15,
  });
});
it("revalidates login-return slots and preserves trial selections only for the intended counselor", async () => {
  const selection = {
    tarotistId: counselor,
    date,
    time: "11:15",
    partySize: 2,
    service: "chat-trial" as const,
  };
  const url = new URL(reserveReturn(selection), "http://localhost");
  expect(parseReserveSearch(Object.fromEntries(url.searchParams), url.search)).toEqual(selection);
  const calls = await mount(async () => ({ data: openSlots, error: null }), selection);
  expect(await screen.findByRole("button", { name: "11:00" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "15분 체험 예약 접수" })).toBeDisabled();
  expect(screen.getByText("2,740원")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /두 번째/ }));
  expect(screen.queryByRole("button", { name: "15분 채팅 체험 예약" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "예약 접수하기" })).toBeVisible();
  expect(await screen.findByText("이 날은 상담 가능한 시간이 없어요.")).toBeVisible();
  expect(calls.mock.calls.some(([name]) => name === "book_chat_trial")).toBe(false);
});
it("distinguishes a slot-read failure from an empty day and permits a retry before guest sign-in", async () => {
  let reads = 0;
  await mount(
    async () =>
      ++reads === 1 ? { data: null, error: { message: "offline" } } : { data: [], error: null },
    { service: "chat-trial" },
    null,
  );
  fireEvent.click(await screen.findByRole("button", { name: "시간 다시 확인" }));
  expect(await screen.findByText("이 날짜에 가능한 체험 예약 시간이 없습니다.")).toBeVisible();
  expect(screen.getByText("로그인하고 체험 예약하기")).toBeVisible();
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "시간 다시 확인" })).not.toBeInTheDocument(),
  );
});

it("does not substitute a standard reservation when the trial in a login return was withdrawn", async () => {
  await mount(async () => ({ data: [], error: null }), {
    service: "chat-trial",
    tarotistId: other,
  });
  expect(
    await screen.findByText("선택한 상담사의 15분 체험 예약은 현재 접수하지 않습니다."),
  ).toBeVisible();
  expect(screen.queryByRole("button", { name: "예약 접수하기" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "30분 상담 예약 보기" }));
  expect(screen.getByRole("button", { name: "예약 접수하기" })).toBeVisible();
});
it("requires an explicit party choice when trial login-return input is invalid", async () => {
  const calls = await mount(async () => ({ data: openSlots, error: null }), {
    service: "chat-trial",
    partySize: "invalid",
  });
  fireEvent.click(await screen.findByRole("button", { name: "11:00" }));
  expect(screen.getByRole("button", { name: "15분 체험 예약 접수" })).toBeDisabled();
  expect(screen.getByText("체험 인원을 다시 선택해 주세요.")).toBeVisible();
  fireEvent.change(screen.getByLabelText("체험 인원"), { target: { value: "3" } });
  expect(screen.getByRole("button", { name: "15분 체험 예약 접수" })).toBeEnabled();
  expect(calls.mock.calls.some(([name]) => name === "book_chat_trial")).toBe(false);
});
