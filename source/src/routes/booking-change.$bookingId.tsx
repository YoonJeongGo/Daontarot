import { depositReview } from "@/lib/deposit-review";
import { DepositReviewNotice } from "@/components/deposit-review-notice";
import { createFileRoute, Link, useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { REFUND_TIMING_NOTICE } from "@/lib/refund-notice";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Calendar as CalendarIcon,
  Clock,
  ChevronLeft,
  ChevronRight,
  Loader2,
  ArrowLeft,
  CheckCircle2,
  AlertCircle,
  History,
  CreditCard,
  X,
  RefreshCw,
} from "lucide-react";
import { SiteHeader } from "@/components/site-header";
import { SiteFooter } from "@/components/site-footer";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogFooter,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogCancel,
  AlertDialogAction,
} from "@/components/ui/alert-dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";
import { runCancelBooking } from "@/lib/cancel-booking-core";
import { toast } from "@/lib/toast-dedupe";
import {
  applyDateAvailability,
  kstParts,
  kstCalendarDay,
  isPastBookingSlot,
} from "@/lib/booking-slots";
import { useDateScheduleRules } from "@/lib/use-date-schedule-rules";
import { format } from "date-fns";
import { formatBookingDate, parseYmd } from "@/lib/format-booking-date";
import { supportDocumentReturn } from "@/lib/support-document-navigation";

// Keep the booking, selected slot and confirmation dialog in their existing tab.
// FAQ navigation reuses the public document route without exposing booking IDs.
const BOOKING_FAQ_HREF = supportDocumentReturn("/help", {
  query: "",
  page: 1,
  purpose: "booking",
});

/**
 * 수동 선택 초기화 버튼의 처리 중 상태를 보여주는 지연 시간(ms).
 * 값을 조절해 사용자에게 보여줄 로딩 시간을 변경할 수 있다.
 * 0으로 두면 즉시 초기화된다.
 */
const MANUAL_RESET_DELAY_MS = 350;

/**
 * 슬롯 조회 실패 시 오류 종류별 재시도 간격(ms).
 * 배열 길이는 재시도 횟수와 연동되며, 빈 배열이면 재시도하지 않는다.
 */
const SLOTS_RETRY_DELAYS_MS = {
  network: [400, 800, 1600],
  server: [1000, 2500],
  parse: [500],
  client: [] as number[],
} as const;

/**
 * 예약 취소 후 백그라운드에서 예약 정보를 재조회하는 지연 시간(ms).
 * 서버 반영/이메일 트리거 지연을 보정하기 위한 폴링 시점들이다.
 */
const POST_CANCEL_RELOAD_DELAYS_MS = [1500, 4000, 8000];

export const Route = createFileRoute("/booking-change/$bookingId")({
  head: () => ({
    meta: [
      { title: "상담시간 변경 — 다온신타로" },
      {
        name: "description",
        content: "예약하신 상담 일정을 원하는 시간으로 변경 요청하세요.",
      },
    ],
  }),
  validateSearch: (search: Record<string, unknown>): { tab?: "change" | "history" } => ({
    // 알 수 없는 값이 들어오면 안전하게 'change' 탭으로 폴백한다.
    tab: search.tab === "history" ? "history" : "change",
  }),
  component: BookingChangePage,
});

type Booking = {
  is_instant?: boolean;
  id: string;
  user_id: string;
  tarotist_id: string;
  booking_date: string;
  booking_time: string;
  status: "pending_payment" | "confirmed" | "completed" | "cancelled";
  payment_route?: string;
  confirmation_basis?: string;
  deposit_reported_at?: string | null;
  deposit_flagged_at?: string | null;
  paid_at: string | null;
  payment_method?: string | null;
  depositor_name?: string | null;
  price?: number | null;
  party_size?: number | null;
  duration_min?: number | null;
  pending_reschedule_date: string | null;
  pending_reschedule_time: string | null;
  reschedule_status: "pending" | "approved" | "rejected" | null;
  tarotists: { name: string; title: string } | null;
};

type Availability = {
  day_of_week: number;
  start_time: string;
  end_time: string;
  slot_duration_min: number;
};

const normTime = (t: string) => {
  if (!t) return "";
  const hhmm = t.slice(0, 5);
  return hhmm.indexOf(":") === 1 ? `0${hhmm}` : hhmm;
};

// 결제 상태 라벨 (토스트 메시지 일관성용)
const paymentStatusLabel = (b: Booking): string => {
  const pending = depositReview(b);
  if (pending) return pending;
  if (b.status === "confirmed") return "결제 완료";
  if (b.status === "completed") return "상담 완료";
  if (b.status === "cancelled") return "취소됨";
  return b.paid_at ? "입금 확인 중" : "입금 대기";
};

// 결제일(paid_at)이 없을 때 상태별로 보여줄 안내 문구를 한 곳에서 관리한다.
const paymentGuidanceMessage = (b: Pick<Booking, "status" | "paid_at">): string => {
  if (b.paid_at) return "";
  const map: Record<string, string> = {
    cancelled: "예약이 취소되어 결제가 진행되지 않았습니다",
    pending_payment:
      "입금 후 입금자명을 등록해주세요. 운영자가 입금 내역을 확인하면 예약이 확정됩니다",
    confirmed: "결제 완료 시각 정보가 아직 동기화되지 않았습니다",
    completed: "결제 완료 시각 정보가 아직 동기화되지 않았습니다",
  };
  return map[b.status] ?? "결제 진행 전입니다";
};

// 자동 재조회로 결제 관련 상태가 바뀐 경우에만 토스트로 알린다.
const notifyPaymentStatusChange = (prev: Booking, next: Booking) => {
  const prevLabel = paymentStatusLabel(prev);
  const nextLabel = paymentStatusLabel(next);
  const statusChanged = prevLabel !== nextLabel;
  const paidNow = !prev.paid_at && !!next.paid_at;
  if (!statusChanged && !paidNow) return;
  const description =
    next.paid_at && next.paid_at !== prev.paid_at
      ? `결제일시: ${new Date(next.paid_at).toLocaleString("ko-KR", {
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
        })}`
      : `이전: ${prevLabel}`;
  if (next.status === "confirmed" || next.status === "completed") {
    toast.success(`결제 상태가 '${nextLabel}'(으)로 업데이트되었습니다`, {
      description,
    });
  } else if (next.status === "cancelled") {
    toast.error(`결제 상태가 '${nextLabel}'(으)로 변경되었습니다`, {
      description,
    });
  } else {
    toast(`결제 상태: ${nextLabel}`, { description });
  }
};

// 변경 승인(reschedule) 상태가 pending → approved/rejected 로 전환된 경우
// 사용자에게 토스트로 알린다. 화면의 안내 문구는 booking 상태가 갱신되며
// 자동으로 다시 렌더되어 최신 값으로 반영된다.
const notifyRescheduleStatusChange = (prev: Booking, next: Booking) => {
  const wasPending = prev.reschedule_status === "pending";
  const changed = prev.reschedule_status !== next.reschedule_status;
  if (!wasPending || !changed) return;
  if (next.reschedule_status === "approved") {
    const dateLabel = next.booking_date ? formatBookingDate(next.booking_date) : "";
    const timeLabel = (next.booking_time ?? "").slice(0, 5);
    toast.success("변경 승인 요청이 승인되었습니다", {
      description:
        dateLabel && timeLabel
          ? `새 예약 일시: ${dateLabel} · ${timeLabel}`
          : "새 예약 시간이 반영되었습니다.",
    });
  } else if (next.reschedule_status === "rejected") {
    toast.error("변경 승인 요청이 반려되었습니다", {
      description: "다른 시간으로 다시 요청해 주세요.",
    });
  }
};

function BookingChangePage() {
  const { bookingId } = useParams({ from: "/booking-change/$bookingId" });
  const { user } = useAuth();
  // Clear only the obsolete account/booking view, never stored records. Token
  // refreshes and ordinary renders keep the same key, draft and DOM/scroll.
  return <BookingChangeContent key={`${user?.id ?? "anonymous"}:${bookingId}`} />;
}

