import { safeActionError } from "@/lib/action-error";
import { createFileRoute, Link, Outlet, useNavigate, useRouterState } from "@tanstack/react-router";
import { AuthConnectionRetry } from "@/components/support-ui";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ShieldCheck,
  Loader2,
  CheckCircle2,
  XCircle,
  Calendar as CalendarIcon,
  Clock,
  User as UserIcon,
  Landmark,
  Save,
  Receipt,
  Search as SearchIcon,
  X as XIcon,
  ChevronDown,
  ChevronUp,
} from "lucide-react";
import { SiteHeader } from "@/components/site-header";
import { WebhookFailuresCard } from "@/components/webhook-failures-card";
import { PaymentSandboxPanel } from "@/components/payment-sandbox-panel";
import { BookingPolicyActions } from "@/components/booking-policy-actions";
import { ReviewModerationPanel } from "@/components/tarotist-reviews";
import { TarotistCustomerBlocks } from "@/components/tarotist-customer-blocks";
import { TarotistDateSchedule } from "@/components/tarotist-date-schedule";
import { OpsBookingAlerts } from "@/components/ops-booking-alerts";
import { SiteFooter } from "@/components/site-footer";
import { useAppSettingsAuditToast } from "@/hooks/use-app-settings-audit-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import {
  Table,
  TableHeader,
  TableRow,
  TableHead,
  TableBody,
  TableCell,
} from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";
import { decideReschedule, cancelAdministrativeBooking } from "@/lib/booking-admin";
import { useAdminAccess } from "@/hooks/use-admin-access";
import { toast } from "@/lib/toast-dedupe";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

export const Route = createFileRoute("/admin")({
  head: () => ({
    meta: [{ title: "관리자 — 다온신타로" }, { name: "robots", content: "noindex,nofollow" }],
  }),
  component: AdminRouteLayout,
});

type AdminBooking = {
  id: string;
  user_id: string;
  booking_date: string;
  booking_time: string;
  party_size: number;
  duration_min: number;
  price: number;
  status: string;
  depositor_name: string | null;
  paid_at: string | null;
  memo: string | null;
  pending_reschedule_date: string | null;
  pending_reschedule_time: string | null;
  reschedule_requested_at: string | null;
  reschedule_status: "pending" | "approved" | "rejected" | null;
  tarotists: { name: string; title: string; user_id: string | null } | null;
  profiles: { display_name: string | null } | null;
};

type Settings = {
  id: string;
  bank_name: string;
  account_number: string;
  account_holder: string;
  toss_link: string | null;
  instructions: string | null;
};

type BookingStatus = "pending_payment" | "confirmed" | "cancelled" | "completed";
const ALL_BOOKING_STATUSES: BookingStatus[] = [
  "pending_payment",
  "confirmed",
  "completed",
  "cancelled",
];

export function AdminRouteLayout() {
  const nested = useRouterState({
    select: (state) => state.location.pathname.replace(/\/+$/, "").startsWith("/admin/"),
  });
  return nested ? <AdminChildRoute /> : <AdminPage />;
}

function AdminChildRoute() {
  const { user, loading, error } = useAuth();
  const navigate = useNavigate();
  useEffect(() => {
    if (!loading && !error && !user) {
      void navigate({
        to: "/login",
        search: { redirectTo: window.location.pathname + window.location.search },
        replace: true,
      });
    }
  }, [user, loading, error, navigate]);
  if (error) return <AdminConnectionError message={error} />;
  if (loading || !user)
    return (
      <p role="status" className="container mx-auto px-4 py-12">
        로그인 확인 중입니다.
      </p>
    );
  return <Outlet />;
}

function AdminConnectionError({ message }: { message: string }) {
  return (
    <>
      <SiteHeader />
      <main className="container mx-auto max-w-2xl space-y-4 px-4 py-12">
        <h1 className="text-2xl font-bold">관리자 로그인 연결 확인</h1>
        <AuthConnectionRetry message={message} />
      </main>
      <SiteFooter />
    </>
  );
}

export function AdminPage() {
  const { user } = useAuth();
  return <AdminAccountPage key={user?.id ?? "signed-out"} />;
}

