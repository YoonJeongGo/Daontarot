import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import {
  installRouteHarness,
  makeAuthModule,
  makeRouterModule,
  makeSupabaseClient,
} from "@/test/route-harness";

// Hoisted module-level mocks — applied to the first test's static import.
// Subsequent tests override these via `installRouteHarness({ reset: true })`.
vi.mock("@/lib/auth", () => makeAuthModule({ user: null }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: makeSupabaseClient(),
}));
vi.mock("@tanstack/react-router", () => makeRouterModule());

describe("/admin route module", () => {
  it("excludes simulator and provider-test bookings from the operating booking list", async () => {
    const row = (id: string, environment: string, name: string) => ({
      id,
      payment_environment: environment,
      user_id: "synthetic-customer",
      booking_date: "2026-05-01",
      booking_time: "14:00",
      party_size: 3,
      duration_min: 30,
      price: 50000,
      status: "pending_payment",
      paid_at: null,
      tarotists: { name, title: "합성 상담사" },
    });
    installRouteHarness({
      reset: true,
      auth: { user: { id: "synthetic-admin", email: "admin@example.invalid" } },
      supabase: makeSupabaseClient({
        user_roles: { single: { role: "admin" } },
        bookings: {
          list: [
            row("live-1", "live", "운영예약표시"),
            row("sim-1", "simulation", "모의예약숨김"),
            row("test-1", "provider_test", "테스트예약숨김"),
          ],
        },
      }),
    });
    const { AdminPage } = await import("./admin");
    render(<AdminPage />);
    expect(await screen.findByText(/운영예약표시/)).toBeInTheDocument();
    expect(screen.getByText("3명 · 30분")).toBeVisible();
    expect(screen.getByText("50,000원")).toBeVisible();
    expect(screen.queryByText(/모의예약숨김/)).not.toBeInTheDocument();
    expect(screen.queryByText(/테스트예약숨김/)).not.toBeInTheDocument();
  });
  it("requires a booking-specific confirmation in both lists and restores keyboard focus on dismissal", async () => {
    const row = {
      id: "10000000-0000-4000-8000-000000000002",
      user_id: "user-1",
      booking_date: "2026-05-01",
      booking_time: "14:00",
      price: 50000,
      party_size: 1,
      duration_min: 30,
      status: "confirmed",
      paid_at: "2026-04-30T08:00:00Z",
      depositor_name: "송금인",
      tarotists: { name: "다온", title: "타로 마스터" },
    };
    const supabase = makeSupabaseClient({
      user_roles: { single: { role: "admin" } },
      profiles: { list: [{ user_id: row.user_id, display_name: "테스트 고객" }] },
      bookings: {
        list: [
          row,
          { ...row, id: "closed", status: "cancelled" },
          { ...row, id: "done", status: "completed" },
        ],
        single: { id: row.id, status: "pending_payment", paid_at: null },
      },
    });
    const rpc = vi
      .spyOn(supabase, "rpc")
      .mockResolvedValue({ data: [{ id: row.id }], error: null });
    installRouteHarness({ reset: true, auth: { user: { id: "admin-1" } }, supabase });
    const { AdminPage } = await import("./admin");
    render(<AdminPage />);
    const tabs = within(await screen.findByRole("tablist", { name: "예약 관리 및 계좌 설정" }));
    const menu = within(screen.getByRole("navigation", { name: "관리자 메뉴" }));
    fireEvent.click(menu.getByText("상담사 관리"));
    expect(menu.getByText("입점 심사")).toBeVisible();

    fireEvent.mouseDown(tabs.getByRole("tab", { name: /전체 예약/ }), { button: 0 });
    const cancel = await screen.findByRole("button", { name: "예약 취소" });
    expect(screen.getAllByText("변경 불가")).toHaveLength(2);
    expect(screen.getByRole("textbox", { name: "검색" })).toBeInTheDocument();
    rpc.mockClear();
    fireEvent.click(cancel);
    const dialog = screen.getByRole("alertdialog", { name: "예약을 취소할까요?" });
    expect(dialog).toHaveTextContent("테스트 고객");
    expect(dialog).toHaveTextContent("송금인");
    expect(dialog).toHaveTextContent("50,000원");
    expect(dialog).toHaveTextContent("2026-05-01 14:00");
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(cancel).toHaveFocus());
    expect(rpc).not.toHaveBeenCalled();

    fireEvent.mouseDown(tabs.getByRole("tab", { name: /입금 보고/ }), { button: 0 });
    fireEvent.click(await screen.findByRole("button", { name: "입금 대기로 변경" }));
    const revert = screen.getByRole("alertdialog");
    expect(revert).toHaveTextContent("입금 보고 시각이 삭제");
    expect(rpc).not.toHaveBeenCalled();
    fireEvent.click(within(revert).getByRole("button", { name: "입금 대기로 변경" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith("set_booking_payment_status", {
      _booking_id: row.id,
      _status: "unpaid",
    });
    await waitFor(() => expect(tabs.getByRole("tab", { name: /입금 보고/ })).toHaveFocus());
  });
  it("compiles and renders the AdminPage component", async () => {
    installRouteHarness({ reset: true, auth: { user: null }, supabase: makeSupabaseClient() });
    // Importing the route file fails fast if it can't compile (JSX errors,
    // unbalanced tags, missing imports, etc.) — this is the primary signal.
    const mod = await import("./admin");
    expect(typeof mod.AdminPage).toBe("function");

    const { container } = render(<mod.AdminPage />);

    // The component mounted without throwing. Without an authenticated user
    // it renders the loading spinner, which is enough to prove the route
    // module compiles and the React tree initializes.
    expect(container.querySelector("svg.animate-spin")).not.toBeNull();
  });

  it("renders the 입금 보고 filter UI without crashing", async () => {
    installRouteHarness({
      reset: true,
      auth: { user: { id: "user-1", email: "admin@example.com" } },
      supabase: makeSupabaseClient({
        user_roles: { single: { role: "admin" } },
        payment_settings: {
          single: {
            id: "ps-1",
            bank_name: "카카오뱅크",
            account_number: "0000-00-0000000",
            account_holder: "다온신타로",
            toss_link: null,
            instructions: null,
          },
        },
        bookings: {
          list: [
            {
              id: "b-1",
              user_id: "user-1",
              booking_date: "2026-05-01",
              booking_time: "14:00",
              price: 50000,
              status: "pending_payment",
              depositor_name: "홍길동",
              paid_at: new Date().toISOString(),
              memo: "테스트 메모",
              tarotists: { name: "다온", title: "타로 마스터" },
            },
          ],
        },
        profiles: {
          list: [{ user_id: "user-1", display_name: "홍길동" }],
        },
      }),
    });

    const mod = await import("./admin");
    render(<mod.AdminPage />);

    // Switch to the 입금 보고 tab once bookings have loaded. Radix tabs
    // need a pointerDown + mouseDown + click sequence to activate via
    // jsdom's synthetic events.
    const tabTrigger = await screen.findByRole("tab", { name: /입금 보고/ }, { timeout: 3000 });
    fireEvent.pointerDown(tabTrigger, { button: 0 });
    fireEvent.mouseDown(tabTrigger, { button: 0 });
    fireEvent.click(tabTrigger);

    // Filter UI: search input. Use regex to avoid Hangul normalization
    // mismatches between source and rendered DOM.
    await screen.findByPlaceholderText(/입금자명/);

    // Date range picker labels.
    expect(screen.getByText(/보고 시작일/)).toBeInTheDocument();
    expect(screen.getByText(/보고 종료일/)).toBeInTheDocument();

    // Tarotist + status select labels (filter bar uses bare labels —
    // "상태" also appears as a table header, so allow multiple).
    expect(screen.getByText("타로 선생님")).toBeInTheDocument();
    expect(screen.getAllByText("상태").length).toBeGreaterThanOrEqual(1);

    // Two select triggers (tarotist, status) should render.
    expect(screen.getAllByRole("combobox").length).toBeGreaterThanOrEqual(2);
  });

  it("filters reported bookings by 예약 시작시간/종료시간", async () => {
    const nowIso = new Date().toISOString();
    installRouteHarness({
      reset: true,
      auth: { user: { id: "user-1", email: "admin@example.com" } },
      supabase: makeSupabaseClient({
        user_roles: { single: { role: "admin" } },
        payment_settings: {
          single: {
            id: "ps-1",
            bank_name: "카카오뱅크",
            account_number: "0000-00-0000000",
            account_holder: "다온신타로",
            toss_link: null,
            instructions: null,
          },
        },
        bookings: {
          list: [
            {
              id: "b-morning",
              user_id: "user-1",
              booking_date: "2026-05-01",
              booking_time: "09:00",
              price: 50000,
              status: "pending_payment",
              depositor_name: "아침손님",
              paid_at: nowIso,
              memo: null,
              tarotists: { name: "다온", title: "타로 마스터" },
            },
            {
              id: "b-noon",
              user_id: "user-1",
              booking_date: "2026-05-01",
              booking_time: "13:00",
              price: 50000,
              status: "pending_payment",
              depositor_name: "점심손님",
              paid_at: nowIso,
              memo: null,
              tarotists: { name: "다온", title: "타로 마스터" },
            },
            {
              id: "b-evening",
              user_id: "user-1",
              booking_date: "2026-05-01",
              booking_time: "20:00",
              price: 50000,
              status: "pending_payment",
              depositor_name: "저녁손님",
              paid_at: nowIso,
              memo: null,
              tarotists: { name: "다온", title: "타로 마스터" },
            },
          ],
        },
        profiles: {
          list: [{ user_id: "user-1", display_name: "홍길동" }],
        },
      }),
    });

    const mod = await import("./admin");
    render(<mod.AdminPage />);

    const tabTrigger = await screen.findByRole("tab", { name: /입금 보고/ }, { timeout: 3000 });
    fireEvent.pointerDown(tabTrigger, { button: 0 });
    fireEvent.mouseDown(tabTrigger, { button: 0 });
    fireEvent.click(tabTrigger);

    // All three rows visible initially.
    await waitFor(() => {
      expect(screen.getByText("아침손님")).toBeInTheDocument();
      expect(screen.getByText("점심손님")).toBeInTheDocument();
      expect(screen.getByText("저녁손님")).toBeInTheDocument();
    });

    // Apply a 12:00–18:00 time window — only "점심손님" (13:00) should remain.
    const timeFromInput = document.querySelector('input[type="time"].mt-1\\.5.w-\\[130px\\]');
    const timeInputs = document.querySelectorAll('input[type="time"]');
    expect(timeInputs.length).toBeGreaterThanOrEqual(2);
    void timeFromInput;

    fireEvent.change(timeInputs[0], { target: { value: "12:00" } });
    fireEvent.change(timeInputs[1], { target: { value: "18:00" } });

    await waitFor(() => {
      expect(screen.queryByText("아침손님")).not.toBeInTheDocument();
      expect(screen.getByText("점심손님")).toBeInTheDocument();
      expect(screen.queryByText("저녁손님")).not.toBeInTheDocument();
    });
  });

  it("includes boundary times exactly at 12:00 and 18:00", async () => {
    const nowIso = new Date().toISOString();
    const mkBooking = (id: string, time: string, depositor: string) => ({
      id,
      user_id: "user-1",
      booking_date: "2026-05-01",
      booking_time: time,
      price: 50000,
      status: "pending_payment",
      depositor_name: depositor,
      paid_at: nowIso,
      memo: null,
      tarotists: { name: "다온", title: "타로 마스터" },
    });

    installRouteHarness({
      reset: true,
      auth: { user: { id: "user-1", email: "admin@example.com" } },
      supabase: makeSupabaseClient({
        user_roles: { single: { role: "admin" } },
        payment_settings: {
          single: {
            id: "ps-1",
            bank_name: "카카오뱅크",
            account_number: "0000-00-0000000",
            account_holder: "다온신타로",
            toss_link: null,
            instructions: null,
          },
        },
        bookings: {
          list: [
            mkBooking("b-before", "11:59", "직전손님"),
            mkBooking("b-low", "12:00", "정오손님"),
            mkBooking("b-mid", "15:00", "오후손님"),
            mkBooking("b-high", "18:00", "저녁손님"),
            mkBooking("b-after", "18:01", "직후손님"),
          ],
        },
        profiles: {
          list: [{ user_id: "user-1", display_name: "홍길동" }],
        },
      }),
    });

    const mod = await import("./admin");
    render(<mod.AdminPage />);

    const tabTrigger = await screen.findByRole("tab", { name: /입금 보고/ }, { timeout: 3000 });
    fireEvent.pointerDown(tabTrigger, { button: 0 });
    fireEvent.mouseDown(tabTrigger, { button: 0 });
    fireEvent.click(tabTrigger);

    await waitFor(() => {
      expect(screen.getByText("정오손님")).toBeInTheDocument();
      expect(screen.getByText("직후손님")).toBeInTheDocument();
    });

    const timeInputs = document.querySelectorAll('input[type="time"]');
    expect(timeInputs.length).toBeGreaterThanOrEqual(2);

    fireEvent.change(timeInputs[0], { target: { value: "12:00" } });
    fireEvent.change(timeInputs[1], { target: { value: "18:00" } });

    // Boundaries inclusive: 12:00 and 18:00 remain; 11:59 and 18:01 drop.
    await waitFor(() => {
      expect(screen.queryByText("직전손님")).not.toBeInTheDocument();
      expect(screen.getByText("정오손님")).toBeInTheDocument();
      expect(screen.getByText("오후손님")).toBeInTheDocument();
      expect(screen.getByText("저녁손님")).toBeInTheDocument();
      expect(screen.queryByText("직후손님")).not.toBeInTheDocument();
    });
  });

  it("normalizes booking_time with/without leading zeros ('9:00' vs '09:00')", async () => {
    const nowIso = new Date().toISOString();
    const mkBooking = (id: string, time: string, depositor: string) => ({
      id,
      user_id: "user-1",
      booking_date: "2026-05-01",
      booking_time: time,
      price: 50000,
      status: "pending_payment",
      depositor_name: depositor,
      paid_at: nowIso,
      memo: null,
      tarotists: { name: "다온", title: "타로 마스터" },
    });

    installRouteHarness({
      reset: true,
      auth: { user: { id: "user-1", email: "admin@example.com" } },
      supabase: makeSupabaseClient({
        user_roles: { single: { role: "admin" } },
        payment_settings: {
          single: {
            id: "ps-1",
            bank_name: "카카오뱅크",
            account_number: "0000-00-0000000",
            account_holder: "다온신타로",
            toss_link: null,
            instructions: null,
          },
        },
        bookings: {
          list: [
            // Same wall-clock time, different storage formats.
            mkBooking("b-short", "9:00", "짧은포맷"),
            mkBooking("b-padded", "09:00", "패딩포맷"),
            // Boundary-adjacent times to confirm ordering is numeric, not lexical.
            mkBooking("b-eight", "8:30", "여덟시반"),
            mkBooking("b-ten", "10:00", "열시"),
            // A late slot that should drop out of any morning window.
            mkBooking("b-late", "20:00", "저녁손님"),
          ],
        },
        profiles: {
          list: [{ user_id: "user-1", display_name: "홍길동" }],
        },
      }),
    });

    const mod = await import("./admin");
    render(<mod.AdminPage />);

    const tabTrigger = await screen.findByRole("tab", { name: /입금 보고/ }, { timeout: 3000 });
    fireEvent.pointerDown(tabTrigger, { button: 0 });
    fireEvent.mouseDown(tabTrigger, { button: 0 });
    fireEvent.click(tabTrigger);

    await waitFor(() => {
      expect(screen.getByText("짧은포맷")).toBeInTheDocument();
      expect(screen.getByText("패딩포맷")).toBeInTheDocument();
      expect(screen.getByText("저녁손님")).toBeInTheDocument();
    });

    const timeInputs = document.querySelectorAll('input[type="time"]');
    expect(timeInputs.length).toBeGreaterThanOrEqual(2);

    // Window 09:00–09:30 should include BOTH "9:00" and "09:00" rows
    // (proves leading-zero normalization on the source side), and
    // exclude "8:30", "10:00", "20:00" (proves numeric, not lexical, ordering —
    // "8:30" > "09:00" as strings, but must compare as earlier).
    fireEvent.change(timeInputs[0], { target: { value: "09:00" } });
    fireEvent.change(timeInputs[1], { target: { value: "09:30" } });

    await waitFor(() => {
      expect(screen.getByText("짧은포맷")).toBeInTheDocument();
      expect(screen.getByText("패딩포맷")).toBeInTheDocument();
      expect(screen.queryByText("여덟시반")).not.toBeInTheDocument();
      expect(screen.queryByText("열시")).not.toBeInTheDocument();
      expect(screen.queryByText("저녁손님")).not.toBeInTheDocument();
    });

    // Now narrow to a window that excludes 09:00 entirely — both leading-zero
    // variants must drop together.
    fireEvent.change(timeInputs[0], { target: { value: "09:30" } });
    fireEvent.change(timeInputs[1], { target: { value: "10:30" } });

    await waitFor(() => {
      expect(screen.queryByText("짧은포맷")).not.toBeInTheDocument();
      expect(screen.queryByText("패딩포맷")).not.toBeInTheDocument();
      expect(screen.getByText("열시")).toBeInTheDocument();
    });
  });

  it("renders status dropdown + date range trigger buttons in the filter bar", async () => {
    const nowIso = new Date().toISOString();
    installRouteHarness({
      reset: true,
      auth: { user: { id: "user-1", email: "admin@example.com" } },
      supabase: makeSupabaseClient({
        user_roles: { single: { role: "admin" } },
        payment_settings: {
          single: {
            id: "ps-1",
            bank_name: "카카오뱅크",
            account_number: "0000-00-0000000",
            account_holder: "다온신타로",
            toss_link: null,
            instructions: null,
          },
        },
        bookings: {
          list: [
            {
              id: "b-1",
              user_id: "user-1",
              booking_date: "2026-05-01",
              booking_time: "14:00",
              price: 50000,
              status: "pending_payment",
              depositor_name: "홍길동",
              paid_at: nowIso,
              memo: null,
              tarotists: { name: "다온", title: "타로 마스터" },
            },
          ],
        },
        profiles: { list: [{ user_id: "user-1", display_name: "홍길동" }] },
      }),
    });

    // Replace Radix Select with a plain native <select> in this test only,
    // so we can drive change events reliably in jsdom. Admin's filter logic
    // (onValueChange wiring) is unchanged.
    vi.doMock("@/components/ui/select", async () => {
      const React = await import("react");
      type SelectProps = {
        value: string;
        onValueChange?: (v: string) => void;
        children?: React.ReactNode;
      };
      const collectOptions = (node: React.ReactNode, out: React.ReactElement[]) => {
        React.Children.forEach(node, (child) => {
          if (!React.isValidElement(child)) return;
          const el = child as React.ReactElement<{
            value?: string;
            children?: React.ReactNode;
          }>;
          if (
            typeof el.props.value === "string" &&
            el.props.children !== undefined &&
            !React.isValidElement(el.props.children) &&
            typeof el.type !== "string"
          ) {
            // SelectItem-like: { value, children }
            out.push(
              React.createElement(
                "option",
                { key: el.props.value, value: el.props.value },
                el.props.children,
              ),
            );
          } else if (el.props.children) {
            collectOptions(el.props.children, out);
          }
        });
      };
      return {
        Select: ({ value, onValueChange, children }: SelectProps) => {
          const opts: React.ReactElement[] = [];
          collectOptions(children, opts);
          return React.createElement(
            "select",
            {
              "data-testid": "native-select",
              role: "combobox",
              value,
              onChange: (e: React.ChangeEvent<HTMLSelectElement>) =>
                onValueChange?.(e.target.value),
            },
            opts,
          );
        },
        SelectTrigger: ({ children }: { children?: React.ReactNode }) => children,
        SelectValue: () => null,
        SelectContent: ({ children }: { children?: React.ReactNode }) => children,
        SelectItem: ({ value, children }: { value: string; children?: React.ReactNode }) =>
          React.createElement("option", { value }, children),
      };
    });

    const mod = await import("./admin");
    render(<mod.AdminPage />);

    const tabTrigger = await screen.findByRole("tab", { name: /입금 보고/ }, { timeout: 3000 });
    fireEvent.pointerDown(tabTrigger, { button: 0 });
    fireEvent.mouseDown(tabTrigger, { button: 0 });
    fireEvent.click(tabTrigger);

    // Wait until the filter bar mounts.
    await screen.findByText(/보고 시작일/);

    // All four date-range trigger buttons exist with "전체" placeholder.
    expect(screen.getByText(/보고 시작일/)).toBeInTheDocument();
    expect(screen.getByText(/보고 종료일/)).toBeInTheDocument();
    expect(screen.getByText(/예약 시작일/)).toBeInTheDocument();
    expect(screen.getByText(/예약 종료일/)).toBeInTheDocument();
    // Each empty range trigger renders the "전체" placeholder — at least 4 of them.
    expect(screen.getAllByText("전체").length).toBeGreaterThanOrEqual(4);

    // Status dropdown: open the 상태 select and confirm options render.
    const comboboxes = screen.getAllByRole("combobox");
    // Last combobox in the filter bar is the 상태 select (after 상담사).
    const statusTrigger = comboboxes[comboboxes.length - 1];
    fireEvent.pointerDown(statusTrigger, { button: 0 });
    fireEvent.mouseDown(statusTrigger, { button: 0 });
    fireEvent.click(statusTrigger);

    await waitFor(() => {
      // Options rendered in the popover.
      expect(screen.getAllByText("입금 대기").length).toBeGreaterThanOrEqual(1);
      expect(screen.getAllByText("확정").length).toBeGreaterThanOrEqual(1);
      expect(screen.getAllByText("취소").length).toBeGreaterThanOrEqual(1);
    });
  });

  it("filters reported bookings by status when 확정 is selected", async () => {
    const nowIso = new Date().toISOString();
    const mkBooking = (id: string, status: string, depositor: string) => ({
      id,
      user_id: "user-1",
      booking_date: "2026-05-01",
      booking_time: "14:00",
      price: 50000,
      status,
      depositor_name: depositor,
      paid_at: nowIso,
      memo: null,
      tarotists: { name: "다온", title: "타로 마스터" },
    });

    installRouteHarness({
      reset: true,
      auth: { user: { id: "user-1", email: "admin@example.com" } },
      supabase: makeSupabaseClient({
        user_roles: { single: { role: "admin" } },
        payment_settings: {
          single: {
            id: "ps-1",
            bank_name: "카카오뱅크",
            account_number: "0000-00-0000000",
            account_holder: "다온신타로",
            toss_link: null,
            instructions: null,
          },
        },
        bookings: {
          list: [
            mkBooking("b-pending", "pending_payment", "대기손님"),
            mkBooking("b-confirmed", "confirmed", "확정손님"),
            mkBooking("b-cancelled", "cancelled", "취소손님"),
          ],
        },
        profiles: { list: [{ user_id: "user-1", display_name: "홍길동" }] },
      }),
    });

    const mod = await import("./admin");
    render(<mod.AdminPage />);

    const tabTrigger = await screen.findByRole("tab", { name: /입금 보고/ }, { timeout: 3000 });
    fireEvent.pointerDown(tabTrigger, { button: 0 });
    fireEvent.mouseDown(tabTrigger, { button: 0 });
    fireEvent.click(tabTrigger);

    // All three rows appear initially (status=all).
    await waitFor(() => {
      expect(screen.getByText("대기손님")).toBeInTheDocument();
      expect(screen.getByText("확정손님")).toBeInTheDocument();
      expect(screen.getByText("취소손님")).toBeInTheDocument();
    });

    // Find the 상태 select among native <select>s — it's the one with a
    // "confirmed" option value.
    const allSelects = screen.getAllByTestId("native-select") as HTMLSelectElement[];
    const statusSelect = allSelects.find((s) =>
      Array.from(s.options).some((o) => o.value === "confirmed"),
    );
    expect(statusSelect).toBeDefined();
    fireEvent.change(statusSelect!, { target: { value: "confirmed" } });

    await waitFor(() => {
      expect(screen.queryByText("대기손님")).not.toBeInTheDocument();
      expect(screen.getByText("확정손님")).toBeInTheDocument();
      expect(screen.queryByText("취소손님")).not.toBeInTheDocument();
    });
  });

  // ---------------------------------------------------------------------------
  // Date-range filter tests (보고 시작/종료일, 예약 시작/종료일).
  //
  // The real UI uses Radix Popover + react-day-picker (Calendar). Driving those
  // through synthetic events in jsdom is fragile, so we mock both modules:
  //   - Popover renders its content inline (no portal, always visible).
  //   - Calendar renders a native <input type="date"> whose change handler
  //     calls `onSelect(new Date(value))` — same contract the real Calendar
  //     uses with `mode="single"`.
  // The admin filter logic (which fields these dates compare against) is
  // unchanged and is what these tests verify.
  // ---------------------------------------------------------------------------
  const setupDateFilterMocks = () => {
    vi.doMock("@/components/ui/popover", async () => {
      const React = await import("react");
      return {
        Popover: ({ children }: { children?: React.ReactNode }) =>
          React.createElement(React.Fragment, null, children),
        PopoverTrigger: ({ children }: { children?: React.ReactNode }) =>
          React.createElement(React.Fragment, null, children),
        PopoverContent: ({ children }: { children?: React.ReactNode }) =>
          React.createElement(React.Fragment, null, children),
        PopoverAnchor: ({ children }: { children?: React.ReactNode }) =>
          React.createElement(React.Fragment, null, children),
      };
    });
    vi.doMock("@/components/ui/calendar", async () => {
      const React = await import("react");
      type CalendarProps = {
        selected?: Date;
        onSelect?: (d: Date | undefined) => void;
      };
      return {
        Calendar: ({ selected, onSelect }: CalendarProps) => {
          const toIso = (d?: Date) => {
            if (!d) return "";
            const pad = (n: number) => String(n).padStart(2, "0");
            return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
          };
          return React.createElement("input", {
            type: "date",
            "data-testid": "mock-calendar-date",
            value: toIso(selected),
            onChange: (e: React.ChangeEvent<HTMLInputElement>) => {
              const v = e.target.value;
              if (!v) {
                onSelect?.(undefined);
                return;
              }
              const [y, m, d] = v.split("-").map((s) => Number(s));
              onSelect?.(new Date(y, m - 1, d));
            },
          });
        },
      };
    });
  };

  const openReportTab = async () => {
    const tabTrigger = await screen.findByRole("tab", { name: /입금 보고/ }, { timeout: 3000 });
    fireEvent.pointerDown(tabTrigger, { button: 0 });
    fireEvent.mouseDown(tabTrigger, { button: 0 });
    fireEvent.click(tabTrigger);
  };

  const mkReportedBooking = (
    id: string,
    booking_date: string,
    paid_at: string,
    depositor: string,
  ) => ({
    id,
    user_id: "user-1",
    booking_date,
    booking_time: "14:00",
    price: 50000,
    status: "pending_payment",
    depositor_name: depositor,
    paid_at,
    memo: null,
    tarotists: { name: "다온", title: "타로 마스터" },
  });

  it("filters reported bookings by 보고 시작/종료일 (paid_at)", async () => {
    setupDateFilterMocks();

    installRouteHarness({
      reset: true,
      auth: { user: { id: "user-1", email: "admin@example.com" } },
      supabase: makeSupabaseClient({
        user_roles: { single: { role: "admin" } },
        payment_settings: {
          single: {
            id: "ps-1",
            bank_name: "카카오뱅크",
            account_number: "0000-00-0000000",
            account_holder: "다온신타로",
            toss_link: null,
            instructions: null,
          },
        },
        bookings: {
          list: [
            // booking_date is identical across rows so this test ONLY exercises
            // the report-date (paid_at) filter, not the booking-date filter.
            mkReportedBooking("b-early", "2026-06-15", "2026-05-01T10:00:00.000Z", "이른보고"),
            mkReportedBooking("b-mid", "2026-06-15", "2026-05-10T10:00:00.000Z", "중간보고"),
            mkReportedBooking("b-late", "2026-06-15", "2026-05-20T10:00:00.000Z", "늦은보고"),
          ],
        },
        profiles: { list: [{ user_id: "user-1", display_name: "홍길동" }] },
      }),
    });

    const mod = await import("./admin");
    render(<mod.AdminPage />);
    await openReportTab();

    await waitFor(() => {
      expect(screen.getByText("이른보고")).toBeInTheDocument();
      expect(screen.getByText("중간보고")).toBeInTheDocument();
      expect(screen.getByText("늦은보고")).toBeInTheDocument();
    });

    // Inline mocked calendars render in source order:
    // [0] 보고 시작일, [1] 보고 종료일, [2] 예약 시작일, [3] 예약 종료일.
    const calendars = screen.getAllByTestId("mock-calendar-date") as HTMLInputElement[];
    expect(calendars.length).toBe(4);

    // Window 2026-05-05 ~ 2026-05-15 (inclusive on both ends — admin code
    // anchors fromTs to 00:00:00 and toTs to 23:59:59 of the local day).
    fireEvent.change(calendars[0], { target: { value: "2026-05-05" } });
    fireEvent.change(calendars[1], { target: { value: "2026-05-15" } });

    await waitFor(() => {
      expect(screen.queryByText("이른보고")).not.toBeInTheDocument();
      expect(screen.getByText("중간보고")).toBeInTheDocument();
      expect(screen.queryByText("늦은보고")).not.toBeInTheDocument();
    });
  });

  it("filters reported bookings by 예약 시작/종료일 (booking_date)", async () => {
    setupDateFilterMocks();

    const samePaidAt = "2026-05-10T10:00:00.000Z";
    installRouteHarness({
      reset: true,
      auth: { user: { id: "user-1", email: "admin@example.com" } },
      supabase: makeSupabaseClient({
        user_roles: { single: { role: "admin" } },
        payment_settings: {
          single: {
            id: "ps-1",
            bank_name: "카카오뱅크",
            account_number: "0000-00-0000000",
            account_holder: "다온신타로",
            toss_link: null,
            instructions: null,
          },
        },
        bookings: {
          list: [
            // paid_at is identical across rows so this test ONLY exercises
            // the booking-date filter, not the report-date filter.
            mkReportedBooking("b-may", "2026-05-01", samePaidAt, "오월손님"),
            mkReportedBooking("b-jun", "2026-06-15", samePaidAt, "유월손님"),
            mkReportedBooking("b-jul", "2026-07-30", samePaidAt, "칠월손님"),
          ],
        },
        profiles: { list: [{ user_id: "user-1", display_name: "홍길동" }] },
      }),
    });

    const mod = await import("./admin");
    render(<mod.AdminPage />);
    await openReportTab();

    await waitFor(() => {
      expect(screen.getByText("오월손님")).toBeInTheDocument();
      expect(screen.getByText("유월손님")).toBeInTheDocument();
      expect(screen.getByText("칠월손님")).toBeInTheDocument();
    });

    const calendars = screen.getAllByTestId("mock-calendar-date") as HTMLInputElement[];
    expect(calendars.length).toBe(4);

    // Apply only the booking-date range (calendars [2] and [3]):
    // 2026-06-01 ~ 2026-06-30 — only "유월손님" (booking_date 2026-06-15) should remain.
    fireEvent.change(calendars[2], { target: { value: "2026-06-01" } });
    fireEvent.change(calendars[3], { target: { value: "2026-06-30" } });

    await waitFor(() => {
      expect(screen.queryByText("오월손님")).not.toBeInTheDocument();
      expect(screen.getByText("유월손님")).toBeInTheDocument();
      expect(screen.queryByText("칠월손님")).not.toBeInTheDocument();
    });
  });

  it("includes boundary dates inclusively for both date ranges", async () => {
    setupDateFilterMocks();

    installRouteHarness({
      reset: true,
      auth: { user: { id: "user-1", email: "admin@example.com" } },
      supabase: makeSupabaseClient({
        user_roles: { single: { role: "admin" } },
        payment_settings: {
          single: {
            id: "ps-1",
            bank_name: "카카오뱅크",
            account_number: "0000-00-0000000",
            account_holder: "다온신타로",
            toss_link: null,
            instructions: null,
          },
        },
        bookings: {
          list: [
            // booking_date exactly on the lower boundary of the booking range,
            // paid_at exactly on the lower boundary of the report range.
            mkReportedBooking(
              "b-low",
              "2026-06-01",
              new Date(2026, 4, 5, 0, 0, 0, 0).toISOString(),
              "하한손님",
            ),
            // booking_date exactly on the upper boundary, paid_at exactly on
            // the upper boundary (end of day).
            mkReportedBooking(
              "b-high",
              "2026-06-30",
              new Date(2026, 4, 15, 23, 59, 59, 999).toISOString(),
              "상한손님",
            ),
            // Just outside the booking range on the high side.
            mkReportedBooking(
              "b-out-booking",
              "2026-07-01",
              "2026-05-10T12:00:00.000Z",
              "예약범위밖",
            ),
            // Just outside the report range on the low side.
            mkReportedBooking(
              "b-out-report",
              "2026-06-15",
              new Date(2026, 4, 4, 23, 59, 59, 999).toISOString(),
              "보고범위밖",
            ),
          ],
        },
        profiles: { list: [{ user_id: "user-1", display_name: "홍길동" }] },
      }),
    });

    const mod = await import("./admin");
    render(<mod.AdminPage />);
    await openReportTab();

    await waitFor(() => {
      expect(screen.getByText("하한손님")).toBeInTheDocument();
      expect(screen.getByText("상한손님")).toBeInTheDocument();
    });

    const calendars = screen.getAllByTestId("mock-calendar-date") as HTMLInputElement[];
    expect(calendars.length).toBe(4);

    // Report range 2026-05-05 ~ 2026-05-15.
    fireEvent.change(calendars[0], { target: { value: "2026-05-05" } });
    fireEvent.change(calendars[1], { target: { value: "2026-05-15" } });
    // Booking range 2026-06-01 ~ 2026-06-30.
    fireEvent.change(calendars[2], { target: { value: "2026-06-01" } });
    fireEvent.change(calendars[3], { target: { value: "2026-06-30" } });

    await waitFor(() => {
      // Boundary rows kept.
      expect(screen.getByText("하한손님")).toBeInTheDocument();
      expect(screen.getByText("상한손님")).toBeInTheDocument();
      // Out-of-range rows dropped — proves each filter targets its own field.
      expect(screen.queryByText("예약범위밖")).not.toBeInTheDocument();
      expect(screen.queryByText("보고범위밖")).not.toBeInTheDocument();
    });
  });

  // ---------------------------------------------------------------------------
  // Timezone behavior for date filtering.
  //
  // The admin filter logic (src/routes/admin.tsx) treats picked Calendar dates
  // as LOCAL calendar days:
  //
  //   • 보고 시작/종료일 (paid_at):
  //       fromTs = new Date(picked).setHours(0,0,0,0)   // local midnight
  //       toTs   = new Date(picked).setHours(23,59,59,999) // local end-of-day
  //     The row's `paid_at` (UTC ISO string) is converted to absolute ms via
  //     `new Date(paid_at).getTime()` and compared against those local-day
  //     boundaries — i.e. the filter buckets `paid_at` by the viewer's LOCAL
  //     day, not by the UTC day.
  //
  //   • 예약 시작/종료일 (booking_date):
  //       toDateKey(d) = `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`
  //     The booking_date column is already a plain "YYYY-MM-DD" string, so the
  //     comparison is purely lexicographic between two local-day strings.
  //     There is no UTC conversion — the filter is timezone-independent.
  //
  // These tests pin down both behaviors using UTC-anchored timestamps and
  // assertions derived from the runtime's local TZ, so they pass in any CI
  // timezone (UTC, KST, PST, …).
  // ---------------------------------------------------------------------------

  /** Format a Date as the admin code does: local YYYY-MM-DD. */
  const localDateKey = (d: Date) => {
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  };

  it("buckets paid_at by the viewer's LOCAL day, not the UTC day (보고 시작/종료일)", async () => {
    setupDateFilterMocks();

    // Build three UTC instants that all fall on the SAME UTC day (2026-05-10)
    // but at very different wall-clock hours. Depending on the local timezone
    // offset, some will land on 2026-05-09 and others on 2026-05-11 in local
    // time — that's exactly the cross-day behavior we want to verify.
    //
    // Examples of how these map for common offsets:
    //   UTC (offset 0):
    //     early=2026-05-10, mid=2026-05-10, late=2026-05-10
    //   KST (UTC+9):
    //     early=2026-05-10 (08:30), mid=2026-05-10 (21:00), late=2026-05-11 (07:30)
    //   PST (UTC-8):
    //     early=2026-05-09 (15:30), mid=2026-05-10 (04:00), late=2026-05-10 (14:30)
    const earlyIso = "2026-05-09T23:30:00.000Z";
    const midIso = "2026-05-10T12:00:00.000Z";
    const lateIso = "2026-05-10T22:30:00.000Z";

    // Compute what LOCAL day each instant falls on at runtime — this is what
    // the admin filter compares against.
    const earlyLocalDay = localDateKey(new Date(earlyIso));
    const midLocalDay = localDateKey(new Date(midIso));
    void earlyLocalDay;
    void midLocalDay;

    installRouteHarness({
      reset: true,
      auth: { user: { id: "user-1", email: "admin@example.com" } },
      supabase: makeSupabaseClient({
        user_roles: { single: { role: "admin" } },
        payment_settings: {
          single: {
            id: "ps-1",
            bank_name: "카카오뱅크",
            account_number: "0000-00-0000000",
            account_holder: "다온신타로",
            toss_link: null,
            instructions: null,
          },
        },
        bookings: {
          list: [
            mkReportedBooking("b-early", "2026-06-15", earlyIso, "이른보고"),
            mkReportedBooking("b-mid", "2026-06-15", midIso, "중간보고"),
            mkReportedBooking("b-late", "2026-06-15", lateIso, "늦은보고"),
          ],
        },
        profiles: { list: [{ user_id: "user-1", display_name: "홍길동" }] },
      }),
    });

    const mod = await import("./admin");
    render(<mod.AdminPage />);
    await openReportTab();

    await waitFor(() => {
      expect(screen.getByText("이른보고")).toBeInTheDocument();
      expect(screen.getByText("중간보고")).toBeInTheDocument();
      expect(screen.getByText("늦은보고")).toBeInTheDocument();
    });

    const calendars = screen.getAllByTestId("mock-calendar-date") as HTMLInputElement[];
    expect(calendars.length).toBe(4);

    // Pick a single-day window equal to the LOCAL day of `midIso`. Because
    // the filter uses local-day boundaries, only rows whose paid_at falls on
    // that same local day should remain — even though all three rows were
    // selected as "around UTC 2026-05-10".
    const midDay = localDateKey(new Date(midIso));
    fireEvent.change(calendars[0], { target: { value: midDay } });
    fireEvent.change(calendars[1], { target: { value: midDay } });

    // Build expectations from the actual local-TZ mapping so the test passes
    // in any CI timezone.
    const visibleByDay = (label: string, iso: string) => {
      if (localDateKey(new Date(iso)) === midDay) {
        expect(screen.getByText(label)).toBeInTheDocument();
      } else {
        expect(screen.queryByText(label)).not.toBeInTheDocument();
      }
    };
    await waitFor(() => {
      visibleByDay("이른보고", earlyIso);
      visibleByDay("중간보고", midIso);
      visibleByDay("늦은보고", lateIso);
    });
    // Sanity check: the "midIso" row MUST be visible — it's the anchor of
    // this test. If this fails the filter is broken regardless of TZ.
    expect(screen.getByText("중간보고")).toBeInTheDocument();
  });

  it("treats booking_date as a TZ-independent calendar string (예약 시작/종료일)", async () => {
    setupDateFilterMocks();

    // Each row stores booking_date as a plain "YYYY-MM-DD" — there is NO
    // attached time or zone. The admin filter compares the chosen date's
    // local YYYY-MM-DD against this string, so the result must be the same
    // regardless of CI timezone.
    installRouteHarness({
      reset: true,
      auth: { user: { id: "user-1", email: "admin@example.com" } },
      supabase: makeSupabaseClient({
        user_roles: { single: { role: "admin" } },
        payment_settings: {
          single: {
            id: "ps-1",
            bank_name: "카카오뱅크",
            account_number: "0000-00-0000000",
            account_holder: "다온신타로",
            toss_link: null,
            instructions: null,
          },
        },
        bookings: {
          list: [
            // Use paid_at instants that span a UTC-day boundary to prove the
            // booking-date filter ignores them entirely.
            mkReportedBooking("b-day1", "2026-06-10", "2026-05-09T23:30:00.000Z", "예약첫날"),
            mkReportedBooking("b-day2", "2026-06-15", "2026-05-10T12:00:00.000Z", "예약중간"),
            mkReportedBooking("b-day3", "2026-06-20", "2026-05-10T22:30:00.000Z", "예약마지막"),
          ],
        },
        profiles: { list: [{ user_id: "user-1", display_name: "홍길동" }] },
      }),
    });

    const mod = await import("./admin");
    render(<mod.AdminPage />);
    await openReportTab();

    await waitFor(() => {
      expect(screen.getByText("예약첫날")).toBeInTheDocument();
      expect(screen.getByText("예약중간")).toBeInTheDocument();
      expect(screen.getByText("예약마지막")).toBeInTheDocument();
    });

    const calendars = screen.getAllByTestId("mock-calendar-date") as HTMLInputElement[];
    expect(calendars.length).toBe(4);

    // Pick exactly the middle row's booking_date. The Calendar mock builds a
    // local-midnight Date via `new Date(y, m-1, d)`. The admin code's
    // toDateKey re-extracts y/m/d from the same local Date — so the resulting
    // "YYYY-MM-DD" must equal the input "2026-06-15" in every timezone.
    fireEvent.change(calendars[2], { target: { value: "2026-06-15" } });
    fireEvent.change(calendars[3], { target: { value: "2026-06-15" } });

    await waitFor(() => {
      expect(screen.queryByText("예약첫날")).not.toBeInTheDocument();
      expect(screen.getByText("예약중간")).toBeInTheDocument();
      expect(screen.queryByText("예약마지막")).not.toBeInTheDocument();
    });
  });

  it("filters by LOCAL day at TZ boundaries — 보고 시작/종료일 includes/excludes UTC-adjacent instants", async () => {
    setupDateFilterMocks();

    // Anchor: pick a real local day at runtime (2026-05-10 local) and build
    // UTC instants that sit JUST inside and JUST outside its local-day window.
    const anchor = new Date(2026, 4, 10, 12, 0, 0); // 2026-05-10 12:00 LOCAL
    const dayKey = localDateKey(anchor); // e.g. "2026-05-10"

    // Inside the local day: very start (00:00:01 local) and very end (23:59:00 local).
    const insideStart = new Date(2026, 4, 10, 0, 0, 1).toISOString();
    const insideEnd = new Date(2026, 4, 10, 23, 59, 0).toISOString();
    // Outside the local day: one second before midnight and one second after.
    const justBefore = new Date(2026, 4, 9, 23, 59, 59).toISOString();
    const justAfter = new Date(2026, 4, 11, 0, 0, 1).toISOString();

    installRouteHarness({
      reset: true,
      auth: { user: { id: "user-1", email: "admin@example.com" } },
      supabase: makeSupabaseClient({
        user_roles: { single: { role: "admin" } },
        payment_settings: {
          single: {
            id: "ps-1",
            bank_name: "카카오뱅크",
            account_number: "0000-00-0000000",
            account_holder: "다온신타로",
            toss_link: null,
            instructions: null,
          },
        },
        bookings: {
          list: [
            mkReportedBooking("b-in-start", "2026-06-15", insideStart, "당일새벽"),
            mkReportedBooking("b-in-end", "2026-06-15", insideEnd, "당일심야"),
            mkReportedBooking("b-before", "2026-06-15", justBefore, "전날막판"),
            mkReportedBooking("b-after", "2026-06-15", justAfter, "다음날초입"),
          ],
        },
        profiles: { list: [{ user_id: "user-1", display_name: "홍길동" }] },
      }),
    });

    const mod = await import("./admin");
    render(<mod.AdminPage />);
    await openReportTab();

    await waitFor(() => {
      expect(screen.getByText("당일새벽")).toBeInTheDocument();
      expect(screen.getByText("당일심야")).toBeInTheDocument();
    });

    const calendars = screen.getAllByTestId("mock-calendar-date") as HTMLInputElement[];
    expect(calendars.length).toBe(4);

    // Single-local-day window.
    fireEvent.change(calendars[0], { target: { value: dayKey } });
    fireEvent.change(calendars[1], { target: { value: dayKey } });

    await waitFor(() => {
      // Both instants whose LOCAL clock is on `dayKey` must remain.
      expect(screen.getByText("당일새벽")).toBeInTheDocument();
      expect(screen.getByText("당일심야")).toBeInTheDocument();
      // Instants one second outside the local day must drop — even though
      // their absolute UTC times are within ~1 second of the kept rows.
      expect(screen.queryByText("전날막판")).not.toBeInTheDocument();
      expect(screen.queryByText("다음날초입")).not.toBeInTheDocument();
    });
  });

  it("기본값 초기화 버튼이 DB를 false로 저장하고 현재 브라우저의 localStorage 오버라이드를 제거(즉시 접힘)한다", async () => {
    const STORAGE_KEY = "admin:timezoneNoticeOpen";

    // Track every Supabase call to verify the reset path. The shared mock
    // builder doesn't expose call history, so we wire a minimal client by
    // hand and back `user_preferences` with a mutable record that flips
    // when `upsert` runs — mirroring real persistence.
    const upsertCalls: Array<{ table: string; values: unknown }> = [];
    let prefsRow: {
      user_id: string;
      admin_timezone_notice_default_open: boolean;
    } | null = {
      user_id: "user-1",
      // Start with default=true so the toggle initially renders expanded
      // even without a localStorage override.
      admin_timezone_notice_default_open: true,
    };

    // Counters for user_preferences reads so the refresh step can wait
    // for a deterministic "after init effect ran" moment.
    let prefsMaybeSingleCalls = 0;

    const nowIso = new Date().toISOString();
    const fixtureClient = makeSupabaseClient({
      user_roles: { single: { role: "admin" } },
      payment_settings: {
        single: {
          id: "ps-1",
          bank_name: "카카오뱅크",
          account_number: "0000-00-0000000",
          account_holder: "다온신타로",
          toss_link: null,
          instructions: null,
        },
      },
      bookings: {
        list: [
          {
            id: "b-1",
            user_id: "user-1",
            booking_date: "2026-05-01",
            booking_time: "14:00",
            price: 50000,
            status: "pending_payment",
            depositor_name: "홍길동",
            paid_at: nowIso,
            memo: null,
            tarotists: { name: "다온", title: "타로 마스터" },
          },
        ],
      },
      profiles: { list: [] },
    });

    const supabase = {
      ...fixtureClient,
      from: (table: string) => {
        if (table !== "user_preferences") return fixtureClient.from(table);
        const builder: Record<string, unknown> = {};
        const chain = () => builder;
        Object.assign(builder, {
          select: chain,
          eq: chain,
          order: chain,
          limit: chain,
          insert: chain,
          update: chain,
          delete: chain,
          upsert: (values: unknown) => {
            upsertCalls.push({ table, values });
            const v = values as {
              user_id: string;
              admin_timezone_notice_default_open: boolean;
            };
            prefsRow = {
              user_id: v.user_id,
              admin_timezone_notice_default_open: v.admin_timezone_notice_default_open,
            };
            return builder;
          },
          maybeSingle: async () => {
            prefsMaybeSingleCalls += 1;
            return { data: prefsRow, error: null };
          },
          single: async () => ({ data: prefsRow, error: null }),
          then: (resolve: (v: { data: unknown; error: null }) => unknown) =>
            resolve({ data: null, error: null }),
        });
        return builder;
      },
    };

    // Pre-seed an "expanded" override so we can prove the reset removes it.
    window.localStorage.setItem(STORAGE_KEY, "true");

    installRouteHarness({
      reset: true,
      auth: { user: { id: "user-1", email: "admin@example.com" } },
      supabase,
    });

    const mod = await import("./admin");
    const { container, unmount } = render(<mod.AdminPage />);

    // Wait for the admin auth check + tabs to render.
    await waitFor(() => {
      expect(container.querySelectorAll('[role="tab"]').length).toBe(7);
    });

    // Resolve the 입금 보고 tab by inspecting DOM directly — Radix tabs
    // sometimes don't expose a stable accessible name for findByRole in
    // jsdom, but the textContent is reliable.
    const tabTrigger = Array.from(
      container.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
    ).find((el) => el.textContent?.includes("입금 보고"));
    if (!tabTrigger) throw new Error("입금 보고 탭을 찾지 못했습니다");
    fireEvent.pointerDown(tabTrigger, { button: 0 });
    fireEvent.mouseDown(tabTrigger, { button: 0 });
    fireEvent.click(tabTrigger);

    await waitFor(() => {
      expect(tabTrigger.getAttribute("data-state")).toBe("active");
    });

    // The toggle wrapper button must be present inside the active tab.
    const wrapperButton = await screen.findByRole(
      "button",
      { name: /날짜 필터 시간대 안내/ },
      { timeout: 5000 },
    );
    // The toggle starts expanded because we pre-seeded localStorage = "true".
    expect(wrapperButton.getAttribute("aria-expanded")).toBe("true");

    // The reset button is rendered only when the toggle is open. Match by
    // the button's accessible name (aria-label).
    const resetButton = await screen.findByRole(
      "button",
      { name: /기본값을 초기.*되돌리기/ },
      { timeout: 5000 },
    );

    // The expanded notice copy should be visible while open.
    expect(screen.getByText(/날짜 필터는 보고 있는 기기의 로컬 시간대/)).toBeInTheDocument();

    fireEvent.click(resetButton);

    // 1) DB write happened with default = false.
    await waitFor(() => {
      expect(upsertCalls.length).toBeGreaterThanOrEqual(1);
    });
    const lastUpsert = upsertCalls[upsertCalls.length - 1];
    expect(lastUpsert.table).toBe("user_preferences");
    expect(lastUpsert.values).toMatchObject({
      user_id: "user-1",
      admin_timezone_notice_default_open: false,
    });
    expect(prefsRow?.admin_timezone_notice_default_open).toBe(false);

    // 2) Current browser collapses immediately — the expanded copy is gone
    //    and the reset button (only rendered when open) disappears too.
    await waitFor(() => {
      expect(
        screen.queryByText(/날짜 필터는 보고 있는 기기의 로컬 시간대/),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: /기본값을 초기.*되돌리기/ }),
      ).not.toBeInTheDocument();
    });

    // 3) The localStorage override no longer forces "expanded" on the
    //    current browser — either it was removed, or it was overwritten
    //    with "false". Both outcomes produce a collapsed default on
    //    refresh. Assert the post-reset value is NOT "true".
    const stored = window.localStorage.getItem(STORAGE_KEY);
    expect(stored).not.toBe("true");

    // 4) Simulate a full page refresh: unmount, then re-mount the same
    //    AdminPage with the same supabase client (DB still says false)
    //    and the same window.localStorage. The toggle MUST re-mount in
    //    the collapsed state — proving the reset survives a refresh.
    unmount();

    // Sanity: confirm the upsert really mutated the in-memory DB row, so
    //         the second mount loads default=false from "the database".
    expect(prefsRow?.admin_timezone_notice_default_open).toBe(false);

    const { container: container2, unmount: unmount2 } = render(<mod.AdminPage />);

    // Wait for tabs to render and switch to 입금 보고 again.
    await waitFor(() => {
      expect(container2.querySelectorAll('[role="tab"]').length).toBe(7);
    });
    const tabTrigger2 = Array.from(
      container2.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
    ).find((el) => el.textContent?.includes("입금 보고"));
    if (!tabTrigger2) throw new Error("입금 보고 탭을 찾지 못했습니다 (refresh)");
    fireEvent.pointerDown(tabTrigger2, { button: 0 });
    fireEvent.mouseDown(tabTrigger2, { button: 0 });
    fireEvent.click(tabTrigger2);
    await waitFor(() => {
      expect(tabTrigger2.getAttribute("data-state")).toBe("active");
    });

    // The wrapper toggle button must mount again — but this time collapsed.
    const wrapperButton2 = await screen.findByRole(
      "button",
      { name: /날짜 필터 시간대 안내/ },
      { timeout: 5000 },
    );

    // Give the toggle's async init effect a beat to read localStorage +
    // user_preferences and settle on its initial open state.
    await waitFor(() => {
      expect(wrapperButton2.getAttribute("aria-expanded")).toBe("false");
    });

    // The expanded-only UI must NOT be present after refresh.
    expect(screen.queryByText(/날짜 필터는 보고 있는 기기의 로컬 시간대/)).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /기본값을 초기.*되돌리기/ }),
    ).not.toBeInTheDocument();
    expect(wrapperButton2.textContent).toMatch(/보기/);

    // 5) Timing-locked snapshot: from the very first moment the toggle's
    //    async init has finished (localStorage + user_preferences both
    //    consulted), aria-expanded MUST be "false". This rules out a
    //    "true → false" flicker where the toggle briefly renders expanded
    //    on refresh before settling.
    //
    //    We isolate this by remounting once more, capturing every
    //    aria-expanded value the wrapper button takes from mount through
    //    the first DB read + microtask flush, and asserting that:
    //      a) "true" never appears in that window, and
    //      b) "false" is the first non-null value observed.
    unmount2();

    const prefsCallsBefore = prefsMaybeSingleCalls;
    const { container: container3 } = render(<mod.AdminPage />);

    // Activate 입금 보고 again so the toggle mounts.
    await waitFor(() => {
      expect(container3.querySelectorAll('[role="tab"]').length).toBe(7);
    });
    const tabTrigger3 = Array.from(
      container3.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
    ).find((el) => el.textContent?.includes("입금 보고"));
    if (!tabTrigger3) throw new Error("입금 보고 탭을 찾지 못했습니다 (snapshot)");
    fireEvent.pointerDown(tabTrigger3, { button: 0 });
    fireEvent.mouseDown(tabTrigger3, { button: 0 });
    fireEvent.click(tabTrigger3);

    // Pin the observation window precisely between two boundaries:
    //   START: the wrapper button first appears in the DOM (mount)
    //   END:   the user_preferences DB read has resolved (init complete)
    //
    // We use waitFor for both boundaries so timing is driven by real
    // signals instead of a fixed sleep loop. Between START and END we
    // attach a MutationObserver to record every aria-expanded transition
    // synchronously — this captures any flicker without relying on
    // polling cadence.
    const observed: Array<string | null> = [];
    const recordIfChanged = (v: string | null) => {
      if (observed.length === 0 || observed[observed.length - 1] !== v) {
        observed.push(v);
      }
    };

    // START boundary — wait until the wrapper button mounts.
    const wrapperButton3 = await waitFor(
      () => {
        const el = container3.querySelector<HTMLButtonElement>("button[aria-expanded]");
        if (!el) throw new Error("wrapper button not yet mounted");
        return el;
      },
      { timeout: 3000 },
    );
    // Snapshot the very first value, then watch for any subsequent changes.
    recordIfChanged(wrapperButton3.getAttribute("aria-expanded"));
    const observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (m.type === "attributes" && m.attributeName === "aria-expanded") {
          recordIfChanged((m.target as HTMLElement).getAttribute("aria-expanded"));
        }
      }
    });
    observer.observe(wrapperButton3, {
      attributes: true,
      attributeFilter: ["aria-expanded"],
    });

    try {
      // END boundary — wait until the init effect has consulted the DB.
      await waitFor(
        () => {
          expect(prefsMaybeSingleCalls).toBeGreaterThan(prefsCallsBefore);
        },
        { timeout: 5000 },
      );
      // Flush any post-await React commits so a final transition (if any)
      // is captured before we stop observing.
      await waitFor(() => {
        expect(wrapperButton3.getAttribute("aria-expanded")).toBe("false");
      });
    } finally {
      // Capture final value in case MutationObserver missed a sync update,
      // then disconnect.
      recordIfChanged(wrapperButton3.getAttribute("aria-expanded"));
      observer.disconnect();
    }

    // (a) No expanded flicker — "true" never appears in the init window.
    expect(observed).not.toContain("true");
    // (b) The first observed non-null value is "false".
    const firstNonNull = observed.find((v) => v !== null);
    expect(firstNonNull).toBe("false");
    // (c) Final settled state is also "false".
    expect(wrapperButton3.getAttribute("aria-expanded")).toBe("false");
  }, 15000);
});