function BookingChangeContent() {
  const { bookingId } = useParams({ from: "/booking-change/$bookingId" });
  const search = useSearch({ from: "/booking-change/$bookingId" });
  const activeTab: "change" | "history" = search.tab === "history" ? "history" : "change";
  const { user, loading: authLoading } = useAuth();
  const navigate = useNavigate();
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);

  const [booking, setBooking] = useState<Booking | null>(null);
  const [loading, setLoading] = useState(true);
  const [availability, setAvailability] = useState<Availability[]>([]);
  const [bookedTimes, setBookedTimes] = useState<string[]>([]);
  const [loadingSlots, setLoadingSlots] = useState(false);
  // 서버가 계산한 가용 시간 슬롯(과거/예약됨/가용 여부 포함). UI 검증의 단일 진실 소스로 사용.
  type ServerSlot = { time: string; available: boolean; past: boolean; booked: boolean };
  const [serverSlots, setServerSlots] = useState<ServerSlot[] | null>(null);
  // 서버 가용시간 API 호출 실패 → RPC 폴백 사용 여부. 사용자에게 안내 표시용.
  const [slotsFallback, setSlotsFallback] = useState(false);
  // 가용시간 API 실패 사유. 네트워크/서버 오류 유형에 따라 다른 안내 표시.
  type SlotsError = {
    kind: "network" | "server" | "client" | "parse";
    status?: number;
    message: string;
  };
  const [slotsError, setSlotsError] = useState<SlotsError | null>(null);
  // 자동 재시도 진행 상태(현재 시도/총 시도). UI 안내용.
  const [retryInfo, setRetryInfo] = useState<{
    attempt: number;
    max: number;
    nextRetryAt: number | null;
  } | null>(null);
  // 다음 재시도까지 남은 초(현재 시각 기준). nextRetryAt이 있을 때만 갱신된다.
  const [retryCountdown, setRetryCountdown] = useState<number>(0);
  // 브라우저 온라인 상태. 오프라인이면 자동 재시도를 즉시 중단하고,
  // 다시 온라인이 되면 자동으로 슬롯 조회를 재개한다.
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator === "undefined" ? true : navigator.onLine,
  );
  // 사용자가 오프라인 고정 배너를 수동으로 닫았는지 여부.
  // 다시 온라인이 되었다가 또 오프라인이 되면 자동으로 다시 노출된다.
  const [offlineBannerDismissed, setOfflineBannerDismissed] = useState(false);

  // 오프라인 배너 닫기 버튼 ref + 배너 노출 직전의 포커스 백업.
  // 배너가 열리면 닫기 버튼으로 포커스를 옮기고, 닫히면 원래 포커스로 복원한다.
  const offlineCloseButtonRef = useRef<HTMLButtonElement | null>(null);
  const offlinePreviousFocusRef = useRef<HTMLElement | null>(null);

  // 오프라인 고정 배너가 열려 있을 때 ESC 키로 닫을 수 있게 한다.
  useEffect(() => {
    if (isOnline || offlineBannerDismissed) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOfflineBannerDismissed(true);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOnline, offlineBannerDismissed]);

  // 배너가 보이는 동안에만 포커스를 닫기 버튼으로 옮기고,
  // 배너가 사라질 때 원래 포커스 위치로 복원한다.
  const offlineBannerVisible = !isOnline && !offlineBannerDismissed;
  // 부드러운 enter/exit 애니메이션을 위해 실제 DOM 마운트 여부와
  // 표시 상태를 분리한다. 표시가 false로 바뀌어도 exit 애니메이션이
  // 끝날 때까지 mounted=true로 두고, 그 후에 unmount 한다.
  const ANIM_MS = 250;
  const [offlineBannerMounted, setOfflineBannerMounted] = useState(offlineBannerVisible);
  const [offlineBannerShown, setOfflineBannerShown] = useState(offlineBannerVisible);
  useEffect(() => {
    if (offlineBannerVisible) {
      setOfflineBannerMounted(true);
      // 다음 프레임에 shown=true 로 전환해 enter 트랜지션을 트리거.
      const raf = window.requestAnimationFrame(() => setOfflineBannerShown(true));
      return () => window.cancelAnimationFrame(raf);
    }
    // 숨김으로 전환: 먼저 shown=false → 트랜지션 종료 후 unmount.
    setOfflineBannerShown(false);
    const id = window.setTimeout(() => setOfflineBannerMounted(false), ANIM_MS);
    return () => window.clearTimeout(id);
  }, [offlineBannerVisible]);

  // 빠른 토글에도 일관되게 동작하도록 타이머를 ref로 관리하고,
  // previousFocus는 "닫혀 있다가 열릴 때"에만 저장한다.
  // 진행 중이던 enter/exit 포커스 작업은 항상 취소한 뒤 새로 시작한다.
  const focusEnterTimerRef = useRef<number | null>(null);
  const focusRestoreTimerRef = useRef<number | null>(null);
  // 비동기 콜백에서 최신 visible 상태를 참조하기 위한 ref. (effect보다 먼저 선언)
  const offlineBannerVisibleRef = useRef(offlineBannerVisible);
  useEffect(() => {
    offlineBannerVisibleRef.current = offlineBannerVisible;
  }, [offlineBannerVisible]);
  useEffect(() => {
    const clearTimers = () => {
      if (focusEnterTimerRef.current !== null) {
        window.clearTimeout(focusEnterTimerRef.current);
        focusEnterTimerRef.current = null;
      }
      if (focusRestoreTimerRef.current !== null) {
        window.clearTimeout(focusRestoreTimerRef.current);
        focusRestoreTimerRef.current = null;
      }
    };

    if (offlineBannerVisible) {
      // 진행 중이던 복원 작업이 있다면 취소(아직 복원 안 됨 = previousFocus 유지).
      clearTimers();
      // previousFocus는 "이전에 저장된 값이 없을 때"에만 새로 저장.
      // (배너가 빠르게 hide→show 토글되어 복원이 아직 안 끝났다면 원래 값을 보존)
      if (offlinePreviousFocusRef.current === null && typeof document !== "undefined") {
        const active = document.activeElement;
        // 배너 자체(닫기 버튼)에 포커스가 있던 상태를 백업하지 않도록 보호.
        if (
          active instanceof HTMLElement &&
          active !== offlineCloseButtonRef.current &&
          active !== document.body
        ) {
          offlinePreviousFocusRef.current = active;
        }
      }
      focusEnterTimerRef.current = window.setTimeout(() => {
        focusEnterTimerRef.current = null;
        offlineCloseButtonRef.current?.focus();
      }, ANIM_MS);
      return clearTimers;
    }

    // 숨김 전환: enter 작업은 즉시 취소.
    clearTimers();
    const prev = offlinePreviousFocusRef.current;
    if (prev && typeof prev.focus === "function") {
      focusRestoreTimerRef.current = window.setTimeout(() => {
        focusRestoreTimerRef.current = null;
        // 복원 시점에 다시 배너가 열렸다면(visible=true 재진입), 복원하지 않는다.
        if (offlineBannerVisibleRef.current) return;
        if (document.contains(prev)) prev.focus();
        offlinePreviousFocusRef.current = null;
      }, ANIM_MS);
    } else {
      offlinePreviousFocusRef.current = null;
    }
    return clearTimers;
  }, [offlineBannerVisible]);

  const [weekOffset, setWeekOffset] = useState(0);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [selectedTime, setSelectedTime] = useState<string | null>(null);
  // 사용자가 시간 슬롯을 직접 클릭해 선택했는지 여부.
  // true이면 날짜 변경 후에도 같은 시간을 우선 유지하려고 시도한다.
  const [timeManuallySelected, setTimeManuallySelected] = useState(false);
  // 수동 선택 초기화 버튼 처리 중 상태 (스피너 + 비활성)
  const [resettingManual, setResettingManual] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  // submit() 동시 호출(연타/이중 클릭) 차단용 동기 가드.
  // setSubmitting 은 다음 렌더에서야 disabled 가 반영되므로,
  // 같은 틱에 들어온 추가 호출은 ref 로 즉시 막아야 한다.
  const submittingRef = useRef(false);
  // 예약 변경/취소 확인 모달 상태와 정책 동의 여부
  const [confirmChangeOpen, setConfirmChangeOpen] = useState(false);
  const [confirmCancelOpen, setConfirmCancelOpen] = useState(false);
  const [agreeChange, setAgreeChange] = useState(false);
  const [agreeCancel, setAgreeCancel] = useState(false);
  // 시간 슬롯 UI: 예약 불가(과거/이미 예약됨) 슬롯을 숨길지 여부.
  const [hideUnavailableSlots, setHideUnavailableSlots] = useState(true);
  // 취소 직후 화면에서 자동으로 최신 예약 정보를 다시 불러오기 위한 트리거
  const [cancelledAt, setCancelledAt] = useState<number | null>(null);
  // 자동 재조회(폴링) 진행 중 표시 — 화면 깜빡임 없이 작은 갱신 배지를 보여주기 위함
  const [refreshing, setRefreshing] = useState(false);

  // 인증 확인
  useEffect(() => {
    if (!authLoading && !user)
      navigate({
        to: "/login",
        search: { redirectTo: window.location.pathname + window.location.search },
      });
  }, [authLoading, user, navigate]);

  // 예약 로드 (취소 등 상태 변경 후 재호출 가능하도록 함수 분리)
  const reloadBooking = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (!user || !active.current) return null;
      if (opts?.silent) setRefreshing(true);
      const { data, error } = await supabase
        .from("bookings")
        .select(
          "id, is_instant, user_id, tarotist_id, booking_date, booking_time, status, paid_at, payment_route, confirmation_basis, deposit_reported_at, deposit_flagged_at, payment_method, depositor_name, price, party_size, duration_min, pending_reschedule_date, pending_reschedule_time, reschedule_status, tarotists ( name, title )",
        )
        .eq("id", bookingId)
        .maybeSingle();
      if (!active.current) return null;
      if (error || !data) {
        if (!opts?.silent) {
          toast.error("예약을 찾을 수 없습니다");
          navigate({ to: "/mypage" });
        }
        if (opts?.silent) setRefreshing(false);
        return null;
      }
      if (data.user_id !== user.id) {
        if (!opts?.silent) {
          toast.error("이 예약에 접근할 수 없습니다");
          navigate({ to: "/mypage" });
        }
        if (opts?.silent) setRefreshing(false);
        return null;
      }
      const next = data as Booking;
      // 자동 재조회로 결제 상태가 바뀐 경우 토스트로 안내한다.
      if (opts?.silent) {
        setBooking((prev) => {
          if (prev) {
            notifyPaymentStatusChange(prev, next);
            notifyRescheduleStatusChange(prev, next);
          }
          return next;
        });
      } else {
        setBooking(next);
      }
      setLoading(false);
      if (opts?.silent) setRefreshing(false);
      return next;
    },
    [user, bookingId, navigate],
  );

  useEffect(() => {
    if (!user) return;
    reloadBooking();
  }, [user, reloadBooking]);

  // pending 상태인 동안 주기적으로 booking 자동 재조회 → 승인/반려 즉시 반영
  useEffect(() => {
    if (!user) return;
    if (booking?.reschedule_status !== "pending") return;

    let cancelled = false;
    const POLL_MS = 10000;

    const tick = () => {
      if (cancelled) return;
      if (typeof document !== "undefined" && document.hidden) return;
      void reloadBooking({ silent: true });
    };

    const intervalId = window.setInterval(tick, POLL_MS);
    const onVisibility = () => {
      if (typeof document !== "undefined" && !document.hidden) tick();
    };
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [user, booking?.reschedule_status, reloadBooking]);

  // 가용시간 로드
  useEffect(() => {
    if (!booking) return;
    const fetchAvailability = async () => {
      const { data, error } = await supabase
        .from("tarotist_availability")
        .select("day_of_week, start_time, end_time, slot_duration_min")
        .eq("tarotist_id", booking.tarotist_id)
        .eq("is_active", true);
      if (!active.current) return;
      if (error) {
        toast.error("가용시간을 불러오지 못했어요");
      } else {
        setAvailability((data ?? []) as Availability[]);
      }
    };
    fetchAvailability();
  }, [booking]);

  // 가용 시간 API를 한 번 시도. 성공 시 slots 반환, 실패 시 분류된 에러 반환.
  const attemptFetchSlots = async (
    tarotistId: string,
    date: string,
  ): Promise<{ ok: true; slots: ServerSlot[] } | { ok: false; error: SlotsError }> => {
    try {
      const res = await fetch(
        `/api/public/available-slots?tarotist_id=${encodeURIComponent(
          tarotistId,
        )}&date=${encodeURIComponent(date)}&duration=${booking?.duration_min ?? 30}`,
      );
      if (res.ok) {
        const json = (await res.json()) as { slots?: ServerSlot[] };
        return { ok: true, slots: json.slots ?? [] };
      }
      let detail = "";
      try {
        const j = (await res.clone().json()) as { error?: string };
        detail = j?.error ?? "";
      } catch {
        try {
          detail = (await res.text()).slice(0, 140);
        } catch {
          /* ignore */
        }
      }
      return {
        ok: false,
        error: {
          kind: res.status >= 500 ? "server" : "client",
          status: res.status,
          message: detail || `요청이 실패했습니다 (HTTP ${res.status}).`,
        },
      };
    } catch (e) {
      return {
        ok: false,
        error: {
          kind: "network",
          message:
            e instanceof Error && e.message ? e.message : "네트워크 연결을 확인할 수 없습니다.",
        },
      };
    }
  };

  // 오류 종류별 재시도 정책: 네트워크는 자주, 서버는 천천히, 클라이언트는 재시도 없음.
  const retryPolicyFor = (kind: SlotsError["kind"]): { max: number; delays: number[] } => {
    const delays = [...(SLOTS_RETRY_DELAYS_MS[kind] ?? SLOTS_RETRY_DELAYS_MS.client)];
    return { max: delays.length + 1, delays };
  };

  const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

  // 오프라인 전환 시 즉시 깨어날 수 있는 대기 함수.
  // 지정 시간이 지나거나 navigator.onLine이 false가 되면 먼저 resolve된다.
  const sleepOrUntilOffline = (ms: number) =>
    new Promise<"timeout" | "offline">((resolve) => {
      if (typeof navigator !== "undefined" && !navigator.onLine) {
        resolve("offline");
        return;
      }
      const timer = window.setTimeout(() => {
        window.removeEventListener("offline", onOffline);
        resolve("timeout");
      }, ms);
      const onOffline = () => {
        window.clearTimeout(timer);
        window.removeEventListener("offline", onOffline);
        resolve("offline");
      };
      window.addEventListener("offline", onOffline, { once: true });
    });

  // 날짜 선택 시 슬롯 조회 + 오류별 자동 재시도
  const fetchSlots = async () => {
    if (!booking || !selectedDate) return;
    setLoadingSlots(true);
    setSlotsFallback(false);
    setSlotsError(null);
    setRetryInfo(null);

    // 시작 시점부터 오프라인이면 자동 재시도를 즉시 중단하고
    // 사용자에게 오프라인 상태를 표시한다(online 이벤트 발생 시 자동 재개).
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      setLoadingSlots(false);
      setServerSlots(null);
      setSlotsFallback(false);
      setSlotsError({
        kind: "network",
        message: "오프라인 상태입니다. 연결이 복구되면 자동으로 다시 시도합니다.",
      });
      return;
    }

    let lastError: SlotsError | null = null;
    // 첫 시도
    let attempt = 1;
    let result = await attemptFetchSlots(booking.tarotist_id, selectedDate);
    if (!active.current) return;
    if (result.ok) {
      setServerSlots(result.slots);
      setBookedTimes(result.slots.filter((s) => s.booked).map((s) => s.time));
      setLoadingSlots(false);
      setRetryInfo(null);
      return;
    }
    lastError = result.error;
    const policy = retryPolicyFor(lastError.kind);
    // 같은 류의 오류로 정해진 횟수만큼 자동 재시도
    while (attempt < policy.max) {
      const delay = policy.delays[attempt - 1] ?? policy.delays[policy.delays.length - 1] ?? 500;
      setRetryInfo({
        attempt: attempt + 1,
        max: policy.max,
        nextRetryAt: Date.now() + delay,
      });
      setSlotsError(lastError);
      const wakeReason = await sleepOrUntilOffline(delay);
      if (!active.current) return;
      // 대기 도중 오프라인이 되면 자동 재시도를 중단하고
      // online 이벤트가 fetchSlots를 다시 트리거하도록 한다.
      if (wakeReason === "offline") {
        setLoadingSlots(false);
        setRetryInfo(null);
        setSlotsError({
          kind: "network",
          message: "오프라인 상태입니다. 연결이 복구되면 자동으로 다시 시도합니다.",
        });
        return;
      }
      attempt += 1;
      result = await attemptFetchSlots(booking.tarotist_id, selectedDate);
      if (!active.current) return;
      if (result.ok) {
        setServerSlots(result.slots);
        setBookedTimes(result.slots.filter((s) => s.booked).map((s) => s.time));
        setLoadingSlots(false);
        setRetryInfo(null);
        setSlotsError(null);
        setSlotsFallback(false);
        return;
      }
      lastError = result.error;
      // 오류 종류가 바뀌면 정책도 갱신
      const nextPolicy = retryPolicyFor(lastError.kind);
      if (nextPolicy.max > policy.max) policy.max = nextPolicy.max;
    }

    // 최종 실패 → 폴백
    setRetryInfo(null);
    setServerSlots(null);
    setSlotsFallback(true);
    setSlotsError(lastError);
    const params = {
      _tarotist_id: booking.tarotist_id,
      _booking_date: selectedDate,
      // The fallback must also resolve to one PostgREST overload.
      _time_from: null,
      _time_to: null,
    };
    const { data, error } = await supabase.rpc("get_booked_slots", params);
    if (!active.current) return;
    setLoadingSlots(false);
    if (error) setBookedTimes([]);
    else
      setBookedTimes(
        ((data ?? []) as Array<{ booking_time: string }>).map((r) => normTime(r.booking_time)),
      );
  };

  useEffect(() => {
    if (!booking || !selectedDate) {
      setBookedTimes([]);
      setServerSlots(null);
      setSlotsFallback(false);
      setSlotsError(null);
      setRetryInfo(null);
      return;
    }
    fetchSlots();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [booking, selectedDate]);

  // 다음 자동 재시도까지 남은 초를 1초 간격으로 갱신한다.
  useEffect(() => {
    const target = retryInfo?.nextRetryAt;
    if (!target) {
      setRetryCountdown(0);
      return;
    }
    const tick = () => {
      const remainingMs = target - Date.now();
      setRetryCountdown(Math.max(0, Math.ceil(remainingMs / 1000)));
    };
    tick();
    const id = window.setInterval(tick, 250);
    return () => window.clearInterval(id);
  }, [retryInfo?.nextRetryAt]);

  // 브라우저 온라인/오프라인 상태를 추적하고,
  // 다시 온라인이 되면 슬롯 조회를 자동 재개한다.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleOnline = () => {
      setIsOnline(true);
      // 다음 오프라인 발생 시 배너가 다시 표시되도록 닫힘 상태 초기화.
      setOfflineBannerDismissed(false);
      // 오프라인으로 인해 중단된 상태라면 다시 시도한다.
      if (booking && selectedDate) {
        void fetchSlots();
      }
    };
    const handleOffline = () => setIsOnline(false);
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [booking, selectedDate]);

  // 한국 표준시(KST, UTC+9) 기준으로 날짜/시간 계산을 통일한다.
  // 사용자의 로컬 타임존과 무관하게 항상 동일한 결과를 보장하기 위함.
  const today = kstCalendarDay();
  const dateSchedule = useDateScheduleRules(booking?.tarotist_id, selectedDate, weekOffset);
  const days = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(today);
    d.setDate(d.getDate() + weekOffset * 7 + i);
    return d;
  });
  const dayNames = ["일", "월", "화", "수", "목", "금", "토"];

  // 오늘 (KST 기준 YYYY-MM-DD)
  const todayKey = kstParts().dateKey;
  const isPastDate = (key: string) => key < todayKey;
  // 선택된 날짜가 오늘(KST)일 때, 현재 시각(KST)보다 이전 슬롯은 과거로 판정
  const isPastSlot = isPastBookingSlot;

  const daySlots: string[] = (() => {
    if (!selectedDate || dateSchedule.loading || dateSchedule.error) return [];
    const dow = new Date(selectedDate + "T00:00:00").getDay();
    return applyDateAvailability(
      availability,
      dateSchedule.rules.filter((rule) => rule.schedule_date === selectedDate),
      dow,
      booking?.duration_min ?? 30,
    );
  })();

  // 특정 날짜에 가용 시간(예약 가능한 슬롯)이 하나라도 있는지 판별.
  // 영업 자체가 없는 요일(예: 휴무일)을 달력에서 비활성화하기 위함.
  const hasAvailabilityOnDay = (dateKey: string): boolean => {
    const dow = new Date(dateKey + "T00:00:00").getDay();
    return (
      !dateSchedule.loading &&
      !dateSchedule.error &&
      applyDateAvailability(
        availability,
        dateSchedule.rules.filter((rule) => rule.schedule_date === dateKey),
        dow,
        booking?.duration_min ?? 30,
      ).length > 0
    );
  };

  // 날짜가 바뀌거나 슬롯/예약 정보가 갱신되면 시간 선택을 정리한다.
  // - 사용자가 직접 고른 시간(timeManuallySelected)은 가능한 한 유지한다.
  //   날짜가 바뀌어도 같은 시간이 새 날짜에 존재하고 선택 가능하면 그대로 둔다.
  // - 선택값이 더 이상 유효하지 않으면 첫 가용 슬롯으로 폴백하고
  //   수동 선택 플래그를 해제한다(이후 자동 갱신 흐름으로 복귀).
  useEffect(() => {
    if (!booking || !selectedDate || loadingSlots) return;
    if (daySlots.length === 0) return;
    const isSelectable = (t: string) => {
      const isOwn = selectedDate === booking.booking_date && t === normTime(booking.booking_time);
      const isBooked = !isOwn && bookedTimes.includes(t);
      const past = isPastSlot(selectedDate, t);
      return !isBooked && !past;
    };
    if (selectedTime && daySlots.includes(selectedTime) && isSelectable(selectedTime)) {
      return;
    }
    const firstAvailable = daySlots.find(isSelectable) ?? null;
    setSelectedTime(firstAvailable);
    setTimeManuallySelected(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    booking,
    selectedDate,
    bookedTimes,
    loadingSlots,
    availability,
    dateSchedule.loading,
    dateSchedule.error,
    dateSchedule.rules,
  ]);

  const formatDate = (d: string) => formatBookingDate(d);

  const canChange =
    booking && (booking.status === "pending_payment" || booking.status === "confirmed");

  // 결제가 완료된(confirmed) 예약은 관리자 승인이 필요한 변경 요청으로 처리합니다.
  const requiresApproval = booking?.status === "confirmed";
  const hasPendingRequest = !!booking && booking.reschedule_status === "pending";

  const submit = async () => {
    if (!booking || !selectedDate || !selectedTime) return;
    // 동시 호출 방지: setSubmitting 의 React 렌더 갱신 전에 들어온
    // 추가 호출(연타/이중 클릭/이벤트 큐)을 동기 ref 로 즉시 차단한다.
    if (submittingRef.current) return;
    submittingRef.current = true;
    // 캘린더 구조상 selectedDate 는 항상 YYYY-MM-DD 이지만, 외부에서 주입된
    // 값(쿼리 파라미터·복원된 상태 등)이 달력에 존재하지 않는 날짜(예:
    // 2099-02-30, 2100-02-29)일 수 있다. 저장하면 DB·이메일·결제 섹션이
    // 일관되게 망가지므로 여기서 한 번 더 차단한다.
    if (!parseYmd(selectedDate)) {
      toast.error("유효하지 않은 예약 날짜입니다", {
        description: "달력에서 날짜를 다시 선택해 주세요.",
      });
      submittingRef.current = false;
      return;
    }
    // 과거 날짜/시간 선택 차단 (방어적 검증)
    if (isPastDate(selectedDate) || isPastSlot(selectedDate, selectedTime)) {
      toast.error("지난 시간은 선택할 수 없습니다");
      submittingRef.current = false;
      return;
    }
    // 가용시간 외 슬롯 차단
    if (!daySlots.includes(selectedTime)) {
      toast.error("선택할 수 없는 시간입니다");
      submittingRef.current = false;
      return;
    }
    // 이미 예약된 슬롯 차단(본인 기존 시간 제외)
    const isOwnSlot =
      selectedDate === booking.booking_date && selectedTime === normTime(booking.booking_time);
    if (!isOwnSlot && bookedTimes.includes(selectedTime)) {
      toast.error("이미 예약된 시간입니다");
      submittingRef.current = false;
      return;
    }
    // 동일 시간이면 무시
    if (selectedDate === booking.booking_date && selectedTime === normTime(booking.booking_time)) {
      toast.error("기존 예약과 동일한 시간입니다");
      submittingRef.current = false;
      return;
    }
    // 멱등성: 동일한 bookingId 에 대해 이미 같은 pending 변경 요청이 존재하면
    // 서버 update 호출을 생략한다(중복 변경 승인 요청 방지). 사용자에게는 동일한
    // 성공 흐름(토스트 + /mypage 이동)을 제공한다.
    if (
      requiresApproval &&
      booking.reschedule_status === "pending" &&
      booking.pending_reschedule_date === selectedDate &&
      normTime(booking.pending_reschedule_time ?? "") === selectedTime
    ) {
      const pendingDateLabel = formatDate(booking.pending_reschedule_date as string);
      const pendingTimeLabel = (booking.pending_reschedule_time ?? "").slice(0, 5);
      toast.success("이미 동일한 변경 승인 요청이 접수되어 있어 추가로 생성하지 않았습니다.", {
        description: `현재 상태: 승인 대기 중 · 변경 예정 일시: ${pendingDateLabel} · ${pendingTimeLabel}. 관리자 확인을 기다려 주세요.`,
      });
      submittingRef.current = false;
      navigate({ to: "/mypage" });
      return;
    }
    setSubmitting(true);
    // 예약 총액은 1인/30분 단가와 다르다. 기존 DB 가격 계산과 같은
    // 인원·시간 기준으로 비교하되, 시간 변경으로 결제 기록을 덮어쓰지 않는다.
    let quotedTotal: number | null = null;
    try {
      const { data: tData } = await supabase
        .from("tarotists")
        .select("price_30min")
        .eq("id", booking.tarotist_id)
        .maybeSingle();
      const rawPrice = (tData as { price_30min?: unknown } | null)?.price_30min;
      if (typeof rawPrice === "number" && rawPrice > 0) {
        const durationUnits = Math.max(1, Math.floor((booking.duration_min ?? 30) / 30));
        const partySize = Math.max(1, booking.party_size ?? 1);
        quotedTotal = rawPrice * durationUnits * partySize;
      }
    } catch {
      // 상담사 가격 조회 실패는 치명적이지 않다. 기존 흐름으로 진행.
    }
    if (!active.current) return;
    const currentPrice = typeof booking.price === "number" ? booking.price : null;
    if (quotedTotal !== null && currentPrice !== null && quotedTotal !== currentPrice) {
      // 차액 입금·환불 정책은 미확정이다. 기존 입금/확정/변경요청을 보존하고
      // 운영자 확인 전에는 새 시간이나 금액을 자동 적용하지 않는다.
      setSubmitting(false);
      submittingRef.current = false;
      toast.error(
        "현재 요금이 예약 금액과 달라 자동 변경할 수 없어요. 기존 결제 내역은 유지되며, 운영자에게 문의해 주세요.",
      );
      return;
    }

    const updatePayload: Record<string, unknown> = requiresApproval
      ? {
          // 결제 완료된 예약은 관리자 승인 대기 상태로 변경 요청만 저장
          pending_reschedule_date: selectedDate,
          pending_reschedule_time: selectedTime,
          reschedule_requested_at: new Date().toISOString(),
          reschedule_status: "pending" as const,
        }
      : {
          // 결제 전 예약은 즉시 반영
          booking_date: selectedDate,
          booking_time: selectedTime,
        };
    const { error } = await supabase
      .from("bookings")
      .update(updatePayload as never)
      .eq("id", booking.id);
    if (!active.current) return;
    setSubmitting(false);
    submittingRef.current = false;
    if (error) {
      // 서버(DB 트리거/유니크 인덱스)가 슬롯 중복·과거 시간을 최종 검증한다.
      const msg = error.message ?? "";
      if (msg.includes("no longer available") || msg.includes("bookings_unique_active_slot")) {
        toast.error("방금 다른 분이 예약한 시간이에요. 다른 시간을 선택해주세요.");
      } else if (msg.includes("in the past")) {
        toast.error("지난 시간으로는 변경할 수 없어요");
      } else {
        toast.error("변경에 실패했어요");
      }
      return;
    }
    toast.success(
      requiresApproval
        ? "변경 요청이 접수되었습니다. 관리자 확인 후 반영됩니다."
        : "상담시간이 변경되었습니다",
    );
    navigate({ to: "/mypage" });
  };

  const cancelRequest = async () => {
    if (!booking) return;
    setSubmitting(true);
    const { error } = await supabase
      .from("bookings")
      .update({
        pending_reschedule_date: null,
        pending_reschedule_time: null,
        reschedule_requested_at: null,
        reschedule_status: null,
      })
      .eq("id", booking.id);
    if (!active.current) return;
    setSubmitting(false);
    if (error) {
      toast.error("요청 취소에 실패했어요");
      return;
    }
    toast.success("변경 요청이 취소되었습니다");
    navigate({ to: "/mypage" });
  };

  // 예약 자체를 취소(상태를 cancelled로 변경)한다. 정책 동의 후 실행.
  const cancelBooking = async () => {
    if (!booking) return;
    setSubmitting(true);
    try {
      await runCancelBooking({ supabase, userId: user!.id }, { bookingId: booking.id });
      if (!active.current) return;
      toast.success("예약이 취소되었습니다");
      // 현재 화면의 예약 정보를 즉시 갱신하고, 일정 시간 동안
      // 자동으로 한 번 더 다시 불러와 최신 취소 상태가 보이도록 한다.
      await reloadBooking({ silent: true });
      if (!active.current) return;
      setConfirmCancelOpen(false);
      setAgreeCancel(false);
      setCancelledAt(Date.now());
    } catch (e) {
      if (!active.current) return;
      // 네트워크 단절 등 예외 상황에서도 UI가 멈추지 않도록 처리한다.
      const message = e instanceof Error ? e.message : String(e);
      toast.error("예약 취소 중 오류가 발생했어요", {
        description: message || "잠시 후 다시 시도해 주세요.",
      });
    } finally {
      // 어떤 경로로 종료되든 로딩 상태를 반드시 해제한다.
      setSubmitting(false);
    }
  };

  // 취소 후 일정 시간 동안 백그라운드에서 자동으로 예약 정보를 재조회한다.
  // (서버 반영 지연/이메일 트리거 등으로 상태가 약간 늦게 바뀌는 경우 대비)
  useEffect(() => {
    if (!cancelledAt) return;
    const timers = POST_CANCEL_RELOAD_DELAYS_MS.map((ms) =>
      setTimeout(() => {
        void reloadBooking({ silent: true });
      }, ms),
    );
    return () => {
      timers.forEach((t) => clearTimeout(t));
    };
  }, [cancelledAt, reloadBooking]);

  if (authLoading || loading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-gold" />
      </div>
    );
  }

  if (!booking) return null;
  if (depositReview(booking))
    return (
      <div>
        <SiteHeader />
        <main className="container mx-auto max-w-xl space-y-4 px-4 py-8">
          <h1 className="text-xl font-semibold">입금 확인 중에는 예약을 변경할 수 없어요</h1>
          <DepositReviewNotice flagged={!!booking.deposit_flagged_at} />
          <Button variant="outline" asChild>
            <Link to="/mypage">내 예약 보기</Link>
          </Button>
        </main>
      </div>
    );
  if (booking.is_instant)
    return (
      <div>
        <SiteHeader />
        <main className="container mx-auto space-y-4 px-4 py-8">
          <h1>실시간 상담은 예약 시간을 바꿀 수 없어요.</h1>
          <Button asChild>
            <Link to="/instant">신청 현황 보기</Link>
          </Button>
        </main>
      </div>
    );

  return (
    <div className="min-h-screen flex flex-col">
      {offlineBannerMounted && (
        <div
          role="status"
          aria-live="assertive"
          className={`fixed top-0 inset-x-0 z-50 bg-destructive text-destructive-foreground shadow-md transform-gpu transition-all duration-[250ms] ease-out motion-reduce:transition-none ${
            offlineBannerShown ? "translate-y-0 opacity-100" : "-translate-y-full opacity-0"
          }`}
        >
          <div className="container mx-auto relative flex items-center justify-center gap-2 px-10 py-2 text-sm font-medium">
            <AlertCircle className="h-4 w-4" aria-hidden="true" />
            <span>연결이 끊겼습니다. 네트워크 복구 시 자동으로 재개됩니다.</span>
            <button
              type="button"
              ref={offlineCloseButtonRef}
              onClick={() => setOfflineBannerDismissed(true)}
              aria-label="오프라인 알림 닫기"
              className="absolute right-2 top-1/2 -translate-y-1/2 inline-flex h-6 w-6 items-center justify-center rounded hover:bg-destructive-foreground/15 transition-colors"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      )}
      <SiteHeader />
      <main className="flex-1 container mx-auto px-4 py-12 max-w-3xl">
        <Button variant="ghost" size="sm" asChild className="mb-4">
          <Link to="/mypage">
            <ArrowLeft className="h-4 w-4" />
            마이페이지로
          </Link>
        </Button>

        <div className="mb-8">
          <p className="text-xs tracking-[0.3em] text-gold mb-3">RESCHEDULE</p>
          <h1 className="font-display text-3xl md:text-4xl font-semibold mb-2">상담시간 변경</h1>
          <p className="text-muted-foreground text-sm">
            결제 후에도 원하는 시간으로 변경 요청할 수 있습니다.
          </p>
        </div>

        {/* 현재 예약 정보 */}
        <section className="rounded-2xl border border-gold/20 bg-card/40 backdrop-blur-sm p-5 mb-6">
          <div className="flex items-center justify-between mb-2">
            <p className="text-xs text-muted-foreground">현재 예약</p>
            <div
              aria-live="polite"
              className={`flex items-center gap-1.5 text-[11px] text-gold/80 transition-opacity duration-300 ${
                refreshing ? "opacity-100" : "opacity-0"
              }`}
            >
              <Loader2 className="h-3 w-3 animate-spin" />
              <span>최신 정보 확인 중…</span>
            </div>
          </div>
          <p className="font-display text-lg font-semibold mb-2">
            {booking.tarotists?.name}{" "}
            <span className="text-sm text-muted-foreground font-normal">
              ({booking.tarotists?.title})
            </span>
          </p>
          <div className="flex flex-wrap items-center gap-4 text-sm text-muted-foreground">
            <span className="flex items-center gap-1.5">
              <CalendarIcon className="h-4 w-4 text-gold" />
              {formatDate(booking.booking_date)}
            </span>
            <span className="flex items-center gap-1.5">
              <Clock className="h-4 w-4 text-gold" />
              {booking.booking_time.slice(0, 5)}
            </span>
            <span className="text-xs px-2 py-0.5 rounded-md border border-gold/30 bg-gold/10 text-gold">
              {booking.status === "confirmed"
                ? "예약 확정"
                : booking.status === "pending_payment"
                  ? booking.paid_at
                    ? "입금 확인 중"
                    : "입금 대기"
                  : booking.status === "completed"
                    ? "완료"
                    : "취소"}
            </span>
          </div>
        </section>

        {/* 결제 정보 */}
        <section
          aria-live="polite"
          className="rounded-2xl border border-gold/20 bg-card/40 backdrop-blur-sm p-5 mb-6 transition-opacity duration-300"
        >
          <div className="flex items-center justify-between mb-3">
            <p className="text-xs text-muted-foreground flex items-center gap-1.5">
              <CreditCard className="h-3.5 w-3.5 text-gold" />
              결제 정보
            </p>
            <span
              className={`text-[11px] px-2 py-0.5 rounded-md border ${
                booking.status === "confirmed" || booking.status === "completed"
                  ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                  : booking.status === "pending_payment"
                    ? booking.paid_at
                      ? "border-amber-500/40 bg-amber-500/10 text-amber-300"
                      : "border-gold/30 bg-gold/10 text-gold"
                    : "border-destructive/40 bg-destructive/10 text-destructive"
              }`}
            >
              {booking.status === "confirmed"
                ? "결제 완료"
                : booking.status === "completed"
                  ? "상담 완료"
                  : booking.status === "pending_payment"
                    ? booking.paid_at
                      ? "입금 확인 중"
                      : "입금 대기"
                    : "취소됨"}
            </span>
          </div>
          <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2 text-sm">
            <div className="flex justify-between sm:block">
              <dt className="text-xs text-muted-foreground">결제수단</dt>
              <dd className="sm:mt-0.5">
                {booking.payment_method === "bank_transfer"
                  ? "계좌이체"
                  : booking.payment_method === "toss"
                    ? "토스"
                    : booking.payment_method || "-"}
              </dd>
            </div>
            <div className="flex justify-between sm:block">
              <dt className="text-xs text-muted-foreground">입금자명</dt>
              <dd className="sm:mt-0.5">{booking.depositor_name || "-"}</dd>
            </div>
            <div className="flex justify-between sm:block sm:col-span-2">
              <dt className="text-xs text-muted-foreground">결제일시</dt>
              <dd className="sm:mt-0.5">
                {booking.paid_at
                  ? new Date(booking.paid_at).toLocaleString("ko-KR", {
                      year: "numeric",
                      month: "2-digit",
                      day: "2-digit",
                      hour: "2-digit",
                      minute: "2-digit",
                    })
                  : "-"}
              </dd>
            </div>
          </dl>
          {/* 결제 안내 문구는 항상 동일한 자리/형식으로 보이도록 고정한다. */}
          <div
            aria-live="polite"
            className="mt-3 min-h-[2.25rem] rounded-md border border-gold/15 bg-background/40 px-3 py-2 text-xs text-muted-foreground flex items-start gap-1.5"
          >
            <span className="mt-0.5 inline-block h-1.5 w-1.5 rounded-full bg-gold/70 shrink-0" />
            <span className="leading-relaxed">
              {paymentGuidanceMessage(booking) || "결제가 정상적으로 완료되었습니다"}
            </span>
          </div>
        </section>

        <Tabs
          value={activeTab}
          onValueChange={(v) =>
            navigate({
              to: "/booking-change/$bookingId",
              params: { bookingId },
              search: { tab: v as "change" | "history" },
              replace: true,
            })
          }
          className="w-full"
        >
          <TabsList className="bg-card/40 border border-gold/20 h-11 p-1 mb-6">
            <TabsTrigger value="change" className="gap-1.5">
              <CalendarIcon className="h-3.5 w-3.5" />
              시간 변경
            </TabsTrigger>
            <TabsTrigger value="history" className="gap-1.5">
              <History className="h-3.5 w-3.5" />
              변경 내역
            </TabsTrigger>
          </TabsList>

          <TabsContent value="history" className="mt-0 space-y-4">
            {booking.reschedule_status === "pending" &&
            booking.pending_reschedule_date &&
            booking.pending_reschedule_time ? (
              <section className="rounded-2xl border border-blue-500/30 bg-blue-500/10 p-5">
                <p className="text-xs text-blue-300 mb-1 tracking-wider">변경 대기 중</p>
                <p className="text-sm">
                  요청 시간:{" "}
                  <span className="font-medium">
                    {formatDate(booking.pending_reschedule_date)} ·{" "}
                    {booking.pending_reschedule_time.slice(0, 5)}
                  </span>
                </p>
                <p className="text-xs text-muted-foreground mt-2">
                  관리자 확인 후 새 시간으로 반영됩니다.
                </p>
              </section>
            ) : booking.reschedule_status === "approved" ? (
              <section className="rounded-2xl border border-emerald-500/30 bg-emerald-500/10 p-5">
                <p className="text-xs text-emerald-300 mb-1 tracking-wider">변경 반영됨</p>
                <p className="text-sm">현재 예약 시간이 요청하신 시간으로 반영되었습니다.</p>
              </section>
            ) : booking.reschedule_status === "rejected" ? (
              <section className="rounded-2xl border border-destructive/30 bg-destructive/10 p-5">
                <p className="text-xs text-destructive mb-1 tracking-wider">변경 반려됨</p>
                <p className="text-sm text-muted-foreground">
                  최근 변경 요청이 반려되었습니다. 다른 시간으로 다시 요청해주세요.
                </p>
              </section>
            ) : (
              <div className="rounded-2xl border border-border bg-card/40 p-6 text-sm text-muted-foreground text-center">
                아직 변경 요청 내역이 없습니다.
              </div>
            )}
          </TabsContent>

          <TabsContent value="change" className="mt-0">
            {!canChange ? (
              <div className="rounded-2xl border border-destructive/30 bg-destructive/10 p-5 flex items-start gap-3">
                <AlertCircle className="h-5 w-5 text-destructive shrink-0 mt-0.5" />
                <div>
                  <p className="font-medium text-destructive mb-1">변경할 수 없는 예약입니다</p>
                  <p className="text-sm text-muted-foreground">
                    완료되었거나 취소된 예약은 시간을 변경할 수 없습니다.
                  </p>
                </div>
              </div>
            ) : (
              <>
                {/* 진행 중인 변경 요청 표시 */}
                {hasPendingRequest && (
                  <section className="rounded-2xl border border-blue-500/30 bg-blue-500/10 p-5 mb-6">
                    <p className="text-xs text-blue-300 mb-2 tracking-wider">변경 요청 대기 중</p>
                    <p className="text-sm text-foreground mb-3">
                      요청 시간:{" "}
                      <span className="font-medium">
                        {booking.pending_reschedule_date &&
                          formatDate(booking.pending_reschedule_date)}{" "}
                        · {booking.pending_reschedule_time?.slice(0, 5)}
                      </span>
                    </p>
                    <p className="text-xs text-muted-foreground mb-3">
                      관리자 확인 후 새 시간으로 반영됩니다. 새 시간으로 다시 요청하면 기존 요청이
                      갱신됩니다.
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={cancelRequest}
                        disabled={submitting}
                      >
                        요청 취소
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={async () => {
                          const next = await reloadBooking({ silent: true });
                          if (next) {
                            if (
                              next.reschedule_status === "pending" &&
                              next.pending_reschedule_date &&
                              next.pending_reschedule_time
                            ) {
                              toast.success("최신 변경 승인 상태를 불러왔습니다", {
                                description: `현재 상태: 승인 대기 중 · 변경 예정 일시: ${formatDate(
                                  next.pending_reschedule_date,
                                )} · ${next.pending_reschedule_time.slice(0, 5)}`,
                              });
                            } else {
                              toast.success("최신 변경 승인 상태를 불러왔습니다");
                            }
                          }
                        }}
                        disabled={submitting || refreshing}
                        data-approval-refresh
                        aria-label="변경 승인 상태 새로고침"
                      >
                        {refreshing ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <RefreshCw className="h-4 w-4" />
                        )}
                        상태 새로고침
                      </Button>
                    </div>
                  </section>
                )}

                {booking.reschedule_status === "rejected" && (
                  <section className="rounded-2xl border border-destructive/30 bg-destructive/10 p-5 mb-6">
                    <p className="text-xs text-destructive mb-1 tracking-wider">
                      최근 변경 요청이 반려되었습니다
                    </p>
                    <p className="text-sm text-muted-foreground">
                      다른 시간으로 다시 요청해주세요.
                    </p>
                  </section>
                )}

                {/* 날짜 선택 */}
                <section className="rounded-2xl border border-gold/20 bg-card/40 backdrop-blur-sm p-5 mb-6">
                  {dateSchedule.error && (
                    <p role="alert" className="mb-3 text-sm text-destructive">
                      {dateSchedule.error}{" "}
                      <button type="button" onClick={dateSchedule.retry} className="underline">
                        다시 확인
                      </button>
                    </p>
                  )}
                  <div className="flex items-center justify-between mb-4">
                    <h2 className="font-display text-lg font-semibold">새 날짜 선택</h2>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => setWeekOffset((w) => Math.max(0, w - 1))}
                        className="p-2 rounded-lg hover:bg-accent/50 disabled:opacity-30"
                        disabled={weekOffset === 0}
                      >
                        <ChevronLeft className="h-4 w-4" />
                      </button>
                      <span className="text-sm font-medium text-gold w-10 text-center">
                        {days[0].getMonth() + 1}월
                      </span>
                      <button
                        onClick={() => setWeekOffset((w) => w + 1)}
                        className="p-2 rounded-lg hover:bg-accent/50"
                      >
                        <ChevronRight className="h-4 w-4" />
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-7 gap-1.5">
                    {days.map((d) => {
                      const key = format(d, "yyyy-MM-dd");
                      const isSelected = selectedDate === key;
                      const past = isPastDate(key);
                      const noAvailability = !past && !hasAvailabilityOnDay(key);
                      const disabled = past || noAvailability;
                      return (
                        <button
                          key={key}
                          onClick={() => {
                            if (disabled) return;
                            setSelectedDate(key);
                            // 사용자가 시간을 수동으로 골라둔 경우, 날짜만 바뀌면
                            // 같은 시간을 그대로 유지한다(자동 선택 useEffect가
                            // 새 날짜에서도 선택 가능한지 검증해 폴백 처리).
                            if (!timeManuallySelected) {
                              setSelectedTime(null);
                            }
                          }}
                          disabled={disabled}
                          title={
                            past
                              ? "지난 날짜는 선택할 수 없습니다"
                              : noAvailability
                                ? "이 날짜는 상담 가능한 시간이 없습니다"
                                : undefined
                          }
                          className={`relative flex flex-col items-center justify-center py-3 rounded-lg border transition-all ${
                            disabled
                              ? "border-border bg-muted/20 text-muted-foreground/60 cursor-not-allowed"
                              : isSelected
                                ? "border-gold bg-gold/15 text-gold"
                                : "border-border bg-secondary/30 hover:border-gold/40"
                          }`}
                        >
                          <span className="text-xs text-muted-foreground">
                            {dayNames[d.getDay()]}
                          </span>
                          <span className="font-display text-lg font-semibold">{d.getDate()}</span>
                          {noAvailability && (
                            <span className="mt-0.5 text-[9px] text-muted-foreground/70">휴무</span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                  <p className="mt-3 text-[11px] text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="inline-flex items-center gap-1">
                      <span className="inline-block h-2 w-2 rounded-sm border border-gold bg-gold/30" />
                      선택됨
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="inline-block h-2 w-2 rounded-sm border border-border bg-secondary/30" />
                      예약 가능
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="inline-block h-2 w-2 rounded-sm border border-border bg-muted/30" />
                      휴무·지난 날짜
                    </span>
                  </p>
                </section>

                {selectedDate && !parseYmd(selectedDate) && (
                  <p
                    role="alert"
                    data-testid="booking-date-invalid"
                    className="mb-4 rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive"
                  >
                    유효하지 않은 예약 날짜입니다. 달력에서 날짜를 다시 선택해 주세요.
                  </p>
                )}

                {/* 시간 선택 */}
                {selectedDate && (
                  <section className="rounded-2xl border border-gold/20 bg-card/40 backdrop-blur-sm p-5 mb-6">
                    <div className="flex items-center justify-between mb-3 gap-2 flex-wrap">
                      <p className="text-sm text-gold flex items-center gap-2">
                        <Clock className="h-4 w-4" />
                        상담 가능 시간
                      </p>
                      <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={hideUnavailableSlots}
                          onChange={(e) => setHideUnavailableSlots(e.target.checked)}
                          className="h-3 w-3 accent-gold"
                        />
                        예약 가능 시간만 보기
                      </label>
                    </div>
                    {loadingSlots ? (
                      <div className="flex flex-col items-center justify-center gap-2 py-6">
                        <Loader2 className="h-5 w-5 animate-spin text-gold" />
                        <p className="text-xs text-muted-foreground">
                          가용 시간을 불러오는 중입니다…
                        </p>
                      </div>
                    ) : daySlots.length === 0 ? (
                      <p className="text-sm text-muted-foreground py-4 text-center">
                        {availability.length === 0
                          ? "해당 타로 선생님은 아직 가용시간이 등록되지 않았어요."
                          : "선택한 날짜는 휴무일입니다. 다른 날짜를 선택해주세요."}
                      </p>
                    ) : (
                      <>
                        {slotsFallback && (
                          <div
                            role="status"
                            className="mb-3 flex items-start justify-between gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200"
                          >
                            <div className="flex-1 space-y-1">
                              <p className="font-medium">
                                {slotsError?.kind === "network"
                                  ? "네트워크 연결을 확인할 수 없어 임시 데이터로 표시 중입니다."
                                  : slotsError?.kind === "server"
                                    ? "가용 시간 서버에 일시적인 문제가 발생해 임시 데이터로 표시 중입니다."
                                    : slotsError?.kind === "client"
                                      ? "가용 시간 요청이 거부되어 임시 데이터로 표시 중입니다."
                                      : "실시간 가용 시간 서버에 연결하지 못해 임시 데이터로 표시 중입니다."}{" "}
                                선택 후 한 번 더 확인해주세요.
                              </p>
                              <p className="text-[11px] text-amber-200/80">
                                <span className="font-semibold">원인: </span>
                                {slotsError?.kind === "network"
                                  ? "브라우저에서 서버로 요청을 보내지 못했습니다. Wi‑Fi/셀룰러 연결이 끊겼거나, 방화벽·VPN·광고 차단 확장 프로그램이 요청을 막고 있을 수 있습니다."
                                  : slotsError?.kind === "server"
                                    ? "가용 시간 API 서버에서 5xx 오류를 반환했습니다. 서비스 일시 장애 또는 데이터베이스 응답 지연일 가능성이 높습니다."
                                    : slotsError?.kind === "client"
                                      ? "요청 형식 또는 권한 문제로 서버가 4xx 오류를 반환했습니다. 예약 정보가 만료되었거나 세션이 끊겼을 수 있습니다."
                                      : "응답을 해석하는 중 알 수 없는 문제가 발생했습니다."}
                              </p>
                              <p className="text-[11px] text-amber-200/80">
                                <span className="font-semibold">다음 조치: </span>
                                {slotsError?.kind === "network"
                                  ? "네트워크 연결 상태를 확인하고, VPN/광고 차단을 끈 뒤 ‘다시 시도’를 눌러주세요. 계속 실패하면 잠시 후 다시 접속해 주세요."
                                  : slotsError?.kind === "server"
                                    ? "잠시(약 1~2분) 후 ‘다시 시도’를 눌러 주세요. 문제가 지속되면 다른 시간대에 다시 시도하거나 고객센터로 문의해 주세요."
                                    : slotsError?.kind === "client"
                                      ? "페이지를 새로고침하거나 다시 로그인한 뒤 시도해 주세요. 동일 오류가 반복되면 고객센터로 문의해 주세요."
                                      : "페이지를 새로고침한 뒤 ‘다시 시도’를 눌러 주세요."}
                              </p>
                              {slotsError && (
                                <p className="text-[11px] text-amber-200/70 break-all">
                                  상세: {slotsError.status ? `HTTP ${slotsError.status} · ` : ""}
                                  {slotsError.message}
                                </p>
                              )}
                              <div className="flex flex-wrap items-center gap-2 pt-1">
                                <span className="text-[11px] text-amber-200/80">관련 FAQ:</span>
                                <a
                                  href={BOOKING_FAQ_HREF}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 rounded border border-amber-400/50 bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-100 hover:bg-amber-500/25 transition-colors"
                                >
                                  예약·결제 FAQ
                                </a>
                                <a
                                  href="/help"
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 rounded border border-amber-400/30 bg-transparent px-2 py-0.5 text-[11px] font-medium text-amber-100/90 hover:bg-amber-500/15 transition-colors"
                                >
                                  전체 FAQ 보기
                                </a>
                              </div>
                              <div className="rounded border border-amber-400/30 bg-amber-500/10 p-2 space-y-1">
                                <p className="text-[11px] font-semibold text-amber-100">
                                  예약 변경/취소 안내
                                </p>
                                <ul className="text-[11px] text-amber-200/80 list-disc pl-4 space-y-0.5">
                                  <li>예약 변경은 상담 시작 24시간 전까지 가능합니다.</li>
                                  <li>
                                    예약 취소는 상담 시작 24시간 전까지 가능합니다. 취소 후 결제
                                    내역에서 환불 처리 상태를 확인해 주세요.
                                  </li>
                                  <li>결제 완료된 예약의 일정 변경은 관리자 승인이 필요합니다.</li>
                                </ul>
                                <div className="flex flex-wrap items-center gap-2 pt-1">
                                  <a
                                    href={BOOKING_FAQ_HREF}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center gap-1 rounded border border-amber-400/40 bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-100 hover:bg-amber-500/25 transition-colors"
                                  >
                                    변경/취소 정책 자세히 보기
                                  </a>
                                </div>
                              </div>
                              <div className="flex flex-wrap items-center gap-2 pt-1">
                                <span className="text-[11px] text-amber-200/80">
                                  문제가 계속되나요?
                                </span>
                                <a
                                  href="/support"
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 rounded border border-amber-400/50 bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-100 hover:bg-amber-500/25 transition-colors"
                                >
                                  문의하기
                                </a>
                                <a
                                  href="http://pf.kakao.com/_daontarot/chat"
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 rounded border border-amber-400/50 bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-100 hover:bg-amber-500/25 transition-colors"
                                >
                                  카카오톡 상담
                                </a>
                              </div>
                            </div>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={fetchSlots}
                              disabled={loadingSlots}
                              className="shrink-0 h-7 px-2 text-xs"
                            >
                              {loadingSlots ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
                              다시 시도
                            </Button>
                          </div>
                        )}
                        {retryInfo && !slotsFallback && (
                          <div
                            role="status"
                            aria-live="polite"
                            className="mb-3 flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground"
                          >
                            <span className="flex items-center gap-2">
                              {isOnline ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <AlertCircle className="h-3 w-3" />
                              )}
                              <span>
                                가용 시간 서버에 다시 연결 중… (시도 {retryInfo.attempt}/
                                {retryInfo.max})
                                {!isOnline ? (
                                  <span className="ml-1 text-muted-foreground/80">
                                    · 오프라인 — 연결 복구 시 자동 재개
                                  </span>
                                ) : retryInfo.nextRetryAt && retryCountdown > 0 ? (
                                  <span className="ml-1 text-muted-foreground/80">
                                    · 다음 재시도까지 {retryCountdown}s
                                  </span>
                                ) : retryInfo.nextRetryAt ? (
                                  <span className="ml-1 text-muted-foreground/80">
                                    · 재시도 중…
                                  </span>
                                ) : null}
                              </span>
                            </span>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={fetchSlots}
                              disabled={!isOnline}
                              className="shrink-0 h-7 px-2 text-xs"
                            >
                              지금 다시 시도
                            </Button>
                          </div>
                        )}
                        <div className="grid grid-cols-3 sm:grid-cols-5 gap-2">
                          {(() => {
                            const enriched = daySlots.map((t) => {
                              const isOwn =
                                selectedDate === booking.booking_date &&
                                t === normTime(booking.booking_time);
                              const isBooked = !isOwn && bookedTimes.includes(t);
                              const past = isPastSlot(selectedDate, t);
                              return { t, isOwn, isBooked, past, isDisabled: isBooked || past };
                            });
                            const visible = hideUnavailableSlots
                              ? enriched.filter((s) => !s.isDisabled || s.isOwn)
                              : enriched;
                            if (visible.length === 0) {
                              return (
                                <p className="col-span-full text-sm text-muted-foreground py-4 text-center">
                                  이 날짜에 예약 가능한 시간이 없습니다. 다른 날짜를 선택해 주세요.
                                </p>
                              );
                            }
                            return visible.map(({ t, isOwn, isBooked, past, isDisabled }) => {
                              const isSelected = selectedTime === t;
                              const isManual = isSelected && timeManuallySelected;
                              return (
                                <button
                                  key={t}
                                  onClick={() => {
                                    if (isDisabled) return;
                                    setSelectedTime(t);
                                    setTimeManuallySelected(true);
                                  }}
                                  disabled={isDisabled}
                                  aria-pressed={isSelected}
                                  data-manual={isManual ? "true" : undefined}
                                  className={`relative py-2.5 rounded-lg border text-sm transition-all ${
                                    isDisabled
                                      ? "border-border bg-muted/30 text-muted-foreground line-through cursor-not-allowed"
                                      : isManual
                                        ? "border-gold bg-gold/25 text-gold font-semibold ring-2 ring-gold/60 ring-offset-1 ring-offset-background shadow-glow"
                                        : isSelected
                                          ? "border-gold bg-gold/15 text-gold font-medium"
                                          : "border-border bg-secondary/30 hover:border-gold/40"
                                  }`}
                                  title={
                                    past
                                      ? "지난 시간은 선택할 수 없습니다"
                                      : isBooked
                                        ? "이미 예약된 시간입니다"
                                        : isOwn
                                          ? "현재 예약된 시간"
                                          : isManual
                                            ? "직접 선택한 시간"
                                            : undefined
                                  }
                                >
                                  {t}
                                  {isManual && (
                                    <span
                                      aria-label="수동 선택"
                                      className="absolute -top-1.5 -right-1.5 px-1.5 py-0.5 rounded-full bg-gold text-gold-foreground text-[9px] leading-none font-semibold shadow"
                                    >
                                      수동 선택
                                    </span>
                                  )}
                                </button>
                              );
                            });
                          })()}
                        </div>
                        <p className="mt-3 text-[11px] text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1">
                          <span className="inline-flex items-center gap-1">
                            <span className="inline-block h-2 w-2 rounded-sm border border-gold bg-gold/30" />
                            선택됨
                          </span>
                          <span className="inline-flex items-center gap-1">
                            <span className="inline-block h-2 w-2 rounded-sm border border-gold bg-gold/60 ring-1 ring-gold/60" />
                            수동 선택
                          </span>
                          <span className="inline-flex items-center gap-1">
                            <span className="inline-block h-2 w-2 rounded-sm border border-border bg-secondary/30" />
                            예약 가능
                          </span>
                          {!hideUnavailableSlots && (
                            <span className="inline-flex items-center gap-1">
                              <span className="inline-block h-2 w-2 rounded-sm border border-border bg-muted/30" />
                              지난 시간·예약 마감
                            </span>
                          )}
                        </p>
                        {/* 슬롯 그리드 하단 고정 영역 — 수동 선택 여부와 무관하게
                      항상 동일한 위치/높이를 유지하여 UI 점프를 방지한다. */}
                        <div className="mt-2 flex items-center justify-end min-h-[28px]">
                          {timeManuallySelected && !resettingManual && (
                            <span className="text-[11px] text-muted-foreground mr-2">
                              자동 선택으로 되돌립니다
                            </span>
                          )}
                          {resettingManual && (
                            <span className="text-[11px] text-muted-foreground mr-2">
                              초기화 중…
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              if (resettingManual) return;
                              setResettingManual(true);
                              // 짧은 처리 중 상태를 보여준 뒤 플래그를 해제하면
                              // 자동 선택 effect가 첫 번째 가능한 슬롯을 재선택한다.
                              const apply = () => {
                                setTimeManuallySelected(false);
                                setSelectedTime(null);
                                setResettingManual(false);
                              };
                              if (MANUAL_RESET_DELAY_MS > 0) {
                                window.setTimeout(apply, MANUAL_RESET_DELAY_MS);
                              } else {
                                apply();
                              }
                            }}
                            disabled={!timeManuallySelected || resettingManual}
                            aria-disabled={!timeManuallySelected || resettingManual}
                            aria-busy={resettingManual}
                            aria-label="수동 선택 초기화"
                            className={`inline-flex items-center gap-1 text-[11px] px-2 py-1 rounded-md border transition-all duration-200 ${
                              timeManuallySelected && !resettingManual
                                ? "border-gold/40 text-gold hover:bg-gold/10 opacity-100 cursor-pointer"
                                : "border-border/40 text-muted-foreground/50 opacity-50 cursor-not-allowed"
                            }`}
                          >
                            {resettingManual && (
                              <svg
                                className="animate-spin h-3 w-3"
                                xmlns="http://www.w3.org/2000/svg"
                                fill="none"
                                viewBox="0 0 24 24"
                                aria-hidden="true"
                              >
                                <circle
                                  className="opacity-25"
                                  cx="12"
                                  cy="12"
                                  r="10"
                                  stroke="currentColor"
                                  strokeWidth="4"
                                />
                                <path
                                  className="opacity-75"
                                  fill="currentColor"
                                  d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z"
                                />
                              </svg>
                            )}
                            {resettingManual ? "처리 중…" : "수동 선택 초기화"}
                          </button>
                        </div>
                      </>
                    )}
                  </section>
                )}

                {/* 변경 승인 상태별 안내 + 제출 버튼 */}
                {(() => {
                  // 변경 승인 상태별 안내 문구와 버튼 라벨/색상을 결정한다.
                  // - 결제 전(즉시 반영): 변경 승인 절차 없음
                  // - 결제 완료(승인 필요): pending(대기) / approved(승인) / rejected(반려) / null(첫 요청)
                  const approvalState: "none" | "idle" | "pending" | "approved" | "rejected" =
                    !requiresApproval
                      ? "none"
                      : booking.reschedule_status === "pending"
                        ? "pending"
                        : booking.reschedule_status === "approved"
                          ? "approved"
                          : booking.reschedule_status === "rejected"
                            ? "rejected"
                            : "idle";

                  const guidance: Record<typeof approvalState, { tone: string; text: string }> = {
                    none: {
                      tone: "bg-mystic/10 border-mystic/20 text-muted-foreground",
                      text: "상담 24시간 전까지 무료로 변경할 수 있습니다. 결제는 그대로 유지되며, 변경 즉시 새 시간으로 적용됩니다.",
                    },
                    idle: {
                      tone: "bg-mystic/10 border-mystic/20 text-muted-foreground",
                      text: "결제 완료된 예약의 시간 변경은 관리자의 변경 승인이 필요합니다. 처리 상태는 이 화면에서 확인해주세요.",
                    },
                    pending: {
                      tone: "bg-blue-500/10 border-blue-500/30 text-blue-200",
                      text: "변경 승인 대기 중인 변경 요청이 있습니다. 새 시간을 선택해 다시 보내면 기존 요청이 갱신됩니다.",
                    },
                    approved: {
                      tone: "bg-emerald-500/10 border-emerald-500/30 text-emerald-200",
                      text: "직전 변경 요청이 승인되어 새 시간으로 반영되었습니다. 추가 변경이 필요하면 다시 요청해주세요.",
                    },
                    rejected: {
                      tone: "bg-destructive/10 border-destructive/30 text-destructive",
                      text: "직전 변경 요청이 반려되었습니다. 다른 시간을 선택해 다시 변경 승인 요청을 보내주세요.",
                    },
                  };

                  const buttonLabel: Record<typeof approvalState, string> = {
                    none: "변경 저장",
                    idle: "변경 승인 요청 보내기",
                    pending: "변경 승인 요청 갱신하기",
                    approved: "새 변경 승인 요청 보내기",
                    rejected: "변경 승인 다시 요청하기",
                  };

                  const buttonVariant: "gold" | "outline" =
                    approvalState === "approved" ? "outline" : "gold";

                  const g = guidance[approvalState];

                  return (
                    <>
                      {/* 변경 승인 단계 요약: 요약 / 금액 / 확정 — 시간 선택과 변경 승인를 한 화면에서 보여준다 */}
                      <section
                        aria-label="변경 승인 단계 요약"
                        data-summary-step
                        className="rounded-2xl border border-gold/20 bg-card/40 backdrop-blur-sm p-5 mb-4"
                      >
                        <div className="flex items-center justify-between mb-4">
                          <p className="text-xs tracking-[0.25em] text-gold">CHECKOUT</p>
                          <span className="text-[11px] text-muted-foreground">
                            시간 선택 → 변경 승인 확정
                          </span>
                        </div>

                        <ol className="grid grid-cols-1 md:grid-cols-3 gap-3 text-sm">
                          {/* 1단계: 변경 요약 (전 → 후) */}
                          <li className="rounded-xl border border-border bg-background/40 p-4">
                            <div className="flex items-center gap-2 mb-2">
                              <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-gold/20 text-gold text-[11px] font-semibold">
                                1
                              </span>
                              <span className="text-xs text-muted-foreground">요약</span>
                            </div>
                            <p className="text-[11px] text-muted-foreground">변경 전</p>
                            <p className="text-sm font-medium mb-2">
                              {formatDate(booking.booking_date)} ·{" "}
                              {booking.booking_time.slice(0, 5)}
                            </p>
                            <p className="text-[11px] text-muted-foreground">변경 후</p>
                            <p
                              className="text-sm font-semibold text-gold"
                              data-summary-after
                              aria-live="polite"
                              aria-atomic="true"
                            >
                              {selectedDate && selectedTime
                                ? `${formatDate(selectedDate)} · ${selectedTime}`
                                : "시간을 선택해 주세요"}
                            </p>
                          </li>

                          {/* 2단계: 결제 금액 (변경 시 추가 결제 없음) */}
                          <li className="rounded-xl border border-border bg-background/40 p-4">
                            <div className="flex items-center gap-2 mb-2">
                              <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-gold/20 text-gold text-[11px] font-semibold">
                                2
                              </span>
                              <span className="text-xs text-muted-foreground">금액</span>
                            </div>
                            <p className="text-[11px] text-muted-foreground">상담 결제 금액</p>
                            <p className="text-lg font-display font-semibold">
                              {typeof booking.price === "number"
                                ? `${booking.price.toLocaleString()}원`
                                : "-"}
                            </p>
                            <p className="mt-1 text-[11px] text-emerald-300">
                              시간 변경 시 기존 결제 내역 유지
                            </p>
                          </li>

                          {/* 3단계: 확정 — 현재 변경 승인 상태 표시 */}
                          <li className="rounded-xl border border-border bg-background/40 p-4">
                            <div className="flex items-center gap-2 mb-2">
                              <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-gold/20 text-gold text-[11px] font-semibold">
                                3
                              </span>
                              <span className="text-xs text-muted-foreground">확정</span>
                            </div>
                            <p className="text-[11px] text-muted-foreground">변경 승인 상태</p>
                            <p className="text-sm font-medium">
                              {approvalState === "none"
                                ? "즉시 반영"
                                : approvalState === "idle"
                                  ? "변경 승인 요청 전"
                                  : approvalState === "pending"
                                    ? "변경 승인 대기 중"
                                    : approvalState === "approved"
                                      ? "직전 요청 승인됨"
                                      : "직전 요청 반려됨"}
                            </p>
                            <p className="mt-1 text-[11px] text-muted-foreground">
                              {approvalState === "none"
                                ? "저장 시 새 시간으로 곧바로 적용됩니다."
                                : "관리자 검토 후 처리 상태가 표시됩니다."}
                            </p>
                          </li>
                        </ol>
                      </section>

                      <div
                        className={`flex items-start gap-2 p-3 rounded-lg border text-xs mb-6 ${g.tone}`}
                        data-approval-state={approvalState}
                      >
                        <CheckCircle2 className="h-4 w-4 text-gold shrink-0 mt-0.5" />
                        {g.text}
                      </div>

                      <div className="flex justify-end gap-2">
                        <Button variant="ghost" asChild>
                          <Link to="/mypage">취소</Link>
                        </Button>
                        <Button
                          variant="outline"
                          onClick={() => {
                            setAgreeCancel(false);
                            setConfirmCancelOpen(true);
                          }}
                          disabled={submitting}
                          data-action="open-cancel-booking"
                        >
                          예약 취소
                        </Button>
                        <Button
                          variant={buttonVariant}
                          onClick={() => {
                            setAgreeChange(false);
                            setConfirmChangeOpen(true);
                          }}
                          disabled={
                            !selectedDate ||
                            !selectedTime ||
                            submitting ||
                            !parseYmd(selectedDate) ||
                            isPastDate(selectedDate) ||
                            isPastSlot(selectedDate, selectedTime) ||
                            !daySlots.includes(selectedTime) ||
                            (!(
                              selectedDate === booking.booking_date &&
                              selectedTime === normTime(booking.booking_time)
                            ) &&
                              bookedTimes.includes(selectedTime))
                          }
                          data-approval-action={approvalState}
                        >
                          {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
                          {buttonLabel[approvalState]}
                        </Button>
                      </div>
                    </>
                  );
                })()}
              </>
            )}
          </TabsContent>
        </Tabs>
      </main>
      <SiteFooter />

      {/* 예약 변경 확인 모달 */}
      <AlertDialog open={confirmChangeOpen} onOpenChange={setConfirmChangeOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>예약 변경 확인</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2 text-sm">
                <p>
                  선택한 시간:{" "}
                  <span className="font-medium text-foreground">
                    {selectedDate ? formatDate(selectedDate) : ""} · {selectedTime}
                  </span>
                </p>
                <ul className="list-disc pl-4 space-y-0.5 text-xs text-muted-foreground">
                  <li>예약 변경은 상담 시작 24시간 전까지 가능합니다.</li>
                  <li>결제 완료된 예약의 일정 변경은 관리자 승인 후 반영됩니다.</li>
                  <li>변경 후에도 결제 정보는 그대로 유지됩니다.</li>
                </ul>
                <a
                  href={BOOKING_FAQ_HREF}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-xs text-gold underline underline-offset-2"
                >
                  변경/취소 정책 자세히 보기
                </a>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <label className="flex items-start gap-2 text-xs text-foreground cursor-pointer">
            <Checkbox
              checked={agreeChange}
              onCheckedChange={(v) => setAgreeChange(v === true)}
              className="mt-0.5"
            />
            <span>위 변경/취소 정책을 확인했으며 변경 진행에 동의합니다.</span>
          </label>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={submitting}>닫기</AlertDialogCancel>
            <AlertDialogAction
              disabled={!agreeChange || submitting}
              onClick={async (e) => {
                e.preventDefault();
                // React가 disabled를 반영하기 전 연타가 들어와도, 뒤따른
                // 호출이 먼저 반환해 진행 중인 모달을 닫지 않도록 한다.
                if (submittingRef.current) return;
                await submit();
                setConfirmChangeOpen(false);
              }}
            >
              {submitting && <Loader2 className="h-4 w-4 animate-spin mr-1" />}
              변경 진행
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* 예약 취소 확인 모달 */}
      <AlertDialog open={confirmCancelOpen} onOpenChange={setConfirmCancelOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>예약 취소 확인</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2 text-sm">
                <p className="text-destructive">
                  취소하면 예약이 즉시 종료되며 되돌릴 수 없습니다.
                </p>
                <ul className="list-disc pl-4 space-y-0.5 text-xs text-muted-foreground">
                  <li>예약 취소는 상담 시작 24시간 전까지 가능합니다.</li>
                  <li>입금된 예약은 취소 후 결제 내역에서 환불 처리 상태를 확인해 주세요.</li>
                  <li>{REFUND_TIMING_NOTICE}</li>
                </ul>
                <a
                  href={BOOKING_FAQ_HREF}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-xs text-gold underline underline-offset-2"
                >
                  변경/취소 정책 자세히 보기
                </a>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <label className="flex items-start gap-2 text-xs text-foreground cursor-pointer">
            <Checkbox
              checked={agreeCancel}
              onCheckedChange={(v) => setAgreeCancel(v === true)}
              className="mt-0.5"
            />
            <span>위 변경/취소 및 환불 정책을 확인했으며 예약 취소에 동의합니다.</span>
          </label>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={submitting}>닫기</AlertDialogCancel>
            <AlertDialogAction
              disabled={!agreeCancel || submitting}
              onClick={async (e) => {
                e.preventDefault();
                await cancelBooking();
                setConfirmCancelOpen(false);
              }}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {submitting && <Loader2 className="h-4 w-4 animate-spin mr-1" />}
              예약 취소
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