function AdminAccountPage() {
  const [showPaymentSandbox, setShowPaymentSandbox] = useState(false);
  const [showPolicyActions, setShowPolicyActions] = useState(false);
  const [blockReviewId, setBlockReviewId] = useState("");
  const [selectedBlockReview, setSelectedBlockReview] = useState("");
  const { user, loading: authLoading, error: authError } = useAuth();
  const userId = user?.id;
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const access = useAdminAccess();
  const navigate = useNavigate();

  const checking = access.loading || !userId;
  const isAdmin = access.isAdmin;
  const [bookings, setBookings] = useState<AdminBooking[]>([]);
  const [loading, setLoading] = useState(true);
  const [actingId, setActingId] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState<{
    id: string;
    type: "confirm" | "cancel";
  } | null>(null);

  const [settings, setSettings] = useState<Settings | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);
  const [sendingTest, setSendingTest] = useState(false);

  // 운영 설정 변경 감사 이벤트를 관리자 세션에 실시간 토스트로 알린다.
  useAppSettingsAuditToast(isAdmin);

  const STATUS_LABEL: Record<BookingStatus, string> = {
    pending_payment: "입금 대기",
    confirmed: "확정(입금 완료)",
    completed: "완료",
    cancelled: "취소",
  };
  const [blockingStatuses, setBlockingStatuses] = useState<BookingStatus[]>([
    "pending_payment",
    "confirmed",
  ]);
  const [savingBlocking, setSavingBlocking] = useState(false);

  // 입금 보고 탭 필터
  const [reportFrom, setReportFrom] = useState<Date | undefined>(undefined);
  const [reportTo, setReportTo] = useState<Date | undefined>(undefined);
  const [reportTarotist, setReportTarotist] = useState<string>("all");
  const [reportStatus, setReportStatus] = useState<string>("all");
  const [reportSearch, setReportSearch] = useState<string>("");
  // 예약일/예약시간 필터 (booking_date / booking_time)
  const [bookingFrom, setBookingFrom] = useState<Date | undefined>(undefined);
  const [bookingTo, setBookingTo] = useState<Date | undefined>(undefined);
  const [timeFrom, setTimeFrom] = useState<string>("");
  const [timeTo, setTimeTo] = useState<string>("");

  // 전체 예약 필터
  const [allFrom, setAllFrom] = useState<Date | undefined>(undefined);
  const [allTo, setAllTo] = useState<Date | undefined>(undefined);
  const [allTarotist, setAllTarotist] = useState<string>("all");
  const [allStatus, setAllStatus] = useState<string>("all");
  const [allSearch, setAllSearch] = useState<string>("");

  useEffect(() => {
    if (!authLoading && !authError && !user)
      navigate({
        to: "/login",
        search: { redirectTo: window.location.pathname + window.location.search },
      });
  }, [authLoading, authError, user, navigate]);

  // 데이터 로드
  useEffect(() => {
    if (!isAdmin) return;
    let current = true;
    const load = async () => {
      const [bRes, sRes] = await Promise.all([
        supabase
          .from("bookings")
          .select(
            "id, user_id, booking_date, booking_time, party_size, duration_min, price, status, depositor_name, paid_at, memo, pending_reschedule_date, pending_reschedule_time, reschedule_requested_at, reschedule_status, tarotists ( name, title, user_id )",
          )
          .filter("payment_environment", "eq", "live")
          .order("created_at", { ascending: false }),
        supabase
          .from("payment_settings")
          .select("id, bank_name, account_number, account_holder, toss_link, instructions")
          .eq("is_active", true)
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle(),
      ]);
      if (!current || !active.current) return;

      if (bRes.data) {
        // 프로필 닉네임 별도 조회
        const userIds = Array.from(new Set(bRes.data.map((b) => b.user_id)));
        const { data: profs } = await supabase
          .from("profiles")
          .select("user_id, display_name")
          .in("user_id", userIds);
        if (!current || !active.current) return;
        const map = new Map((profs ?? []).map((p) => [p.user_id, p.display_name]));
        const enriched = bRes.data.map((b) => ({
          ...b,
          profiles: { display_name: map.get(b.user_id) ?? null },
        })) as AdminBooking[];
        setBookings(enriched);
        // 새로 접수된 예약 변경 요청 알림
        try {
          const storageKey = `admin-reschedule-seen:${userId}`;
          const seen: Record<string, string> = JSON.parse(localStorage.getItem(storageKey) || "{}");
          const next = { ...seen };
          const newPending = enriched.filter(
            (b) =>
              b.reschedule_status === "pending" &&
              b.reschedule_requested_at &&
              seen[b.id] !== b.reschedule_requested_at,
          );
          if (newPending.length > 0) {
            toast(`새로운 예약 변경 요청 ${newPending.length}건이 접수되었어요`);
          }
          for (const b of enriched) {
            if (b.reschedule_status === "pending" && b.reschedule_requested_at) {
              next[b.id] = b.reschedule_requested_at;
            } else if (!b.reschedule_status) {
              delete next[b.id];
            }
          }
          localStorage.setItem(storageKey, JSON.stringify(next));
        } catch {
          // ignore
        }
      }
      if (sRes.data) setSettings(sRes.data as Settings);
      setLoading(false);
    };
    void load();
    return () => {
      current = false;
    };
  }, [isAdmin, userId]);

  // 슬롯 점유 상태 설정 로드
  useEffect(() => {
    if (!isAdmin) return;
    let current = true;
    (async () => {
      const { data } = await supabase
        .from("app_settings")
        .select("value")
        .eq("key", "booking_blocking_statuses")
        .maybeSingle();
      if (!current || !active.current) return;
      const v = data?.value;
      if (Array.isArray(v)) {
        const filtered = v.filter(
          (s): s is BookingStatus =>
            typeof s === "string" && (ALL_BOOKING_STATUSES as string[]).includes(s),
        );
        if (filtered.length > 0) setBlockingStatuses(filtered);
      }
    })();
    return () => {
      current = false;
    };
  }, [isAdmin]);

  const toggleBlocking = (s: BookingStatus) => {
    setBlockingStatuses((prev) => (prev.includes(s) ? prev.filter((x) => x !== s) : [...prev, s]));
  };

  const saveBlockingStatuses = async () => {
    setSavingBlocking(true);
    const { error } = await supabase
      .from("app_settings")
      .upsert({ key: "booking_blocking_statuses", value: blockingStatuses }, { onConflict: "key" });
    if (!active.current) return;
    setSavingBlocking(false);
    if (error) {
      toast.error(safeActionError(error, "설정을 저장하지 못했습니다."));
    } else {
      toast.success("일정 미리보기 표시 설정이 저장되었습니다");
    }
  };

  const sendTestNotification = async () => {
    if (!user) return;
    setSendingTest(true);
    try {
      const { error } = await supabase.from("notifications").insert({
        user_id: user.id,
        title: "테스트 알림",
        body: `관리자 화면에서 발송된 테스트 알림입니다. (${new Date().toLocaleString("ko-KR")})`,
        type: "test",
      });
      if (!active.current) return;
      if (error) {
        toast.error("테스트 알림 발송 실패", {
          description: safeActionError(error, "알림을 보내지 못했습니다."),
        });
      } else {
        toast.success("테스트 알림을 보냈어요. 우측 상단 알림 아이콘을 확인해 주세요.");
        if (typeof window !== "undefined") {
          window.dispatchEvent(new CustomEvent("notifications:focus-latest"));
        }
      }
    } catch (e) {
      if (!active.current) return;
      toast.error("테스트 알림 발송 실패", {
        description: safeActionError(e, "알림을 보내지 못했습니다."),
      });
    } finally {
      setSendingTest(false);
    }
  };

  const changePaymentState = async (id: string, status: "paid" | "unpaid") => {
    setActingId(id);
    try {
      const { data, error } = await supabase.rpc("set_booking_payment_status", {
        _booking_id: id,
        _status: status,
      });
      if (!active.current) return;
      if (error) throw error;
      const row = Array.isArray(data) ? data[0] : data;
      if (!row || row.id !== id) throw new Error("결제 변경 결과를 확인하지 못했어요");
      const { data: saved, error: readError } = await supabase
        .from("bookings")
        .select("id,status,paid_at")
        .eq("id", id)
        .maybeSingle();
      if (!active.current) return;
      if (readError || !saved) throw new Error("최신 예약 상태를 다시 확인해주세요");
      setBookings((prev) => prev.map((b) => (b.id === id ? { ...b, ...saved } : b)));
      toast.success("최신 결제·예약 상태를 반영했습니다");
    } catch (error) {
      if (!active.current) return;
      toast.error(
        safeActionError(error, "결제 상태를 변경하지 못했습니다. 최신 예약을 다시 확인해 주세요."),
      );
    } finally {
      setActingId(null);
    }
  };
  const confirmPaid = (id: string) => changePaymentState(id, "paid");

  const cancelBooking = async (id: string) => {
    if (!user) return;
    setActingId(id);
    try {
      await cancelAdministrativeBooking(supabase, user.id, id);
      if (!active.current) return;
      setBookings((prev) => prev.map((b) => (b.id === id ? { ...b, status: "cancelled" } : b)));
      toast.success("취소 처리되었습니다. 환불 정보 기록은 실제 송금과 별도입니다.");
    } catch (error) {
      if (!active.current) return;
      toast.error(
        safeActionError(error, "예약을 취소하지 못했습니다. 예약 내역을 다시 확인해 주세요."),
      );
    } finally {
      setActingId(null);
    }
  };

  // 입금 보고 목록에서 상태를 직접 변경 (확정/대기/취소)
  const changeStatus = async (id: string, next: BookingStatus) => {
    const current = bookings.find((b) => b.id === id);
    if (!current || current.status === next) return;
    if (next === "cancelled") await cancelBooking(id);
    else if (next === "confirmed") await changePaymentState(id, "paid");
    else if (next === "pending_payment") await changePaymentState(id, "unpaid");
  };

  // 사용자가 보낸 예약 변경 요청을 승인합니다.
  const applyRescheduleDecision = async (id: string, approve: boolean) => {
    setActingId(id);
    try {
      const saved = await decideReschedule(supabase, id, approve);
      if (!active.current) return;
      setBookings((prev) => prev.map((b) => (b.id === id ? { ...b, ...saved } : b)));
      toast.success(approve ? "변경 요청을 승인했습니다" : "변경 요청을 반려했습니다");
    } catch (error) {
      if (!active.current) return;
      toast.error(safeActionError(error, "예약 변경을 처리하지 못했습니다."));
    } finally {
      setActingId(null);
    }
  };
  const approveReschedule = (id: string) => applyRescheduleDecision(id, true);
  const rejectReschedule = async (id: string) => {
    if (confirm("이 변경 요청을 반려할까요?")) await applyRescheduleDecision(id, false);
  };

  const saveSettings = async () => {
    if (!settings) return;
    setSavingSettings(true);
    const { error } = await supabase
      .from("payment_settings")
      .update({
        bank_name: settings.bank_name,
        account_number: settings.account_number,
        account_holder: settings.account_holder,
        toss_link: settings.toss_link,
        instructions: settings.instructions,
      })
      .eq("id", settings.id);
    if (!active.current) return;
    setSavingSettings(false);
    if (error) {
      toast.error("저장에 실패했어요");
      return;
    }
    toast.success("결제 계좌 정보가 저장되었습니다");
  };

  // 사용자가 '입금 완료 보고'를 한 예약 (paid_at이 기록된 항목, 최신순)
  // NOTE: hooks must run on every render — keep these above the early
  // returns below to satisfy the rules of hooks.
  const reportedAll = useMemo(
    () =>
      [...bookings]
        .filter((b) => !!b.paid_at)
        .sort(
          (a, b) =>
            new Date(b.paid_at as string).getTime() - new Date(a.paid_at as string).getTime(),
        ),
    [bookings],
  );

  const tarotistOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const b of bookings) {
      const name = b.tarotists?.name;
      if (name && !map.has(name)) map.set(name, name);
    }
    return Array.from(map.values()).sort();
  }, [bookings]);

  const reported = useMemo(() => {
    const fromTs = reportFrom ? new Date(reportFrom).setHours(0, 0, 0, 0) : null;
    const toTs = reportTo ? new Date(reportTo).setHours(23, 59, 59, 999) : null;
    const q = reportSearch.trim().toLowerCase();
    const toDateKey = (d: Date) => {
      const pad = (n: number) => String(n).padStart(2, "0");
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    };
    const bFrom = bookingFrom ? toDateKey(bookingFrom) : null;
    const bTo = bookingTo ? toDateKey(bookingTo) : null;
    const tFrom = timeFrom || null;
    const tTo = timeTo || null;
    const normTime = (t: string) => {
      if (!t) return "";
      // Normalize "9:00" → "09:00" so lexicographic compare against
      // HH:MM input values from <input type="time"> works correctly.
      const hhmm = t.slice(0, 5);
      const idx = hhmm.indexOf(":");
      if (idx === 1) return `0${hhmm}`;
      return hhmm;
    };
    return reportedAll.filter((b) => {
      if (fromTs !== null) {
        const ts = b.paid_at ? new Date(b.paid_at).getTime() : 0;
        if (ts < fromTs) return false;
      }
      if (toTs !== null) {
        const ts = b.paid_at ? new Date(b.paid_at).getTime() : 0;
        if (ts > toTs) return false;
      }
      if (bFrom && b.booking_date < bFrom) return false;
      if (bTo && b.booking_date > bTo) return false;
      if (tFrom && normTime(b.booking_time) < tFrom) return false;
      if (tTo && normTime(b.booking_time) > tTo) return false;
      if (reportTarotist !== "all" && b.tarotists?.name !== reportTarotist) return false;
      if (reportStatus !== "all" && b.status !== reportStatus) return false;
      if (q) {
        const hay = [b.profiles?.display_name ?? "", b.depositor_name ?? "", b.memo ?? ""]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [
    reportedAll,
    reportFrom,
    reportTo,
    reportTarotist,
    reportStatus,
    reportSearch,
    bookingFrom,
    bookingTo,
    timeFrom,
    timeTo,
  ]);

  if (authError) return <AdminConnectionError message={authError} />;

  if (authLoading || checking) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-gold" />
      </div>
    );
  }

  if (!isAdmin) {
    return (
      <div className="min-h-screen flex flex-col">
        <SiteHeader />
        <main className="flex-1 flex items-center justify-center px-4 py-16">
          <div className="text-center max-w-md">
            <ShieldCheck className="h-12 w-12 text-gold mx-auto mb-4 opacity-60" />
            <h1 className="font-display text-2xl font-semibold mb-3">관리자 전용 페이지입니다</h1>
            <p className="text-muted-foreground mb-6">
              이 페이지는 관리자 권한이 있는 계정만 접근할 수 있습니다.
            </p>
            <Button variant="gold" asChild>
              <Link to="/">홈으로</Link>
            </Button>
          </div>
        </main>
        <SiteFooter />
      </div>
    );
  }

  const pending = bookings.filter((b) => b.status === "pending_payment");
  const confirmed = bookings.filter((b) => b.status === "confirmed");
  const others = bookings.filter((b) => b.status !== "pending_payment" && b.status !== "confirmed");
  const reschedulePending = bookings.filter((b) => b.reschedule_status === "pending");

  const filteredBookings = (() => {
    const toDateKey = (d: Date) => {
      const pad = (n: number) => String(n).padStart(2, "0");
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    };
    const bFrom = allFrom ? toDateKey(allFrom) : null;
    const bTo = allTo ? toDateKey(allTo) : null;
    const q = allSearch.trim().toLowerCase();
    return bookings.filter((b) => {
      if (bFrom && b.booking_date < bFrom) return false;
      if (bTo && b.booking_date > bTo) return false;
      if (allTarotist !== "all" && b.tarotists?.name !== allTarotist) return false;
      if (allStatus !== "all" && b.status !== allStatus) return false;
      if (q) {
        const hay = [
          b.profiles?.display_name ?? "",
          b.depositor_name ?? "",
          b.memo ?? "",
          b.tarotists?.name ?? "",
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  })();

  const allFiltersActive =
    !!allFrom ||
    !!allTo ||
    allTarotist !== "all" ||
    allStatus !== "all" ||
    allSearch.trim().length > 0;

  const resetAllFilters = () => {
    setAllFrom(undefined);
    setAllTo(undefined);
    setAllTarotist("all");
    setAllStatus("all");
    setAllSearch("");
  };
  const reportFiltersActive =
    !!reportFrom ||
    !!reportTo ||
    reportTarotist !== "all" ||
    reportStatus !== "all" ||
    reportSearch.trim().length > 0 ||
    !!bookingFrom ||
    !!bookingTo ||
    timeFrom.length > 0 ||
    timeTo.length > 0;

  const resetReportFilters = () => {
    setReportFrom(undefined);
    setReportTo(undefined);
    setReportTarotist("all");
    setReportStatus("all");
    setReportSearch("");
    setBookingFrom(undefined);
    setBookingTo(undefined);
    setTimeFrom("");
    setTimeTo("");
  };

  const formatDate = (d: string) => {
    const dt = new Date(d);
    const days = ["일", "월", "화", "수", "목", "금", "토"];
    return `${dt.getMonth() + 1}월 ${dt.getDate()}일 (${days[dt.getDay()]})`;
  };

  const formatDateTime = (s: string) => {
    const dt = new Date(s);
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())} ${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
  };

  const statusLabel = (s: string) => {
    switch (s) {
      case "pending_payment":
        return {
          label: "입금 대기",
          className: "bg-amber-500/15 text-amber-400 border-amber-500/30",
        };
      case "confirmed":
        return {
          label: "확정",
          className: "bg-emerald-500/15 text-emerald-400 border-emerald-500/30",
        };
      case "cancelled":
        return {
          label: "취소",
          className: "bg-destructive/15 text-destructive border-destructive/30",
        };
      default:
        return { label: s, className: "bg-muted/40 text-muted-foreground border-border" };
    }
  };

  const renderCard = (b: AdminBooking, showActions: boolean) => {
    const canConfirm = b.status !== "confirmed" && b.status !== "completed";
    const canCancel = b.status !== "cancelled";
    return (
      <div key={b.id} className="rounded-2xl border border-gold/20 bg-card/40 backdrop-blur-sm p-5">
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div className="flex-1 min-w-0">
            <p className="font-display text-lg font-semibold mb-2">
              {b.tarotists?.name} ({b.tarotists?.title})
            </p>
            <div className="grid sm:grid-cols-2 gap-2 text-sm text-muted-foreground">
              <span className="flex items-center gap-1.5">
                <CalendarIcon className="h-4 w-4 text-gold" />
                {formatDate(b.booking_date)}
              </span>
              <span className="flex items-center gap-1.5">
                <Clock className="h-4 w-4 text-gold" />
                {b.booking_time.slice(0, 5)}
              </span>
              <span>
                {b.party_size}명 · {b.duration_min}분
              </span>
              <span className="flex items-center gap-1.5">
                <UserIcon className="h-4 w-4 text-gold" />
                예약자: {b.profiles?.display_name ?? "—"}
              </span>
              <span className="flex items-center gap-1.5">
                <Landmark className="h-4 w-4 text-gold" />
                입금자: {b.depositor_name ?? "미입력"}
              </span>
            </div>
          </div>
          <div className="text-right">
            <p className="font-display text-xl font-semibold text-gold">
              {b.price.toLocaleString()}원
            </p>
            {showActions && (
              <div className="flex gap-2 mt-3">
                {canConfirm && (
                  <Button
                    variant="gold"
                    size="sm"
                    onClick={() => setPendingAction({ id: b.id, type: "confirm" })}
                    disabled={actingId === b.id}
                    aria-label="예약 확정"
                  >
                    {actingId === b.id ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <CheckCircle2 className="h-3.5 w-3.5" />
                    )}
                    {b.status === "pending_payment" ? "입금 확인 · 확정" : "확정"}
                  </Button>
                )}
                {canCancel && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setPendingAction({ id: b.id, type: "cancel" })}
                    disabled={actingId === b.id}
                    className="text-destructive hover:text-destructive"
                    aria-label="예약 거절"
                  >
                    <XCircle className="h-3.5 w-3.5" />
                    거절
                  </Button>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="min-h-screen flex flex-col">
      <SiteHeader />
      <OpsBookingAlerts />

      <main className="flex-1 container mx-auto px-4 py-12 max-w-5xl">
        <div className="flex flex-wrap items-center gap-3 mb-8">
          <ShieldCheck className="h-7 w-7 text-gold" />
          <h1 className="font-display text-3xl font-semibold">관리자</h1>
          <Button variant="outline" size="sm" asChild>
            <Link to="/admin/content">놀이터 관리</Link>
          </Button>
          <Button variant="outline" asChild>
            <Link to="/admin/benefits">혜택 관리</Link>
          </Button>
          <Button variant="outline" asChild>
            <Link to="/admin/benefit-gifts">선물 이력</Link>
          </Button>
          <Button variant="outline" asChild>
            <Link to="/admin/videos">영상 관리</Link>
          </Button>
          <Button variant="outline" asChild>
            <Link to="/admin/events">이벤트 관리</Link>
          </Button>
          <Button variant="outline" asChild>
            <Link to="/admin/event-invites">초대 참여 관리</Link>
          </Button>
          <Button variant="outline" asChild>
            <Link to="/admin/counselor-coupons">상담사 쿠폰 관리</Link>
          </Button>
          <Button variant="outline" asChild>
            <Link to="/counselor-alerts">휴가·알림 관리</Link>
          </Button>
          <Button variant="outline" asChild>
            <Link to="/counselor-trial-deals">시험 특가 관리</Link>
          </Button>
          <Button variant="outline" asChild>
            <Link to="/admin/settlements">명세 검토</Link>
          </Button>
          <Button variant="outline" asChild>
            <Link to="/admin/question-requests">질문 의뢰 관리</Link>
          </Button>
          <Button variant="outline" size="sm" asChild>
            <Link to="/admin/publication">상담사 공개</Link>
          </Button>
          <Button variant="outline" size="sm" asChild>
            <Link to="/admin/community">커뮤니티 관리</Link>
          </Button>
          <Button variant="outline" size="sm" asChild>
            <Link to="/admin/questions">Q&A 관리</Link>
          </Button>
          <Button variant="outline" size="sm" asChild>
            <Link to="/admin/intent-moderation">전망·소원 관리</Link>
          </Button>
          <Button variant="outline" asChild>
            <Link to="/admin/link-reports">링크 신고 관리</Link>
          </Button>
          <Button variant="outline" size="sm" className="ml-auto" asChild>
            <Link to="/admin/customers">예약자 관리</Link>
          </Button>
          <Button variant="outline" size="sm" asChild>
            <Link to="/admin/support">고객 문의 관리</Link>
          </Button>
          <Button variant="outline" size="sm" asChild>
            <Link to="/admin/support-content">FAQ·공지·정책 관리</Link>
          </Button>
          <Button variant="outline" size="sm" asChild>
            <Link to="/admin/account-requests">회원 탈퇴 신청 검토</Link>
          </Button>
          <Button variant="outline" size="sm" asChild>
            <Link to="/admin/onboarding">입점 심사</Link>
          </Button>
          <Button variant="outline" size="sm" asChild>
            <Link to="/admin/news">소식 신고 관리</Link>
          </Button>
          <Button variant="outline" size="sm" asChild>
            <Link to="/admin/inquiry-reports">일반 문의 신고 관리</Link>
          </Button>
          <Button variant="outline" size="sm" asChild>
            <Link to="/counselor-profile">상담사 소개 관리</Link>
          </Button>
        </div>

        <WebhookFailuresCard />
        <div className="my-5 space-y-3">
          <Button variant="outline" onClick={() => setShowPaymentSandbox((v) => !v)}>
            격리 결제 테스트 {showPaymentSandbox ? "닫기" : "열기"}
          </Button>
          {showPaymentSandbox && <PaymentSandboxPanel admin />}
        </div>
        <div className="my-5 space-y-3">
          <Button variant="outline" onClick={() => setShowPolicyActions((v) => !v)}>
            차액·예외 취소·차단 검토 {showPolicyActions ? "닫기" : "열기"}
          </Button>
          {showPolicyActions && (
            <>
              <BookingPolicyActions admin />
              <ReviewModerationPanel />
              <div className="space-y-2">
                <Label htmlFor="admin-block-review">일정·차단 관계를 검토할 상담사 ID</Label>
                <Input
                  id="admin-block-review"
                  value={blockReviewId}
                  onChange={(e) => setBlockReviewId(e.target.value)}
                />
                <Button
                  variant="outline"
                  onClick={() => setSelectedBlockReview(blockReviewId)}
                  disabled={!/^[0-9a-f-]{36}$/.test(blockReviewId)}
                >
                  상담사 일정·차단 목록 검토
                </Button>
                {selectedBlockReview && (
                  <>
                    <TarotistDateSchedule
                      key={`dates-${selectedBlockReview}`}
                      tarotistId={selectedBlockReview}
                    />
                    <TarotistCustomerBlocks
                      key={selectedBlockReview}
                      tarotistId={selectedBlockReview}
                      adminReview
                    />
                  </>
                )}
              </div>
            </>
          )}
        </div>

        <Tabs defaultValue="pending" className="w-full">
          <TabsList className="bg-card/40 border border-gold/20 h-11 p-1 mb-6">
            <TabsTrigger
              value="all"
              className="data-[state=active]:bg-gold/15 data-[state=active]:text-gold px-4"
            >
              전체 예약 ({bookings.length})
            </TabsTrigger>
            <TabsTrigger
              value="pending"
              className="data-[state=active]:bg-gold/15 data-[state=active]:text-gold px-4"
            >
              입금 대기 ({pending.length})
            </TabsTrigger>
            <TabsTrigger
              value="reported"
              className="data-[state=active]:bg-gold/15 data-[state=active]:text-gold px-4"
            >
              입금 보고 ({reportedAll.length})
            </TabsTrigger>
            <TabsTrigger
              value="confirmed"
              className="data-[state=active]:bg-gold/15 data-[state=active]:text-gold px-4"
            >
              확정 ({confirmed.length})
            </TabsTrigger>
            <TabsTrigger
              value="others"
              className="data-[state=active]:bg-gold/15 data-[state=active]:text-gold px-4"
            >
              기타 ({others.length})
            </TabsTrigger>
            <TabsTrigger
              value="reschedule"
              className="data-[state=active]:bg-gold/15 data-[state=active]:text-gold px-4"
            >
              변경 요청 ({reschedulePending.length})
            </TabsTrigger>
            <TabsTrigger
              value="settings"
              className="data-[state=active]:bg-gold/15 data-[state=active]:text-gold px-4"
            >
              계좌 설정
            </TabsTrigger>
          </TabsList>

          <TabsContent value="all" className="space-y-3">
            {loading ? (
              <div className="flex justify-center py-10">
                <Loader2 className="h-6 w-6 animate-spin text-gold" />
              </div>
            ) : (
              <div className="space-y-4">
                {/* 필터 바 */}
                <div className="rounded-2xl border border-gold/20 bg-card/40 backdrop-blur-sm p-4 space-y-3">
                  <div className="flex flex-wrap items-end gap-3">
                    {/* 검색 */}
                    <div className="flex-1 min-w-[220px]">
                      <Label className="text-xs text-muted-foreground">검색</Label>
                      <div className="relative mt-1.5">
                        <SearchIcon className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                        <Input
                          value={allSearch}
                          onChange={(e) => setAllSearch(e.target.value)}
                          placeholder="예약자명, 입금자명, 메모, 선생님"
                          className="pl-9"
                        />
                      </div>
                    </div>
                    {/* 예약일 시작 */}
                    <div>
                      <Label className="text-xs text-muted-foreground">예약 시작일</Label>
                      <Popover>
                        <PopoverTrigger asChild>
                          <Button
                            variant="outline"
                            className={cn(
                              "mt-1.5 w-[160px] justify-start font-normal",
                              !allFrom && "text-muted-foreground",
                            )}
                          >
                            <CalendarIcon className="mr-2 h-4 w-4" />
                            {allFrom ? allFrom.toLocaleDateString("ko-KR") : "전체"}
                          </Button>
                        </PopoverTrigger>
                        <PopoverContent className="w-auto p-0" align="start">
                          <Calendar
                            mode="single"
                            selected={allFrom}
                            onSelect={setAllFrom}
                            initialFocus
                            className={cn("p-3 pointer-events-auto")}
                          />
                        </PopoverContent>
                      </Popover>
                    </div>
                    {/* 예약일 종료 */}
                    <div>
                      <Label className="text-xs text-muted-foreground">예약 종료일</Label>
                      <Popover>
                        <PopoverTrigger asChild>
                          <Button
                            variant="outline"
                            className={cn(
                              "mt-1.5 w-[160px] justify-start font-normal",
                              !allTo && "text-muted-foreground",
                            )}
                          >
                            <CalendarIcon className="mr-2 h-4 w-4" />
                            {allTo ? allTo.toLocaleDateString("ko-KR") : "전체"}
                          </Button>
                        </PopoverTrigger>
                        <PopoverContent className="w-auto p-0" align="start">
                          <Calendar
                            mode="single"
                            selected={allTo}
                            onSelect={setAllTo}
                            initialFocus
                            className={cn("p-3 pointer-events-auto")}
                          />
                        </PopoverContent>
                      </Popover>
                    </div>
                    {/* 타로 선생님 */}
                    <div>
                      <Label className="text-xs text-muted-foreground">타로 선생님</Label>
                      <Select value={allTarotist} onValueChange={setAllTarotist}>
                        <SelectTrigger className="mt-1.5 w-[160px]">
                          <SelectValue placeholder="전체" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="all">전체</SelectItem>
                          {tarotistOptions.map((name) => (
                            <SelectItem key={name} value={name}>
                              {name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    {/* 상태 */}
                    <div>
                      <Label className="text-xs text-muted-foreground">상태</Label>
                      <Select value={allStatus} onValueChange={setAllStatus}>
                        <SelectTrigger className="mt-1.5 w-[140px]">
                          <SelectValue placeholder="전체" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="all">전체</SelectItem>
                          <SelectItem value="pending_payment">입금 대기</SelectItem>
                          <SelectItem value="confirmed">확정</SelectItem>
                          <SelectItem value="cancelled">취소</SelectItem>
                          <SelectItem value="completed">완료</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    {allFiltersActive && (
                      <Button variant="ghost" size="sm" onClick={resetAllFilters}>
                        <XIcon className="h-3.5 w-3.5" />
                        초기화
                      </Button>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    총 {bookings.length}건 중{" "}
                    <span className="text-gold font-medium">{filteredBookings.length}건</span> 표시
                  </p>
                </div>
                {/* 테이블 */}
                {filteredBookings.length === 0 ? (
                  <div className="rounded-2xl border border-dashed border-gold/20 p-10 text-center text-muted-foreground">
                    조건에 맞는 예약이 없습니다.
                  </div>
                ) : (
                  <div className="rounded-2xl border border-gold/20 bg-card/40 backdrop-blur-sm overflow-hidden">
                    <div className="overflow-x-auto">
                      <Table>
                        <TableHeader>
                          <TableRow className="hover:bg-transparent border-gold/15">
                            <TableHead>예약자</TableHead>
                            <TableHead>입금자명</TableHead>
                            <TableHead>타로 선생님 / 일정</TableHead>
                            <TableHead className="text-right whitespace-nowrap">금액</TableHead>
                            <TableHead>상태</TableHead>
                            <TableHead className="text-right whitespace-nowrap">작업</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {filteredBookings.map((b) => {
                            const s = statusLabel(b.status);
                            return (
                              <TableRow key={b.id} className="border-gold/10 align-top">
                                <TableCell className="text-sm">
                                  {b.profiles?.display_name ?? "—"}
                                </TableCell>
                                <TableCell className="text-sm font-medium">
                                  {b.depositor_name ?? "미입력"}
                                </TableCell>
                                <TableCell className="text-sm">
                                  <p className="font-medium">{b.tarotists?.name ?? "—"}</p>
                                  <p className="text-xs text-muted-foreground mt-0.5">
                                    {formatDate(b.booking_date)} · {b.booking_time.slice(0, 5)}
                                  </p>
                                  <p className="text-xs text-muted-foreground mt-0.5">
                                    {b.party_size}명 · {b.duration_min}분
                                  </p>
                                </TableCell>
                                <TableCell className="text-right whitespace-nowrap text-sm text-gold font-semibold">
                                  {b.price.toLocaleString()}원
                                </TableCell>
                                <TableCell>
                                  <Badge variant="outline" className={s.className}>
                                    {s.label}
                                  </Badge>
                                </TableCell>
                                <TableCell className="text-right whitespace-nowrap">
                                  <div className="flex justify-end items-center gap-1.5">
                                    <Select
                                      value={b.status}
                                      onValueChange={(v) => changeStatus(b.id, v as BookingStatus)}
                                      disabled={actingId === b.id}
                                    >
                                      <SelectTrigger
                                        className="w-[130px] h-8 text-xs"
                                        data-testid={`all-status-${b.id}`}
                                      >
                                        <SelectValue />
                                      </SelectTrigger>
                                      <SelectContent>
                                        <SelectItem value="pending_payment">입금 대기</SelectItem>
                                        <SelectItem value="confirmed">확정</SelectItem>
                                        <SelectItem value="cancelled">취소</SelectItem>
                                      </SelectContent>
                                    </Select>
                                    {actingId === b.id && (
                                      <Loader2 className="h-3.5 w-3.5 animate-spin text-gold" />
                                    )}
                                  </div>
                                </TableCell>
                              </TableRow>
                            );
                          })}
                        </TableBody>
                      </Table>
                    </div>
                  </div>
                )}
              </div>
            )}
          </TabsContent>

          <TabsContent value="pending" className="space-y-3">
            {loading ? (
              <div className="flex justify-center py-10">
                <Loader2 className="h-6 w-6 animate-spin text-gold" />
              </div>
            ) : pending.length === 0 ? (
              <p className="text-muted-foreground text-center py-10">
                입금 대기 중인 예약이 없습니다.
              </p>
            ) : (
              pending.map((b) => renderCard(b, true))
            )}
          </TabsContent>

          <TabsContent value="reported">
            {loading ? (
              <div className="flex justify-center py-10">
                <Loader2 className="h-6 w-6 animate-spin text-gold" />
              </div>
            ) : reportedAll.length === 0 ? (
              <p className="text-muted-foreground text-center py-10">
                아직 입금 완료 보고가 없습니다.
              </p>
            ) : (
              <div className="space-y-4">
                {/* 필터 바 */}
                <div className="rounded-2xl border border-gold/20 bg-card/40 backdrop-blur-sm p-4 space-y-3">
                  <div className="flex flex-wrap items-end gap-3">
                    {/* 검색 */}
                    <div className="flex-1 min-w-[220px]">
                      <Label className="text-xs text-muted-foreground">검색</Label>
                      <div className="relative mt-1.5">
                        <SearchIcon className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                        <Input
                          value={reportSearch}
                          onChange={(e) => setReportSearch(e.target.value)}
                          placeholder="예약자명, 입금자명, 메모"
                          className="pl-9"
                        />
                      </div>
                    </div>

                    {/* 시작일 */}
                    <div>
                      <Label className="text-xs text-muted-foreground">보고 시작일</Label>
                      <Popover>
                        <PopoverTrigger asChild>
                          <Button
                            variant="outline"
                            className={cn(
                              "mt-1.5 w-[160px] justify-start font-normal",
                              !reportFrom && "text-muted-foreground",
                            )}
                          >
                            <CalendarIcon className="mr-2 h-4 w-4" />
                            {reportFrom ? reportFrom.toLocaleDateString("ko-KR") : "전체"}
                          </Button>
                        </PopoverTrigger>
                        <PopoverContent className="w-auto p-0" align="start">
                          <Calendar
                            mode="single"
                            selected={reportFrom}
                            onSelect={setReportFrom}
                            initialFocus
                            className={cn("p-3 pointer-events-auto")}
                          />
                        </PopoverContent>
                      </Popover>
                    </div>

                    {/* 종료일 */}
                    <div>
                      <Label className="text-xs text-muted-foreground">보고 종료일</Label>
                      <Popover>
                        <PopoverTrigger asChild>
                          <Button
                            variant="outline"
                            className={cn(
                              "mt-1.5 w-[160px] justify-start font-normal",
                              !reportTo && "text-muted-foreground",
                            )}
                          >
                            <CalendarIcon className="mr-2 h-4 w-4" />
                            {reportTo ? reportTo.toLocaleDateString("ko-KR") : "전체"}
                          </Button>
                        </PopoverTrigger>
                        <PopoverContent className="w-auto p-0" align="start">
                          <Calendar
                            mode="single"
                            selected={reportTo}
                            onSelect={setReportTo}
                            initialFocus
                            className={cn("p-3 pointer-events-auto")}
                          />
                        </PopoverContent>
                      </Popover>
                    </div>

                    {/* 타로 선생님 */}
                    <div>
                      <Label className="text-xs text-muted-foreground">타로 선생님</Label>
                      <Select value={reportTarotist} onValueChange={setReportTarotist}>
                        <SelectTrigger className="mt-1.5 w-[160px]">
                          <SelectValue placeholder="전체" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="all">전체</SelectItem>
                          {tarotistOptions.map((name) => (
                            <SelectItem key={name} value={name}>
                              {name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>

                    {/* 예약일 시작 */}
                    <div>
                      <Label className="text-xs text-muted-foreground">예약 시작일</Label>
                      <Popover>
                        <PopoverTrigger asChild>
                          <Button
                            variant="outline"
                            className={cn(
                              "mt-1.5 w-[160px] justify-start font-normal",
                              !bookingFrom && "text-muted-foreground",
                            )}
                          >
                            <CalendarIcon className="mr-2 h-4 w-4" />
                            {bookingFrom ? bookingFrom.toLocaleDateString("ko-KR") : "전체"}
                          </Button>
                        </PopoverTrigger>
                        <PopoverContent className="w-auto p-0" align="start">
                          <Calendar
                            mode="single"
                            selected={bookingFrom}
                            onSelect={setBookingFrom}
                            initialFocus
                            className={cn("p-3 pointer-events-auto")}
                          />
                        </PopoverContent>
                      </Popover>
                    </div>

                    {/* 예약일 종료 */}
                    <div>
                      <Label className="text-xs text-muted-foreground">예약 종료일</Label>
                      <Popover>
                        <PopoverTrigger asChild>
                          <Button
                            variant="outline"
                            className={cn(
                              "mt-1.5 w-[160px] justify-start font-normal",
                              !bookingTo && "text-muted-foreground",
                            )}
                          >
                            <CalendarIcon className="mr-2 h-4 w-4" />
                            {bookingTo ? bookingTo.toLocaleDateString("ko-KR") : "전체"}
                          </Button>
                        </PopoverTrigger>
                        <PopoverContent className="w-auto p-0" align="start">
                          <Calendar
                            mode="single"
                            selected={bookingTo}
                            onSelect={setBookingTo}
                            initialFocus
                            className={cn("p-3 pointer-events-auto")}
                          />
                        </PopoverContent>
                      </Popover>
                    </div>

                    {/* 예약 시간 범위 */}
                    <div>
                      <Label className="text-xs text-muted-foreground">예약 시작시간</Label>
                      <Input
                        type="time"
                        value={timeFrom}
                        onChange={(e) => setTimeFrom(e.target.value)}
                        className="mt-1.5 w-[130px]"
                      />
                    </div>
                    <div>
                      <Label className="text-xs text-muted-foreground">예약 종료시간</Label>
                      <Input
                        type="time"
                        value={timeTo}
                        onChange={(e) => setTimeTo(e.target.value)}
                        className="mt-1.5 w-[130px]"
                      />
                    </div>

                    {/* 상태 */}
                    <div>
                      <Label className="text-xs text-muted-foreground">상태</Label>
                      <Select value={reportStatus} onValueChange={setReportStatus}>
                        <SelectTrigger className="mt-1.5 w-[140px]">
                          <SelectValue placeholder="전체" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="all">전체</SelectItem>
                          <SelectItem value="pending_payment">입금 대기</SelectItem>
                          <SelectItem value="confirmed">확정</SelectItem>
                          <SelectItem value="cancelled">취소</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>

                    {reportFiltersActive && (
                      <Button variant="ghost" size="sm" onClick={resetReportFilters}>
                        <XIcon className="h-3.5 w-3.5" />
                        초기화
                      </Button>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    총 {reportedAll.length}건 중{" "}
                    <span className="text-gold font-medium">{reported.length}건</span> 표시
                  </p>
                  <TimezoneNoticeToggle />
                </div>

                {/* 표 */}
                {reported.length === 0 ? (
                  <div className="rounded-2xl border border-dashed border-gold/20 p-10 text-center text-muted-foreground">
                    조건에 맞는 입금 보고가 없습니다.
                  </div>
                ) : (
                  <div className="rounded-2xl border border-gold/20 bg-card/40 backdrop-blur-sm overflow-hidden">
                    <div className="flex items-center gap-2 px-5 py-3 border-b border-gold/15">
                      <Receipt className="h-4 w-4 text-gold" />
                      <p className="text-sm font-medium">사용자가 입금 완료를 보고한 예약 목록</p>
                    </div>
                    <div className="overflow-x-auto">
                      <Table>
                        <TableHeader>
                          <TableRow className="hover:bg-transparent border-gold/15">
                            <TableHead className="whitespace-nowrap">보고 시각</TableHead>
                            <TableHead>예약자</TableHead>
                            <TableHead>입금자명</TableHead>
                            <TableHead>타로 선생님 / 일정</TableHead>
                            <TableHead className="text-right whitespace-nowrap">금액</TableHead>
                            <TableHead>메모</TableHead>
                            <TableHead className="whitespace-nowrap">상태</TableHead>
                            <TableHead className="text-right whitespace-nowrap">작업</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {reported.map((b) => {
                            const s = statusLabel(b.status);
                            return (
                              <TableRow key={b.id} className="border-gold/10 align-top">
                                <TableCell className="whitespace-nowrap text-sm text-muted-foreground">
                                  {b.paid_at ? formatDateTime(b.paid_at) : "—"}
                                </TableCell>
                                <TableCell className="text-sm">
                                  {b.profiles?.display_name ?? "—"}
                                </TableCell>
                                <TableCell className="text-sm font-medium">
                                  {b.depositor_name ?? "미입력"}
                                </TableCell>
                                <TableCell className="text-sm">
                                  <p className="font-medium">{b.tarotists?.name ?? "—"}</p>
                                  <p className="text-xs text-muted-foreground mt-0.5">
                                    {formatDate(b.booking_date)} · {b.booking_time.slice(0, 5)}
                                  </p>
                                  <p className="text-xs text-muted-foreground mt-0.5">
                                    {b.party_size}명 · {b.duration_min}분
                                  </p>
                                </TableCell>
                                <TableCell className="text-right whitespace-nowrap text-sm text-gold font-semibold">
                                  {b.price.toLocaleString()}원
                                </TableCell>
                                <TableCell className="text-sm max-w-[260px]">
                                  {b.memo ? (
                                    <p className="whitespace-pre-line text-muted-foreground">
                                      {b.memo}
                                    </p>
                                  ) : (
                                    <span className="text-muted-foreground/60">—</span>
                                  )}
                                </TableCell>
                                <TableCell>
                                  <Badge variant="outline" className={s.className}>
                                    {s.label}
                                  </Badge>
                                </TableCell>
                                <TableCell className="text-right whitespace-nowrap">
                                  <div className="flex justify-end items-center gap-1.5">
                                    <Select
                                      value={b.status}
                                      onValueChange={(v) => changeStatus(b.id, v as BookingStatus)}
                                      disabled={actingId === b.id}
                                    >
                                      <SelectTrigger
                                        className="w-[130px] h-8 text-xs"
                                        data-testid={`report-status-${b.id}`}
                                      >
                                        <SelectValue />
                                      </SelectTrigger>
                                      <SelectContent>
                                        <SelectItem value="pending_payment">입금 대기</SelectItem>
                                        <SelectItem value="confirmed">확정</SelectItem>
                                        <SelectItem value="cancelled">취소</SelectItem>
                                      </SelectContent>
                                    </Select>
                                    {actingId === b.id && (
                                      <Loader2 className="h-3.5 w-3.5 animate-spin text-gold" />
                                    )}
                                  </div>
                                </TableCell>
                              </TableRow>
                            );
                          })}
                        </TableBody>
                      </Table>
                    </div>
                  </div>
                )}
              </div>
            )}
          </TabsContent>

          <TabsContent value="confirmed" className="space-y-3">
            {confirmed.length === 0 ? (
              <p className="text-muted-foreground text-center py-10">확정된 예약이 없습니다.</p>
            ) : (
              confirmed.map((b) => renderCard(b, true))
            )}
          </TabsContent>

          <TabsContent value="others" className="space-y-3">
            {others.length === 0 ? (
              <p className="text-muted-foreground text-center py-10">기타 상태 예약이 없습니다.</p>
            ) : (
              others.map((b) => renderCard(b, true))
            )}
          </TabsContent>

          <TabsContent value="reschedule" className="space-y-3">
            {reschedulePending.length === 0 ? (
              <p className="text-muted-foreground text-center py-10">
                대기 중인 변경 요청이 없습니다.
              </p>
            ) : (
              reschedulePending.map((b) => (
                <div
                  key={b.id}
                  className="rounded-2xl border border-blue-500/30 bg-card/40 backdrop-blur-sm p-5"
                >
                  <div className="flex items-start justify-between flex-wrap gap-4">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 mb-2">
                        <span className="text-xs px-2 py-0.5 rounded-md border bg-blue-500/15 text-blue-300 border-blue-500/40">
                          변경 요청 대기
                        </span>
                        {b.reschedule_requested_at && (
                          <span className="text-xs text-muted-foreground">
                            요청일 {new Date(b.reschedule_requested_at).toLocaleString("ko-KR")}
                          </span>
                        )}
                      </div>
                      <p className="font-display text-base font-semibold mb-1">
                        {b.profiles?.display_name ?? "익명"} · {b.tarotists?.name}
                      </p>
                      <p className="text-sm text-muted-foreground">
                        현재 예약: {formatDate(b.booking_date)} · {b.booking_time.slice(0, 5)}
                      </p>
                      <p className="text-sm text-muted-foreground">
                        {b.party_size}명 · {b.duration_min}분 · {b.price.toLocaleString()}원
                      </p>
                      <p className="text-sm text-blue-300 mt-1">
                        요청 시간:{" "}
                        {b.pending_reschedule_date && formatDate(b.pending_reschedule_date)} ·{" "}
                        {b.pending_reschedule_time?.slice(0, 5)}
                      </p>
                    </div>
                    <div className="flex gap-2">
                      <Button
                        variant="gold"
                        size="sm"
                        onClick={() => approveReschedule(b.id)}
                        disabled={actingId === b.id}
                      >
                        {actingId === b.id && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                        승인
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => rejectReschedule(b.id)}
                        disabled={actingId === b.id}
                        className="text-destructive hover:text-destructive"
                      >
                        반려
                      </Button>
                    </div>
                  </div>
                </div>
              ))
            )}
          </TabsContent>

          <TabsContent value="settings">
            <div className="rounded-2xl border border-gold/20 bg-card/40 backdrop-blur-sm p-6 mb-4 max-w-xl">
              <h3 className="font-medium mb-1">알림 테스트</h3>
              <p className="text-sm text-muted-foreground mb-3">
                내 계정으로 테스트 알림을 발송해 우측 상단 종 아이콘에서 확인할 수 있어요.
              </p>
              <Button variant="outline" onClick={sendTestNotification} disabled={sendingTest}>
                {sendingTest ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                테스트 알림 보내기
              </Button>
            </div>
            <div className="rounded-2xl border border-gold/20 bg-card/40 backdrop-blur-sm p-6 mb-4 max-w-xl">
              <h3 className="font-medium mb-1">일정 미리보기 표시 상태</h3>
              <p className="text-sm text-muted-foreground mb-3">
                상담사 일정 미리보기에서 표시할 예약 상태입니다. 이 설정은 실제 예약 가능 여부를
                바꾸지 않습니다. 취소된 예약을 제외한 기존 상담 시간에는 중복 예약할 수 없습니다.
              </p>
              <div className="flex flex-wrap gap-2 mb-4">
                {ALL_BOOKING_STATUSES.map((s) => {
                  const active = blockingStatuses.includes(s);
                  return (
                    <button
                      key={s}
                      type="button"
                      onClick={() => toggleBlocking(s)}
                      className={`text-xs px-3 py-1.5 rounded-full border transition-all ${
                        active
                          ? "border-gold bg-gold/20 text-gold"
                          : "border-border bg-muted/20 text-muted-foreground hover:border-gold/40"
                      }`}
                    >
                      {active ? "✓ " : ""}
                      {STATUS_LABEL[s]}
                    </button>
                  );
                })}
              </div>
              <Button variant="hero" onClick={saveBlockingStatuses} disabled={savingBlocking}>
                {savingBlocking ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Save className="h-4 w-4" />
                )}
                저장
              </Button>
            </div>
            <div className="rounded-2xl border border-gold/20 bg-card/40 backdrop-blur-sm p-6 mb-4 max-w-xl">
              <h3 className="font-medium mb-1">입금 보고와 취소 처리</h3>
              <p className="text-sm text-muted-foreground">
                취소가 완료된 예약에는 입금 보고를 할 수 없습니다. 입금 보고 후 취소 조건을 충족해
                취소하면 기존 입금 내역과 환불 대상 금액이 보존됩니다. 실제 환불 송금은 별도 확인이
                필요합니다. 현재 예약 처리에 적용되지 않는 우선순위 선택 기능은 제공하지 않습니다.
              </p>
            </div>
            {settings ? (
              <div className="rounded-2xl border border-gold/20 bg-card/40 backdrop-blur-sm p-6 space-y-4 max-w-xl">
                <div>
                  <Label htmlFor="bank">은행명</Label>
                  <Input
                    id="bank"
                    value={settings.bank_name}
                    onChange={(e) => setSettings({ ...settings, bank_name: e.target.value })}
                    className="mt-1.5"
                  />
                </div>
                <div>
                  <Label htmlFor="account">계좌번호</Label>
                  <Input
                    id="account"
                    value={settings.account_number}
                    onChange={(e) => setSettings({ ...settings, account_number: e.target.value })}
                    className="mt-1.5"
                  />
                </div>
                <div>
                  <Label htmlFor="holder">예금주</Label>
                  <Input
                    id="holder"
                    value={settings.account_holder}
                    onChange={(e) => setSettings({ ...settings, account_holder: e.target.value })}
                    className="mt-1.5"
                  />
                </div>
                <div>
                  <Label htmlFor="toss">토스 송금 링크 (선택)</Label>
                  <Input
                    id="toss"
                    value={settings.toss_link ?? ""}
                    onChange={(e) => setSettings({ ...settings, toss_link: e.target.value })}
                    placeholder="https://toss.me/..."
                    className="mt-1.5"
                  />
                </div>
                <div>
                  <Label htmlFor="instructions">안내 문구</Label>
                  <Textarea
                    id="instructions"
                    rows={4}
                    value={settings.instructions ?? ""}
                    onChange={(e) => setSettings({ ...settings, instructions: e.target.value })}
                    className="mt-1.5"
                  />
                </div>
                <Button
                  variant="hero"
                  onClick={saveSettings}
                  disabled={savingSettings}
                  className="w-full"
                >
                  {savingSettings ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Save className="h-4 w-4" />
                  )}
                  저장
                </Button>
              </div>
            ) : (
              <p className="text-muted-foreground">계좌 정보가 없습니다.</p>
            )}
          </TabsContent>
        </Tabs>
      </main>

      <SiteFooter />
      <AlertDialog
        open={pendingAction !== null}
        onOpenChange={(open) => {
          if (!open && !actingId) setPendingAction(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {pendingAction?.type === "confirm" ? "예약을 확정할까요?" : "예약을 거절할까요?"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {pendingAction?.type === "confirm"
                ? "입금이 확인되었음을 전제로 예약을 확정 처리합니다. 이후 사용자에게 확정 상태로 표시됩니다."
                : "예약이 취소(거절) 상태로 변경됩니다. 사용자는 예약이 진행되지 않음을 확인하게 됩니다."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={actingId !== null}>취소</AlertDialogCancel>
            <AlertDialogAction
              disabled={actingId !== null}
              aria-busy={actingId !== null}
              className={
                pendingAction?.type === "cancel"
                  ? "bg-destructive text-destructive-foreground hover:bg-destructive/90"
                  : undefined
              }
              onClick={async (e) => {
                e.preventDefault();
                if (!pendingAction) return;
                const { id, type } = pendingAction;
                if (type === "confirm") await confirmPaid(id);
                else await cancelBooking(id);
                setPendingAction(null);
              }}
            >
              {actingId !== null && <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />}
              {pendingAction?.type === "confirm"
                ? actingId !== null
                  ? "확정 중…"
                  : "확정"
                : actingId !== null
                  ? "거절 중…"
                  : "거절"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function TimezoneNotice() {
  const [info, setInfo] = useState<{ tz: string; offset: string; example: string } | null>(null);

  useEffect(() => {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "(알 수 없음)";
    const offsetMin = -new Date().getTimezoneOffset();
    const sign = offsetMin >= 0 ? "+" : "-";
    const abs = Math.abs(offsetMin);
    const hh = String(Math.floor(abs / 60)).padStart(2, "0");
    const mm = String(abs % 60).padStart(2, "0");
    const offset = `UTC${sign}${hh}:${mm}`;

    // 예시: 로컬 자정에 해당하는 UTC 시각 (오늘 0시 → UTC)
    const localMidnight = new Date();
    localMidnight.setHours(0, 0, 0, 0);
    const utcStr = localMidnight.toISOString().replace(".000Z", "Z");
    const localStr = `${localMidnight.getFullYear()}-${String(localMidnight.getMonth() + 1).padStart(2, "0")}-${String(localMidnight.getDate()).padStart(2, "0")} 00:00`;
    const example = `예: 현지 ${localStr} (하루 시작) = UTC ${utcStr}`;

    setInfo({ tz, offset, example });
  }, []);

  if (!info) return null;
  return (
    <p className="text-xs text-muted-foreground">
      현재 브라우저 시간대: <span className="font-medium">{info.tz}</span> ({info.offset}) ·{" "}
      {info.example}
    </p>
  );
}

function TimezoneNoticeToggle() {
  const STORAGE_KEY = "admin:timezoneNoticeOpen";
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  const [defaultOpen, setDefaultOpen] = useState<boolean | null>(null);
  const [savingDefault, setSavingDefault] = useState(false);
  const [initialized, setInitialized] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const init = async () => {
      // Read session-level override from localStorage first.
      let stored: string | null = null;
      if (typeof window !== "undefined") {
        try {
          stored = window.localStorage.getItem(STORAGE_KEY);
        } catch {
          // ignore storage access errors
        }
      }

      // Then load this admin's saved default from the database.
      let dbDefault: boolean | null = null;
      if (user) {
        const { data } = await supabase
          .from("user_preferences")
          .select("admin_timezone_notice_default_open")
          .eq("user_id", user.id)
          .maybeSingle();
        if (data && typeof data.admin_timezone_notice_default_open === "boolean") {
          dbDefault = data.admin_timezone_notice_default_open;
        }
      }

      if (cancelled) return;
      setDefaultOpen(dbDefault);
      // Session override (localStorage) takes precedence; otherwise fall back
      // to the admin's saved default; otherwise collapsed.
      if (stored === "true" || stored === "false") {
        setOpen(stored === "true");
      } else if (dbDefault !== null) {
        setOpen(dbDefault);
      }
      setInitialized(true);
    };
    void init();
    return () => {
      cancelled = true;
    };
  }, [user]);

  useEffect(() => {
    if (!initialized) return;
    if (typeof window === "undefined") return;
    try {
      window.localStorage.setItem(STORAGE_KEY, String(open));
    } catch {
      // ignore
    }
  }, [open, initialized]);

  const saveAsDefault = async () => {
    if (!user) {
      toast.error("로그인 정보를 확인할 수 없습니다.");
      return;
    }
    setSavingDefault(true);
    const { error } = await supabase
      .from("user_preferences")
      .upsert(
        { user_id: user.id, admin_timezone_notice_default_open: open },
        { onConflict: "user_id" },
      );
    setSavingDefault(false);
    if (error) {
      toast.error("기본값 저장에 실패했습니다.");
      return;
    }
    setDefaultOpen(open);
    toast.success(
      open
        ? "앞으로 시간대 안내가 기본 펼침 상태로 표시됩니다."
        : "앞으로 시간대 안내가 기본 접힘 상태로 표시됩니다.",
    );
  };

  const isDefault = defaultOpen === open;
  const isAlreadyInitialDefault = (defaultOpen ?? false) === false;

  const resetDefault = async () => {
    if (!user) {
      toast.error("로그인 정보를 확인할 수 없습니다.");
      return;
    }
    setSavingDefault(true);
    const { error } = await supabase
      .from("user_preferences")
      .upsert(
        { user_id: user.id, admin_timezone_notice_default_open: false },
        { onConflict: "user_id" },
      );
    setSavingDefault(false);
    if (error) {
      toast.error("기본값 초기화에 실패했습니다.");
      return;
    }
    setDefaultOpen(false);
    // Also clear the per-browser session override so this browser immediately
    // reflects the reset default instead of staying expanded from localStorage.
    if (typeof window !== "undefined") {
      try {
        window.localStorage.removeItem(STORAGE_KEY);
      } catch {
        // ignore
      }
    }
    setOpen(false);
    toast.success("시간대 안내 기본값이 접힘 상태로 초기화되었습니다.");
  };

  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
          aria-expanded={open}
        >
          {open ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
          날짜 필터 시간대 안내 {open ? "숨기기" : "보기"}
        </button>
        {open && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={saveAsDefault}
              disabled={savingDefault || isDefault}
              className="text-xs text-gold hover:underline disabled:text-muted-foreground disabled:no-underline disabled:cursor-not-allowed"
              aria-label="현재 펼침 상태를 기본값으로 저장"
            >
              {isDefault
                ? `현재 기본값: ${open ? "펼침" : "접힘"}`
                : savingDefault
                  ? "저장 중…"
                  : `기본값을 "${open ? "펼침" : "접힘"}"으로 저장`}
            </button>
            <button
              type="button"
              onClick={resetDefault}
              disabled={savingDefault || isAlreadyInitialDefault}
              className="text-xs text-muted-foreground hover:text-foreground hover:underline disabled:opacity-50 disabled:no-underline disabled:cursor-not-allowed"
              aria-label="시간대 안내 기본값을 초기(접힘) 상태로 되돌리기"
            >
              기본값 초기화
            </button>
          </div>
        )}
      </div>
      {open && (
        <div className="space-y-1 pl-4 border-l border-gold/20">
          <p className="text-xs text-muted-foreground">
            ※ 날짜 필터는 보고 있는 기기의 로컬 시간대(현지 날짜) 기준으로 적용됩니다.
          </p>
          <TimezoneNotice />
        </div>
      )}
    </div>
  );
}
