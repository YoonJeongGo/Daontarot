import { safeActionError } from "@/lib/action-error";
import { createFileRoute, defaultStringifySearch, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Loader2,
  Plus,
  Trash2,
  Clock,
  Save,
  CheckCircle2,
  Circle,
  ArrowRight,
  Search,
  Download,
} from "lucide-react";
import { SiteHeader } from "@/components/site-header";
import { SiteFooter } from "@/components/site-footer";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@/components/ui/select";
import { Calendar } from "@/components/ui/calendar";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/utils";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";
import { toast } from "@/lib/toast-dedupe";
import type { Tables } from "@/integrations/supabase/types";
import { escapeCsvCell, escapeExportHtml, openSafePrintPreview } from "@/lib/export-safety";
import { CounselorBookingOption } from "@/components/counselor-booking-option";
import { CounselorChatTrialOffer } from "@/components/counselor-chat-trial-offer";
import { ChatTrialHistory } from "@/components/reserve/chat-trial-history";
import { TarotistDateSchedule } from "@/components/tarotist-date-schedule";
import { TarotistCustomerBlocks } from "@/components/tarotist-customer-blocks";
import { TarotistReviewWorkspace } from "@/components/tarotist-reviews";
import { TarotistPresence } from "@/components/tarotist-presence";
import { applyDateAvailability, kstCalendarDay } from "@/lib/booking-slots";
import { loadDateScheduleRules, type DatedScheduleRule } from "@/lib/use-date-schedule-rules";
import { loadCounselorSchedulePreview, type SchedulePreviewSlot } from "@/lib/schedule-preview";
import { availabilitySearch } from "@/lib/counselor-bookings";

export const Route = createFileRoute("/tarotist-availability")({
  validateSearch: availabilitySearch,
  head: () => ({
    meta: [
      { title: "가용시간 관리 — 다온신타로" },
      { name: "robots", content: "noindex,nofollow" },
    ],
  }),
  component: AvailabilityPage,
});

type AvailabilityRow = {
  id: string;
  tarotist_id: string;
  day_of_week: number;
  start_time: string;
  end_time: string;
  slot_duration_min: number;
  is_active: boolean;
};

type TarotistRow = { id: string; name: string; ownerId: string };

const DAY_NAMES = ["일", "월", "화", "수", "목", "금", "토"];

// 기간 내보내기 실패 원인 분류 및 상세 도움말
type ExportFailKind = "popup" | "daily" | "network" | "empty" | "unknown";

const EXPORT_HELP: Record<
  ExportFailKind,
  {
    title: string;
    summary: string;
    steps: string[];
    docHref?: string;
    allowRetry: boolean;
  }
> = {
  popup: {
    title: "팝업 차단으로 PDF 창을 열 수 없습니다",
    summary: "브라우저가 새 창 열기를 차단했기 때문에 PDF 미리보기 창이 표시되지 않았습니다.",
    steps: [
      "주소창 오른쪽의 팝업 차단 아이콘을 클릭하고 이 사이트에 대해 '항상 허용'을 선택하세요.",
      "Safari: 설정 › 웹사이트 › 팝업 윈도우에서 이 사이트를 '허용'으로 변경하세요.",
      "Chrome: 설정 › 개인정보 및 보안 › 사이트 설정 › 팝업 및 리디렉션에서 이 사이트를 허용하세요.",
      "팝업을 허용한 후 다시 'PDF 내보내기' 버튼을 눌러 주세요.",
    ],
    allowRetry: true,
  },
  daily: {
    title: "일부 일자의 데이터 처리 중 오류가 발생했습니다",
    summary:
      "선택한 기간 중 특정 날짜의 예약/시간대 데이터를 변환하는 과정에서 오류가 발생했습니다.",
    steps: [
      "토스트에 표시된 일자(YYYY-MM-DD)의 예약 목록을 확인해 잘못된 데이터가 없는지 점검하세요.",
      "기간을 좁혀(예: 7일) 다시 내보내 어떤 날짜에서 오류가 재발하는지 좁혀 보세요.",
      "필터(예약자/상태/시간대)를 단순화해서 다시 시도해 주세요.",
      "문제가 반복되면 해당 일자의 시간을 그대로 캡처해 고객 지원팀에 전달해 주세요.",
    ],
    allowRetry: true,
  },
  network: {
    title: "네트워크 또는 서버 오류로 내보내기에 실패했습니다",
    summary: "데이터를 불러오는 중 네트워크 연결이 끊기거나 서버가 일시적으로 응답하지 않았습니다.",
    steps: [
      "인터넷 연결 상태(Wi-Fi/모바일)를 확인하세요.",
      "VPN/사내 프록시를 사용 중이라면 일시적으로 해제 후 다시 시도해 주세요.",
      "잠시(약 1분) 기다린 뒤 '재시도' 버튼을 눌러 주세요.",
      "문제가 5분 이상 지속되면 서비스 상태 페이지를 확인하거나 고객 지원팀에 문의해 주세요.",
    ],
    allowRetry: true,
  },
  empty: {
    title: "조건에 맞는 일정이 없습니다",
    summary: "선택한 기간과 필터 조건을 모두 만족하는 일정이 없어 파일을 생성하지 않았습니다.",
    steps: [
      "기간(시작일~종료일)을 더 넓혀 주세요.",
      "예약자 검색어를 비우거나 일부만 입력해 보세요.",
      "'상태' 필터를 '전체'로, 시간대 필터를 해제한 후 다시 시도해 주세요.",
    ],
    allowRetry: false,
  },
  unknown: {
    title: "알 수 없는 오류로 내보내기에 실패했습니다",
    summary: "분류되지 않은 오류가 발생했습니다. 토스트의 원인 메시지를 함께 확인해 주세요.",
    steps: [
      "페이지를 새로고침한 뒤 다시 시도해 주세요.",
      "다른 브라우저(Chrome/Safari)에서 동일한 오류가 발생하는지 확인해 주세요.",
      "원인 메시지를 캡처해 고객 지원팀에 전달해 주세요.",
    ],
    allowRetry: true,
  },
};

const classifyExportError = (reason: string, explicit?: ExportFailKind): ExportFailKind => {
  if (explicit) return explicit;
  const r = reason.toLowerCase();
  if (r.includes("팝업") || r.includes("popup") || r.includes("pdf 창")) return "popup";
  if (
    r.includes("networkerror") ||
    r.includes("failed to fetch") ||
    r.includes("network") ||
    r.includes("timeout") ||
    r.includes("타임아웃") ||
    r.includes("503") ||
    r.includes("502") ||
    r.includes("500") ||
    r.includes("서버") ||
    r.includes("service_unavailable")
  ) {
    return "network";
  }
  if (reason.includes("처리 중 오류")) return "daily";
  return "unknown";
};

// 예약 상태 한글 라벨 (BLOCKING 표시용)
const STATUS_LABEL: Record<string, string> = {
  pending_payment: "입금대기",
  confirmed: "확정",
  completed: "완료",
  cancelled: "취소",
  refunded: "환불",
};

function AvailabilityPage() {
  const { user } = useAuth();
  const { profile, view, date } = Route.useSearch();
  return (
    <AvailabilityWorkspace
      key={`${user?.id ?? "guest"}:${profile ?? "list"}:${view ?? "schedule"}`}
      selectedId={profile}
      requestedDate={date}
      reviewsOnly={view === "reviews"}
    />
  );
}

function AvailabilityWorkspace({
  selectedId,
  requestedDate,
  reviewsOnly,
}: {
  selectedId?: string;
  requestedDate?: string;
  reviewsOnly: boolean;
}) {
  const { user, loading: authLoading } = useAuth();
  const ownerId = user?.id;
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const accountRef = useRef(user?.id);
  accountRef.current = user?.id;
  const navigate = useNavigate();
  const [tarotist, setTarotist] = useState<TarotistRow | null>(null);
  const [profiles, setProfiles] = useState<TarotistRow[]>([]);
  const [loadError, setLoadError] = useState(false);
  const [retry, setRetry] = useState(0);
  const [rows, setRows] = useState<AvailabilityRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [stats, setStats] = useState<{ total: number; paid: number; completed: number }>({
    total: 0,
    paid: 0,
    completed: 0,
  });

  // 상담사가 실시간으로 추적할 상태 선택 (기본: 모두 선택, localStorage에서 복원)
  const TRACKED_EVENTS_STORAGE_KEY = "tarotist-availability:tracked-events";
  const [trackedEvents, setTrackedEvents] = useState<{
    created: boolean;
    paid: boolean;
    completed: boolean;
  }>(() => {
    if (typeof window === "undefined") {
      return { created: true, paid: true, completed: true };
    }
    try {
      const raw = window.localStorage.getItem(TRACKED_EVENTS_STORAGE_KEY);
      if (!raw) return { created: true, paid: true, completed: true };
      const parsed = JSON.parse(raw);
      return {
        created: typeof parsed?.created === "boolean" ? parsed.created : true,
        paid: typeof parsed?.paid === "boolean" ? parsed.paid : true,
        completed: typeof parsed?.completed === "boolean" ? parsed.completed : true,
      };
    } catch {
      return { created: true, paid: true, completed: true };
    }
  });

  // 선택이 바뀌면 localStorage에 저장
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      window.localStorage.setItem(TRACKED_EVENTS_STORAGE_KEY, JSON.stringify(trackedEvents));
    } catch {
      // 저장 실패는 무시
    }
  }, [trackedEvents]);

  // 새 행 입력 폼
  const [newDay, setNewDay] = useState<string>("1");
  const [newStart, setNewStart] = useState("10:00");
  const [newEnd, setNewEnd] = useState("18:00");
  const [newDuration, setNewDuration] = useState<string>("60");

  const refreshStats = async (tarotistId: string) => {
    const requestedAccount = accountRef.current;
    const { data: s } = await supabase.rpc("get_tarotist_booking_stats", {
      _tarotist_id: tarotistId,
    });
    const row = Array.isArray(s) ? s[0] : s;
    if (!active.current || requestedAccount !== accountRef.current) return;
    if (row) {
      setStats({
        total: Number(row.total_bookings ?? 0),
        paid: Number(row.paid_bookings ?? 0),
        completed: Number(row.completed_bookings ?? 0),
      });
    }
  };

  useEffect(() => {
    if (authLoading) return;
    let cancelled = false;
    setTarotist(null);
    setProfiles([]);
    setLoadError(false);
    setRows([]);
    setStats({ total: 0, paid: 0, completed: 0 });
    if (!ownerId) {
      navigate({
        to: "/login",
        search: {
          redirectTo:
            "/tarotist-availability" +
            defaultStringifySearch({
              profile: selectedId,
              view: reviewsOnly ? "reviews" : undefined,
              date: requestedDate,
            }),
        },
      });
      return;
    }
    const load = async () => {
      setLoading(true);
      const { data, error } = await supabase
        .from("tarotists")
        .select("id, name, user_id")
        .eq("user_id", ownerId)
        .order("name")
        .order("id");
      if (cancelled) return;
      if (error || !data || data.some((row) => row.user_id !== ownerId)) {
        throw new Error("PROFILE_LOOKUP_FAILED");
      }
      const owned = data.map(({ id, name }) => ({ id, name, ownerId }));
      setProfiles(owned);
      const t = selectedId
        ? owned.find((row) => row.id === selectedId)
        : owned.length === 1
          ? owned[0]
          : null;
      if (!t) {
        setLoading(false);
        return;
      }
      if (reviewsOnly) {
        setTarotist(t);
        setLoading(false);
        return;
      }
      const { data: avail, error: scheduleError } = await supabase
        .from("tarotist_availability")
        .select("id, tarotist_id, day_of_week, start_time, end_time, slot_duration_min, is_active")
        .eq("tarotist_id", t.id)
        .order("day_of_week")
        .order("start_time");
      if (cancelled) return;
      if (scheduleError || !avail) throw new Error("SCHEDULE_LOOKUP_FAILED");
      setTarotist(t);
      setRows((avail ?? []) as AvailabilityRow[]);
      await refreshStats(t.id);
      if (cancelled) return;
      setLoading(false);
    };
    void load().catch(() => {
      if (!cancelled) {
        setLoadError(true);
        setLoading(false);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [ownerId, authLoading, navigate, selectedId, retry, reviewsOnly, requestedDate]);

  // 본인 예약 변경 중, 상담사가 선택한 상태에 대해서만 통계 실시간 갱신
  useEffect(() => {
    if (!tarotist || reviewsOnly) return;
    // 아무 것도 선택되지 않았으면 구독하지 않음
    if (!trackedEvents.created && !trackedEvents.paid && !trackedEvents.completed) {
      return;
    }
    const channel = supabase
      .channel(`tarotist-bookings-${tarotist.id}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "bookings",
          filter: `tarotist_id=eq.${tarotist.id}`,
        },
        (payload) => {
          const newStatus = (payload.new as Partial<Tables<"bookings">>).status;
          const oldStatus = (payload.old as Partial<Tables<"bookings">>).status;
          const eventType = payload?.eventType;

          // 예약 생성: INSERT 이벤트
          const isCreated = eventType === "INSERT";
          // 입금 확인: status 가 confirmed 로 전환되는 경우
          const isPaid =
            eventType === "UPDATE" && newStatus === "confirmed" && oldStatus !== "confirmed";
          // 완료: status 가 completed 로 전환되는 경우
          const isCompleted =
            (eventType === "UPDATE" || eventType === "INSERT") &&
            newStatus === "completed" &&
            oldStatus !== "completed";

          const shouldRefresh =
            (isCreated && trackedEvents.created) ||
            (isPaid && trackedEvents.paid) ||
            (isCompleted && trackedEvents.completed);

          if (shouldRefresh) {
            refreshStats(tarotist.id);
          }
        },
      )
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [tarotist, trackedEvents, reviewsOnly]);

  const addRow = async () => {
    if (!tarotist) return;
    if (newEnd <= newStart) {
      toast.error("종료시간은 시작시간보다 늦어야 합니다");
      return;
    }
    setSaving(true);
    const { data, error } = await supabase
      .from("tarotist_availability")
      .insert({
        tarotist_id: tarotist.id,
        day_of_week: Number(newDay),
        start_time: newStart,
        end_time: newEnd,
        slot_duration_min: Number(newDuration),
        is_active: true,
      })
      .select()
      .single();
    if (!active.current) return;
    setSaving(false);
    if (error) {
      toast.error(safeActionError(error, "일정을 추가하지 못했습니다."));
      return;
    }
    setRows((prev) =>
      [...prev, data as AvailabilityRow].sort(
        (a, b) => a.day_of_week - b.day_of_week || a.start_time.localeCompare(b.start_time),
      ),
    );
    toast.success("가용시간이 추가되었습니다");
  };

  const removeRow = async (id: string) => {
    const { error } = await supabase.from("tarotist_availability").delete().eq("id", id);
    if (!active.current) return;
    if (error) {
      toast.error(safeActionError(error, "일정을 삭제하지 못했습니다."));
      return;
    }
    setRows((prev) => prev.filter((r) => r.id !== id));
    toast.success("삭제되었습니다");
  };

  const toggleActive = async (row: AvailabilityRow) => {
    const { error } = await supabase
      .from("tarotist_availability")
      .update({ is_active: !row.is_active })
      .eq("id", row.id);
    if (!active.current) return;
    if (error) {
      toast.error(safeActionError(error, "일정을 변경하지 못했습니다."));
      return;
    }
    setRows((prev) => prev.map((r) => (r.id === row.id ? { ...r, is_active: !row.is_active } : r)));
  };

  const updateRow = async (
    id: string,
    patch: {
      start_time?: string;
      end_time?: string;
      slot_duration_min?: number;
      day_of_week?: number;
    },
  ) => {
    const current = rows.find((r) => r.id === id);
    if (!current) return;
    const next = { ...current, ...patch };
    if (next.end_time <= next.start_time) {
      toast.error("종료시간은 시작시간보다 늦어야 합니다");
      return;
    }
    const { error } = await supabase.from("tarotist_availability").update(patch).eq("id", id);
    if (!active.current) return;
    if (error) {
      toast.error(safeActionError(error, "일정을 변경하지 못했습니다."));
      return;
    }
    setRows((prev) =>
      prev
        .map((r) => (r.id === id ? next : r))
        .sort((a, b) => a.day_of_week - b.day_of_week || a.start_time.localeCompare(b.start_time)),
    );
    toast.success("변경되었습니다");
  };

  if (authLoading || loading) {
    return (
      <div className="min-h-screen flex flex-col">
        <SiteHeader teacherPage />
        <main className="flex-1 flex items-center justify-center">
          <Loader2 className="h-6 w-6 animate-spin text-gold" />
        </main>
        <SiteFooter />
      </div>
    );
  }

  if (loadError || !tarotist || tarotist.ownerId !== ownerId) {
    return (
      <div className="min-h-screen flex flex-col">
        <SiteHeader teacherPage />
        <main className="flex-1 container mx-auto px-4 py-12 max-w-2xl">
          <div className="rounded-2xl border border-gold/20 bg-card/40 backdrop-blur-sm p-8 text-center">
            <h1 className="font-display text-2xl font-semibold mb-3">
              {loadError
                ? reviewsOnly
                  ? "상담 프로필을 불러오지 못했어요"
                  : "일정을 불러오지 못했어요"
                : profiles.length
                  ? "상담 프로필 선택"
                  : "연결된 상담 프로필이 없어요"}
            </h1>
            {loadError ? (
              <Button variant="outline" onClick={() => setRetry((n) => n + 1)}>
                다시 불러오기
              </Button>
            ) : profiles.length ? (
              <>
                <p className="text-muted-foreground">
                  {selectedId
                    ? "요청한 프로필에 접근할 수 없어요. 내 프로필을 선택해 주세요."
                    : reviewsOnly
                      ? "후기를 확인할 프로필을 선택해 주세요."
                      : "일정을 관리할 프로필을 선택해 주세요."}
                </p>
                <ul className="my-5 space-y-2" aria-label="내 상담 프로필">
                  {profiles.map((p) => (
                    <li key={p.id}>
                      <Link
                        className="block rounded-lg border px-4 py-2 break-words"
                        to="/tarotist-availability"
                        search={{
                          profile: p.id,
                          view: reviewsOnly ? "reviews" : undefined,
                          date: requestedDate,
                        }}
                      >
                        {p.name}
                      </Link>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <p className="text-muted-foreground mb-6">
                {reviewsOnly
                  ? "담당 후기를 확인할 상담 프로필이 없습니다."
                  : "등록한 상담 프로필이 있어야 가용시간을 관리할 수 있어요."}
              </p>
            )}
            <Link to="/" className="text-gold hover:underline">
              홈으로 돌아가기
            </Link>
          </div>
        </main>
        <SiteFooter />
      </div>
    );
  }

  if (reviewsOnly)
    return (
      <div className="min-h-screen flex flex-col">
        <SiteHeader teacherPage />
        <main className="flex-1 container mx-auto max-w-3xl px-4 py-12 space-y-5">
          <h1 className="break-words text-2xl font-semibold">{tarotist.name} · 담당 후기</h1>
          {profiles.length > 1 && (
            <Link
              to="/tarotist-availability"
              search={{ view: "reviews", date: requestedDate }}
              className="underline"
            >
              프로필 다시 선택
            </Link>
          )}
          <TarotistReviewWorkspace tarotistId={tarotist.id} />
          <Link to="/mypage" className="block underline">
            마이페이지
          </Link>
        </main>
        <SiteFooter />
      </div>
    );

  return (
    <div className="min-h-screen flex flex-col">
      <SiteHeader teacherPage />
      <main className="flex-1 container mx-auto px-4 py-12 max-w-3xl">
        {profiles.length > 1 && (
          <div className="mb-5 flex flex-wrap items-center justify-between gap-2">
            <strong className="break-words">{tarotist.name}</strong>
            <Link
              className="text-gold underline"
              to="/tarotist-availability"
              search={{ date: requestedDate }}
            >
              프로필 다시 선택
            </Link>
          </div>
        )}
        <div className="mb-8 space-y-6" key={tarotist.id}>
          <TarotistPresence tarotistId={tarotist.id} />
          <TarotistDateSchedule
            key={requestedDate}
            tarotistId={tarotist.id}
            initialDate={requestedDate}
          />
          <CounselorBookingOption key={`${user?.id}:${tarotist.id}`} counselorId={tarotist.id} />
          {user && (
            <CounselorChatTrialOffer
              key={`trial-offer:${user.id}:${tarotist.id}`}
              userId={user.id}
              counselorId={tarotist.id}
            />
          )}
          {user && (
            <ChatTrialHistory
              key={`trial-history:${user.id}:${tarotist.id}`}
              userId={user.id}
              counselorId={tarotist.id}
            />
          )}
          <TarotistCustomerBlocks tarotistId={tarotist.id} />
          <TarotistReviewWorkspace tarotistId={tarotist.id} />
        </div>
        <div className="mb-8">
          <p className="text-xs tracking-[0.3em] text-gold mb-2">AVAILABILITY</p>
          <h1 className="font-display text-3xl font-semibold mb-1">가용시간 관리</h1>
          <Button variant="outlineGold" asChild className="my-3">
            <Link to="/counselor-profile">내 상담사 소개 관리</Link>
          </Button>
          <p className="text-muted-foreground text-sm">
            {tarotist.name} 타로 선생님의 주간 가용시간을 설정하세요. 요일별로 여러 구간을 추가할 수
            있습니다.
          </p>
        </div>

        {/* 온보딩 안내 + 다음 단계 체크리스트 */}
        <section className="rounded-2xl border border-gold/30 bg-gradient-to-br from-gold/10 via-card/40 to-mystic/10 backdrop-blur-sm p-5 mb-6">
          <h2 className="font-display text-lg font-semibold mb-1">타로 선생님 온보딩</h2>
          <p className="text-sm text-muted-foreground mb-4">
            아래 체크리스트를 따라 진행하시면 첫 예약을 받을 준비가 끝납니다.
          </p>
          {/* 실시간 추적 이벤트 선택 */}
          <div className="rounded-lg border border-gold/20 bg-background/40 p-3 mb-4">
            <div className="flex items-center justify-between mb-2">
              <p className="text-xs font-medium text-muted-foreground">실시간 갱신할 이벤트 선택</p>
              {(() => {
                const isDefault =
                  trackedEvents.created && trackedEvents.paid && trackedEvents.completed;
                return (
                  <button
                    type="button"
                    onClick={() => {
                      setTrackedEvents({ created: true, paid: true, completed: true });
                      toast.success("기본값(예약 생성/입금 확인/완료)으로 복원되었습니다");
                    }}
                    disabled={isDefault}
                    className="text-xs text-gold hover:underline disabled:text-muted-foreground disabled:no-underline disabled:cursor-not-allowed"
                  >
                    선택 초기화
                  </button>
                );
              })()}
            </div>
            <div className="flex flex-wrap gap-2">
              {[
                { key: "created" as const, label: "예약 생성" },
                { key: "paid" as const, label: "입금 확인" },
                { key: "completed" as const, label: "완료" },
              ].map((opt) => {
                const active = trackedEvents[opt.key];
                return (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() =>
                      setTrackedEvents((prev) => ({ ...prev, [opt.key]: !prev[opt.key] }))
                    }
                    className={`text-xs px-3 py-1.5 rounded-full border transition-all ${
                      active
                        ? "border-gold bg-gold/20 text-gold"
                        : "border-border bg-muted/20 text-muted-foreground hover:border-gold/40"
                    }`}
                  >
                    {active ? "✓ " : ""}
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
          <ol className="space-y-3">
            {[
              {
                done: rows.some((r) => r.is_active),
                title: "1. 주간 가용시간 등록",
                desc: "최소 한 개 이상의 활성 시간대를 등록하면 예약 화면에 노출됩니다.",
              },
              {
                done: stats.total > 0,
                title: "2. 첫 예약 접수",
                desc:
                  stats.total > 0
                    ? `지금까지 ${stats.total}건의 예약이 들어왔습니다.`
                    : "고객이 예약을 생성하면 자동으로 완료 처리됩니다. 먼저 예약 화면에서 노출 상태를 확인해보세요.",
                action: { label: "예약 화면 열기", to: "/consult" as const },
              },
              {
                done: stats.paid > 0,
                title: "3. 입금 확인 완료",
                desc:
                  stats.paid > 0
                    ? `${stats.paid}건의 예약이 입금 확인되어 확정 상태입니다.`
                    : "고객이 입금을 보고하면 예약이 자동 확정됩니다.",
              },
              {
                done: stats.completed > 0,
                title: "4. 첫 응대 완료",
                desc:
                  stats.completed > 0
                    ? `${stats.completed}건의 상담을 완료하셨습니다. 수고하셨습니다!`
                    : "확정된 예약을 응대하고 완료 처리되면 자동으로 체크됩니다.",
                action: { label: "마이페이지", to: "/mypage" as const },
              },
            ].map((step, i) => (
              <li key={i} className="flex items-start gap-3">
                {step.done ? (
                  <CheckCircle2 className="h-5 w-5 text-gold shrink-0 mt-0.5" />
                ) : (
                  <Circle className="h-5 w-5 text-muted-foreground shrink-0 mt-0.5" />
                )}
                <div className="flex-1 min-w-0">
                  <p className={`text-sm font-medium ${step.done ? "text-gold" : ""}`}>
                    {step.title}
                  </p>
                  <p className="text-xs text-muted-foreground mt-0.5">{step.desc}</p>
                  {step.action && (
                    <Link
                      to={step.action.to}
                      className="inline-flex items-center gap-1 text-xs text-gold hover:underline mt-1.5"
                    >
                      {step.action.label}
                      <ArrowRight className="h-3 w-3" />
                    </Link>
                  )}
                </div>
              </li>
            ))}
          </ol>
        </section>

        {/* 새 행 추가 */}
        <section className="rounded-2xl border border-gold/20 bg-card/40 backdrop-blur-sm p-5 mb-6">
          <h2 className="font-display text-lg font-semibold mb-4 flex items-center gap-2">
            <Plus className="h-4 w-4 text-gold" />
            가용시간 추가
          </h2>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 items-end">
            <div>
              <Label className="text-xs mb-1.5 block">요일</Label>
              <Select value={newDay} onValueChange={setNewDay}>
                <SelectTrigger className="bg-input/50 border-gold/20">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {DAY_NAMES.map((n, i) => (
                    <SelectItem key={i} value={String(i)}>
                      {n}요일
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs mb-1.5 block">시작</Label>
              <Input
                type="time"
                value={newStart}
                onChange={(e) => setNewStart(e.target.value)}
                className="bg-input/50 border-gold/20"
              />
            </div>
            <div>
              <Label className="text-xs mb-1.5 block">종료</Label>
              <Input
                type="time"
                value={newEnd}
                onChange={(e) => setNewEnd(e.target.value)}
                className="bg-input/50 border-gold/20"
              />
            </div>
            <div>
              <Label className="text-xs mb-1.5 block">슬롯(분)</Label>
              <Select value={newDuration} onValueChange={setNewDuration}>
                <SelectTrigger className="bg-input/50 border-gold/20">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="30">30분</SelectItem>
                  <SelectItem value="60">60분</SelectItem>
                  <SelectItem value="90">90분</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <Button onClick={addRow} disabled={saving} variant="hero">
              {saving ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <>
                  <Save className="h-4 w-4" />
                  추가
                </>
              )}
            </Button>
          </div>
        </section>

        {/* 달력 미리보기 - 주간 반복 가용시간을 날짜별 슬롯으로 시각화 */}
        <CalendarPreview
          key={`${user?.id}:${tarotist.id}:${requestedDate ?? "today"}`}
          rows={rows}
          tarotistId={tarotist.id}
          initialDate={requestedDate}
        />

        {/* 등록된 가용시간 목록 */}
        <section className="rounded-2xl border border-gold/20 bg-card/40 backdrop-blur-sm p-5">
          <h2 className="font-display text-lg font-semibold mb-4 flex items-center gap-2">
            <Clock className="h-4 w-4 text-gold" />
            등록된 가용시간 ({rows.length})
          </h2>
          {rows.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-8">
              등록된 가용시간이 없습니다. 위에서 추가해주세요.
            </p>
          ) : (
            <div className="space-y-2">
              {rows.map((r) => (
                <div
                  key={r.id}
                  className={`flex flex-wrap items-end gap-2 p-3 rounded-lg border transition-all ${
                    r.is_active
                      ? "border-gold/20 bg-secondary/20"
                      : "border-border bg-muted/10 opacity-60"
                  }`}
                >
                  <div className="w-16">
                    <Label className="text-[10px] mb-1 block text-muted-foreground">요일</Label>
                    <Select
                      value={String(r.day_of_week)}
                      onValueChange={(v) => updateRow(r.id, { day_of_week: Number(v) })}
                    >
                      <SelectTrigger className="h-9 bg-input/50 border-gold/20 px-2">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {DAY_NAMES.map((n, i) => (
                          <SelectItem key={i} value={String(i)}>
                            {n}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="w-28">
                    <Label className="text-[10px] mb-1 block text-muted-foreground">시작</Label>
                    <Input
                      type="time"
                      defaultValue={r.start_time.slice(0, 5)}
                      onBlur={(e) => {
                        const v = e.target.value;
                        if (v && v !== r.start_time.slice(0, 5)) updateRow(r.id, { start_time: v });
                      }}
                      className="h-9 bg-input/50 border-gold/20"
                    />
                  </div>
                  <div className="w-28">
                    <Label className="text-[10px] mb-1 block text-muted-foreground">종료</Label>
                    <Input
                      type="time"
                      defaultValue={r.end_time.slice(0, 5)}
                      onBlur={(e) => {
                        const v = e.target.value;
                        if (v && v !== r.end_time.slice(0, 5)) updateRow(r.id, { end_time: v });
                      }}
                      className="h-9 bg-input/50 border-gold/20"
                    />
                  </div>
                  <div className="w-24">
                    <Label className="text-[10px] mb-1 block text-muted-foreground">슬롯</Label>
                    <Select
                      value={String(r.slot_duration_min)}
                      onValueChange={(v) => updateRow(r.id, { slot_duration_min: Number(v) })}
                    >
                      <SelectTrigger className="h-9 bg-input/50 border-gold/20 px-2">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="30">30분</SelectItem>
                        <SelectItem value="60">60분</SelectItem>
                        <SelectItem value="90">90분</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="ml-auto flex items-center gap-1">
                    <Button variant="ghost" size="sm" onClick={() => toggleActive(r)}>
                      {r.is_active ? "비활성화" : "활성화"}
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => removeRow(r.id)}>
                      <Trash2 className="h-4 w-4 text-destructive" />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </main>
      <SiteFooter />
    </div>
  );
}

export function CalendarPreview({
  rows,
  tarotistId,
  initialDate,
}: {
  rows: AvailabilityRow[];
  tarotistId: string;
  initialDate?: string;
}) {
  const { user } = useAuth();
  const ownerId = user?.id;
  const today = useMemo(() => {
    const d = kstCalendarDay();
    d.setHours(0, 0, 0, 0);
    return d;
  }, []);
  const [selected, setSelected] = useState<Date | undefined>(() =>
    initialDate ? new Date(`${initialDate}T00:00:00`) : today,
  );
  const [month, setMonth] = useState(selected ?? today);
  const [scheduleRevision, setScheduleRevision] = useState(0);
  const [monthRules, setMonthRules] = useState<DatedScheduleRule[] | null>(null);
  const [preview, setPreview] = useState<{
    key: string;
    slots: SchedulePreviewSlot[];
    error: string;
  }>({ key: "", slots: [], error: "" });
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    const refresh = () => setScheduleRevision((value) => value + 1);
    window.addEventListener("daon:schedule-changed", refresh);
    return () => {
      alive.current = false;
      window.removeEventListener("daon:schedule-changed", refresh);
    };
  }, []);
  // 예약자 이름 검색
  const [depositorSearch, setDepositorSearch] = useState("");
  // 가용 슬롯만 표시
  const [availableOnly, setAvailableOnly] = useState(false);
  // 표시할 예약 상태 (raw key). null = 전체
  const [statusFilter, setStatusFilter] = useState<Set<string> | null>(null);
  // 시간대 필터 (HH:MM). 빈 문자열 = 미설정
  const [timeFrom, setTimeFrom] = useState<string>("");
  const [timeTo, setTimeTo] = useState<string>("");
  // 내보내기 컬럼 선택
  type ExportColKey = "date" | "dayName" | "time" | "duration" | "status" | "depositor";
  const EXPORT_COLUMNS: { key: ExportColKey; label: string; width: { p: string; l: string } }[] = [
    { key: "date", label: "날짜", width: { p: "16%", l: "12%" } },
    { key: "dayName", label: "요일", width: { p: "7%", l: "7%" } },
    { key: "time", label: "시간", width: { p: "10%", l: "10%" } },
    { key: "duration", label: "소요(분)", width: { p: "9%", l: "9%" } },
    { key: "status", label: "상태", width: { p: "18%", l: "14%" } },
    { key: "depositor", label: "예약자", width: { p: "auto", l: "auto" } },
  ];
  const [exportCols, setExportCols] = useState<Set<ExportColKey>>(
    new Set(["date", "dayName", "time", "duration", "status", "depositor"]),
  );
  const toggleExportCol = (k: ExportColKey) => {
    setExportCols((prev) => {
      const next = new Set(prev);
      if (next.has(k)) {
        if (next.size <= 1) return prev; // 최소 1개 유지
        next.delete(k);
      } else next.add(k);
      return next;
    });
  };
  // 예약된 슬롯 상세: key "YYYY-MM-DD HH:MM" → 예약 정보
  type BookingInfo = {
    status: string;
    depositor_name: string | null;
    duration_min: number;
    party_size: number | null;
    price: number | null;
  };
  const [bookingMap, setBookingMap] = useState<Map<string, BookingInfo>>(new Map());
  // 현재 적용 중인 BLOCKING status 목록 (UI 노출용)
  const [blockingList, setBlockingList] = useState<string[]>(["pending_payment", "confirmed"]);

  const formatYMD = (d: Date) => {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  };
  const monthFrom = formatYMD(new Date(month.getFullYear(), month.getMonth(), 1));
  const monthTo = formatYMD(new Date(month.getFullYear(), month.getMonth() + 1, 0));
  useEffect(() => {
    let current = true;
    setMonthRules(null);
    void loadDateScheduleRules(supabase, tarotistId, monthFrom, monthTo).then(
      (rules) => {
        if (current) setMonthRules(rules);
      },
      () => {
        if (current) setMonthRules(null);
      },
    );
    return () => {
      current = false;
    };
  }, [tarotistId, monthFrom, monthTo, scheduleRevision, rows]);

  // 오늘 이후의 예약을 가져와 집합으로 보관 (취소 제외)
  useEffect(() => {
    if (!tarotistId) return;
    let cancelled = false;
    let reloadTimer: ReturnType<typeof setTimeout> | null = null;
    let lastSettingUpdatedAt: string | null = null;
    // Occupancy is a database integrity rule, independent of optional display filters.
    const blocks = (status?: string | null) => !!status && status !== "cancelled";
    const load = async () => {
      // 최신 설정을 먼저 읽어 BLOCKING 갱신
      const { data: setting } = await supabase
        .from("app_settings")
        .select("value, updated_at")
        .eq("key", "booking_blocking_statuses")
        .maybeSingle();
      const settingUpdatedAt = (setting?.updated_at ?? null) as string | null;
      // updated_at 이 동일하면 BLOCKING/UI 상태 갱신 스킵 (예약 재조회는 계속 수행)
      if (!settingUpdatedAt || settingUpdatedAt !== lastSettingUpdatedAt) {
        lastSettingUpdatedAt = settingUpdatedAt;
        if (!cancelled) setBlockingList(["pending_payment", "confirmed", "completed"]);
      }
      const todayStr = formatYMD(today);
      const { data } = await supabase
        .from("bookings")
        .select(
          "booking_date, booking_time, status, depositor_name, duration_min, party_size, price",
        )
        .eq("tarotist_id", tarotistId)
        .gte("booking_date", todayStr)
        .neq("status", "cancelled");
      if (cancelled) return;
      const map = new Map<string, BookingInfo>();
      for (const b of (data ?? []) as Array<{
        booking_date: string;
        booking_time: string;
        status: string;
        depositor_name: string | null;
        duration_min: number;
        party_size: number;
        price: number;
      }>) {
        map.set(`${b.booking_date} ${b.booking_time.slice(0, 5)}`, {
          status: b.status,
          depositor_name: b.depositor_name,
          duration_min: b.duration_min,
          party_size: b.party_size,
          price: b.price,
        });
      }
      setBookingMap(map);
    };
    const scheduleReload = () => {
      if (reloadTimer) clearTimeout(reloadTimer);
      reloadTimer = setTimeout(() => {
        reloadTimer = null;
        load();
      }, 200);
    };
    const keyOf = (date?: string | null, time?: string | null) => {
      if (!date || !time) return null;
      return `${date} ${time.slice(0, 5)}`;
    };
    load();
    // realtime: 본인 예약 변동 시 다시 불러오기 + 관리자 설정 변경 시 재로드
    const channel = supabase
      .channel(`availability-preview-bookings-${tarotistId}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "bookings", filter: `tarotist_id=eq.${tarotistId}` },
        (payload) => {
          // 페이로드 기반으로 즉시 로컬 set 업데이트
          // 상태 전이별 분기:
          // - INSERT: 새 status가 BLOCKING 이면 추가
          // - DELETE: 이전 키 제거
          // - UPDATE:
          //    · 이전이 BLOCKING 이고 (날짜/시간 변경 또는 새 status가 non-BLOCKING) → 이전 키 제거
          //    · 새 status가 BLOCKING → 새 키 추가 (취소 해제/재확정/시간 변경 포함)
          //    · BLOCKING → BLOCKING (상태 전이만): 키 동일하면 그대로 유지
          const eventType = payload?.eventType;
          const newRow =
            payload.eventType === "DELETE" ? null : (payload.new as Partial<Tables<"bookings">>);
          const oldRow =
            payload.eventType === "INSERT" ? null : (payload.old as Partial<Tables<"bookings">>);
          setBookingMap((prev) => {
            const next = new Map(prev);
            const oldKey = keyOf(oldRow?.booking_date, oldRow?.booking_time);
            const newKey = keyOf(newRow?.booking_date, newRow?.booking_time);
            const oldBlocks = blocks(oldRow?.status);
            const newBlocks = blocks(newRow?.status);
            const previousInfo =
              (oldKey ? prev.get(oldKey) : undefined) ?? (newKey ? prev.get(newKey) : undefined);
            const newInfo: BookingInfo | null = newRow?.status
              ? {
                  status: newRow.status,
                  depositor_name: newRow.depositor_name ?? null,
                  duration_min: newRow.duration_min ?? previousInfo?.duration_min ?? 30,
                  party_size: newRow.party_size ?? previousInfo?.party_size ?? null,
                  price: newRow.price ?? previousInfo?.price ?? null,
                }
              : null;
            if (eventType === "DELETE") {
              if (oldKey) next.delete(oldKey);
            } else if (eventType === "INSERT") {
              if (newKey && newBlocks && newInfo) next.set(newKey, newInfo);
            } else if (eventType === "UPDATE") {
              // 이전이 점유 중이었고, 키가 바뀌었거나 더 이상 점유하지 않는다면 제거
              if (oldKey && oldBlocks && (oldKey !== newKey || !newBlocks)) {
                next.delete(oldKey);
              }
              // 새 상태가 점유 상태면 추가, 아니면 새 키도 정리
              if (newKey) {
                if (newBlocks && newInfo) next.set(newKey, newInfo);
                else next.delete(newKey);
              }
            }
            return next;
          });
          // 정합성 보정용 디바운스 재조회
          scheduleReload();
        },
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "app_settings",
          filter: "key=eq.booking_blocking_statuses",
        },
        () => {
          scheduleReload();
        },
      )
      .subscribe();
    return () => {
      cancelled = true;
      if (reloadTimer) clearTimeout(reloadTimer);
      supabase.removeChannel(channel);
    };
  }, [tarotistId, today]);

  const selectedKey = selected ? formatYMD(selected) : "";
  useEffect(() => {
    let current = true;
    setPreview({ key: "", slots: [], error: "" });
    if (selectedKey)
      void loadCounselorSchedulePreview(supabase, tarotistId, selectedKey, bookingMap).then(
        (slots) => {
          if (current) setPreview({ key: selectedKey, slots, error: "" });
        },
        () => {
          if (current)
            setPreview({
              key: selectedKey,
              slots: [],
              error: "예약 가능 시간을 확인하지 못했습니다. 새로고침 후 다시 시도해주세요.",
            });
        },
      );
    return () => {
      current = false;
    };
  }, [tarotistId, selectedKey, rows, bookingMap, scheduleRevision]);
  const slotsForSelected = preview.key === selectedKey ? preview.slots : [];

  // 선택일에 잡힌 모든 BLOCKING 예약 (가용시간과 무관)
  const bookingsForSelected = useMemo(() => {
    if (!selected) return [] as Array<{ time: string } & BookingInfo>;
    if (availableOnly) return [] as Array<{ time: string } & BookingInfo>;
    const ymd = formatYMD(selected);
    const q = depositorSearch.trim().toLowerCase();
    const list: Array<{ time: string } & BookingInfo> = [];
    bookingMap.forEach((info, key) => {
      const [d, t] = key.split(" ");
      if (d === ymd) {
        if (statusFilter && !statusFilter.has(info.status)) return;
        if (q) {
          const name = (info.depositor_name ?? "").toLowerCase();
          if (!name.includes(q)) return;
        }
        list.push({ time: t, ...info });
      }
    });
    return list.sort((a, b) => a.time.localeCompare(b.time));
  }, [bookingMap, selected, depositorSearch, availableOnly, statusFilter]);

  const formatDate = (d: Date) =>
    `${d.getFullYear()}년 ${d.getMonth() + 1}월 ${d.getDate()}일 (${DAY_NAMES[d.getDay()]})`;

  // 주간(일~토) 시작일 계산
  const weekStart = useMemo(() => {
    const base = selected ?? today;
    const d = new Date(base);
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - d.getDay());
    return d;
  }, [selected, today]);

  // 내보내기용 행 생성
  type ExportRow = {
    date: string;
    dayName: string;
    time: string;
    duration: number;
    status: string; // 한글 라벨
    rawStatus: string; // "__available__" 또는 booking raw status
    depositor: string;
  };
  const buildRowsForDate = async (date: Date): Promise<ExportRow[]> => {
    const dow = date.getDay();
    const ymd = formatYMD(date);
    const dName = DAY_NAMES[dow];
    const slots = await loadCounselorSchedulePreview(supabase, tarotistId, ymd, bookingMap);
    if (!alive.current) throw new Error("화면이 변경되어 내보내기를 중단했습니다");
    const slotRows: ExportRow[] = slots.map((slot) => {
      const b = slot.booking;
      return {
        date: ymd,
        dayName: dName,
        time: slot.time,
        duration: slot.duration,
        status: b
          ? (STATUS_LABEL[b.status] ?? (b.status === "occupied" ? "점유" : b.status))
          : slot.past
            ? "지난 시간"
            : "가용",
        rawStatus: b ? b.status : slot.past ? "__past__" : "__available__",
        depositor: b?.depositor_name ?? "",
      };
    });
    // 가용시간 밖 예약도 포함
    const slotTimes = new Set(slotRows.map((r) => r.time));
    const extraBookings: ExportRow[] = [];
    bookingMap.forEach((info, key) => {
      const [d, t] = key.split(" ");
      if (d === ymd && !slotTimes.has(t)) {
        extraBookings.push({
          date: ymd,
          dayName: dName,
          time: t,
          duration: info.duration_min,
          status: STATUS_LABEL[info.status] ?? info.status,
          rawStatus: info.status,
          depositor: info.depositor_name ?? "",
        });
      }
    });
    return [...slotRows, ...extraBookings].sort((a, b) => a.time.localeCompare(b.time));
  };

  // 현재 화면 필터(예약자 검색/상태/가용만)를 내보내기에도 동일 적용
  const applyFilters = (data: ExportRow[]): ExportRow[] => {
    const q = depositorSearch.trim().toLowerCase();
    return data.filter((r) => {
      const isAvail = r.rawStatus === "__available__";
      if (availableOnly && !isAvail) return false;
      if (!isAvail && statusFilter && !statusFilter.has(r.rawStatus)) return false;
      if (timeFrom && r.time < timeFrom) return false;
      if (timeTo && r.time > timeTo) return false;
      if (q) {
        if (isAvail) return false; // 이름 검색 시 가용 슬롯 제외
        if (!r.depositor.toLowerCase().includes(q)) return false;
      }
      return true;
    });
  };

  const downloadCSV = (filename: string, rowsToExport: ExportRow[]) => {
    const cols = EXPORT_COLUMNS.filter((c) => exportCols.has(c.key));
    const header = cols.map((c) => c.label);
    const lines = [
      header.map(escapeCsvCell).join(","),
      ...rowsToExport.map((r) => cols.map((c) => escapeCsvCell(r[c.key] ?? "")).join(",")),
    ];
    // BOM for Excel Hangul
    const content = "\uFEFF" + lines.join("\n");
    const blob = new Blob([content], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    return content;
  };

  const openPDF = (
    title: string,
    rowsToExport: ExportRow[],
    orientation: "portrait" | "landscape" = "portrait",
    preparedWindow?: Window | null,
  ) => {
    const w = preparedWindow ?? window.open("", "_blank");
    if (!w) {
      toast.error("팝업이 차단되어 PDF 창을 열 수 없습니다");
      return null;
    }
    const cols = EXPORT_COLUMNS.filter((c) => exportCols.has(c.key));
    const cellVal = (r: ExportRow, k: ExportColKey) => {
      const v = r[k];
      if (k === "depositor") return escapeExportHtml(r.depositor || "—");
      return escapeExportHtml(v);
    };
    const rowsHtml = rowsToExport
      .map((r) => `<tr>${cols.map((c) => `<td>${cellVal(r, c.key)}</td>`).join("")}</tr>`)
      .join("");
    const colgroupHtml = cols
      .map((c) => `<col style="width:${orientation === "landscape" ? c.width.l : c.width.p}">`)
      .join("");
    const theadHtml = cols.map((c) => `<th>${escapeExportHtml(c.label)}</th>`).join("");
    const html = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>${escapeExportHtml(title)}</title>
<style>
  @page{size:A4 ${orientation};margin:12mm}
  body{font-family:-apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Malgun Gothic","Noto Sans KR",sans-serif;padding:24px;color:#111}
  h1{font-size:16px;margin:0 0 4px}
  .meta{font-size:11px;color:#666;margin-bottom:12px}
  table{width:100%;border-collapse:collapse;font-size:${orientation === "landscape" ? "10.5px" : "11.5px"};table-layout:fixed}
  th,td{border:1px solid #ddd;padding:5px 6px;text-align:left;word-break:break-word;vertical-align:top}
  th{background:#f5f5f5}
  /* 자동 페이지 분할: 행은 페이지 사이에서 잘리지 않게, 헤더는 매 페이지 반복 */
  thead{display:table-header-group}
  tfoot{display:table-footer-group}
  tr,td,th{page-break-inside:avoid;break-inside:avoid}
  @media print{
    body{padding:0}
    .no-print{display:none}
  }
</style></head><body>
<h1>${escapeExportHtml(title)}</h1>
<div class="meta">생성일: ${new Date().toLocaleString("ko-KR")} · 총 ${rowsToExport.length}건</div>
<table>
<colgroup>${colgroupHtml}</colgroup>
<thead><tr>${theadHtml}</tr></thead>
<tbody>${rowsHtml || `<tr><td colspan="${cols.length}" style="text-align:center;color:#888;padding:24px">데이터가 없습니다</td></tr>`}</tbody></table>
<div class="no-print" style="margin-top:16px;font-size:12px;color:#666">
  방향: ${orientation === "landscape" ? "가로" : "세로"} ·
</div>
</body></html>`;
    openSafePrintPreview(html, w);
    return html;
  };

  const exportSelected = async (format: "csv" | "pdf") => {
    if (!selected) {
      toast.error("날짜를 먼저 선택하세요");
      return;
    }
    const printWindow = format === "pdf" ? window.open("", "_blank") : null;
    if (format === "pdf" && !printWindow) {
      toast.error("팝업이 차단되어 PDF 창을 열 수 없습니다");
      return;
    }
    if (printWindow) printWindow.opener = null;
    const ymd = formatYMD(selected);
    let data: ExportRow[];
    try {
      data = applyFilters(await buildRowsForDate(selected));
    } catch {
      printWindow?.close();
      if (alive.current) toast.error("예약 가능 시간을 확인하지 못해 내보내기를 중단했습니다");
      return;
    }
    const title = `${ymd} 일정${filterSummary() ? ` · ${filterSummary()}` : ""}`;
    if (format === "csv") {
      const filename = `schedule_${ymd}.csv`;
      const content = downloadCSV(filename, data);
      saveExportHistory({
        kind: "selected",
        format: "csv",
        title,
        filename,
        content,
        rowCount: data.length,
      });
    } else {
      const filename = `schedule_${ymd}.pdf`;
      const html = openPDF(title, data, "portrait", printWindow);
      if (html) {
        saveExportHistory({
          kind: "selected",
          format: "pdf",
          title,
          filename,
          content: html,
          rowCount: data.length,
        });
      }
    }
  };

  const exportWeek = async (format: "csv" | "pdf") => {
    const printWindow = format === "pdf" ? window.open("", "_blank") : null;
    if (format === "pdf" && !printWindow) {
      toast.error("팝업이 차단되어 PDF 창을 열 수 없습니다");
      return;
    }
    if (printWindow) printWindow.opener = null;
    const all: ExportRow[] = [];
    try {
      for (let i = 0; i < 7; i++) {
        const d = new Date(weekStart);
        d.setDate(weekStart.getDate() + i);
        all.push(...(await buildRowsForDate(d)));
      }
    } catch {
      printWindow?.close();
      if (alive.current) toast.error("예약 가능 시간을 확인하지 못해 내보내기를 중단했습니다");
      return;
    }
    const filtered = applyFilters(all);
    const startStr = formatYMD(weekStart);
    const endD = new Date(weekStart);
    endD.setDate(weekStart.getDate() + 6);
    const endStr = formatYMD(endD);
    const title = `주간 일정 (${startStr} ~ ${endStr})${filterSummary() ? ` · ${filterSummary()}` : ""}`;
    if (format === "csv") {
      const filename = `schedule_week_${startStr}.csv`;
      const content = downloadCSV(filename, filtered);
      saveExportHistory({
        kind: "week",
        format: "csv",
        title,
        filename,
        content,
        rowCount: filtered.length,
      });
    } else {
      const filename = `schedule_week_${startStr}.pdf`;
      const html = openPDF(title, filtered, "landscape", printWindow);
      if (html) {
        saveExportHistory({
          kind: "week",
          format: "pdf",
          title,
          filename,
          content: html,
          rowCount: filtered.length,
        });
      }
    }
  };

  // 사용자 지정 날짜 범위
  const [rangeFrom, setRangeFrom] = useState<string>(() => formatYMD(today));
  const [rangeTo, setRangeTo] = useState<string>(() => {
    const d = new Date(today);
    d.setDate(d.getDate() + 6);
    return formatYMD(d);
  });

  const [rangeExporting, setRangeExporting] = useState(false);
  const rangeCancelRef = useRef(false);
  const [rangeProgress, setRangeProgress] = useState<{ current: number; total: number }>({
    current: 0,
    total: 0,
  });
  const [orientationMode, setOrientationMode] = useState<"auto" | "portrait" | "landscape">("auto");
  const [autoLandscapeThreshold, setAutoLandscapeThreshold] = useState<number>(3);
  // 실패 토스트에서 열리는 상세 도움말 모달 상태
  const [exportHelp, setExportHelp] = useState<{
    kind: ExportFailKind;
    reason: string;
    format: "csv" | "pdf";
  } | null>(null);
  // 도움말 모달의 체크리스트 완료 상태 (kind별로 보관)
  // localStorage에 영속화해 페이지 전환/리렌더/새로고침에도 진행률을 유지한다.
  // 키: tarotist.id 별로 분리하여 다른 타로이스트와 섞이지 않게 함.
  const HELP_STORAGE_KEY = `tarotist-availability:export-help-checked:${tarotistId}`;
  // 저장 포맷: { [kind]: { checked: boolean[], updatedAt: number } }
  // 여러 탭에서 동시에 같은 키를 갱신할 때 충돌이 나면 kind별 updatedAt이
  // 더 큰 쪽(=최신)이 이긴다. 쓰기 직전 항상 스토리지를 다시 읽어 병합하므로
  // 마지막 쓰기 한쪽이 다른 탭의 변경을 통째로 덮어쓰는 일이 없다.
  type HelpEntry = { checked: boolean[]; updatedAt: number };
  type HelpStored = Record<ExportFailKind, HelpEntry>;
  const emptyHelpStored = (): HelpStored => ({
    popup: { checked: [], updatedAt: 0 },
    daily: { checked: [], updatedAt: 0 },
    network: { checked: [], updatedAt: 0 },
    empty: { checked: [], updatedAt: 0 },
    unknown: { checked: [], updatedAt: 0 },
  });
  const readHelpStored = (): HelpStored => {
    const empty = emptyHelpStored();
    if (typeof window === "undefined") return empty;
    try {
      const raw = window.localStorage.getItem(HELP_STORAGE_KEY);
      if (!raw) return empty;
      const parsed = JSON.parse(raw) as Partial<Record<ExportFailKind, unknown>>;
      const out = empty;
      (Object.keys(empty) as ExportFailKind[]).forEach((k) => {
        const total = EXPORT_HELP[k].steps.length;
        const entry = parsed?.[k] as
          | { checked?: unknown; updatedAt?: unknown }
          | boolean[]
          | undefined;
        // 구버전 포맷(boolean[])도 호환
        if (Array.isArray(entry) && entry.length === total) {
          out[k] = { checked: entry.map((v) => v === true), updatedAt: 0 };
          return;
        }
        if (
          entry &&
          typeof entry === "object" &&
          Array.isArray((entry as { checked?: unknown }).checked)
        ) {
          const arr = (entry as { checked: unknown[] }).checked;
          if (arr.length === total) {
            const ts = Number((entry as { updatedAt?: unknown }).updatedAt);
            out[k] = {
              checked: arr.map((v) => v === true),
              updatedAt: Number.isFinite(ts) ? ts : 0,
            };
          }
        }
      });
      return out;
    } catch {
      return empty;
    }
  };
  // kind별로 updatedAt이 더 큰 쪽을 채택해 두 상태를 병합한다.
  const mergeHelpStored = (a: HelpStored, b: HelpStored): HelpStored => {
    const out = emptyHelpStored();
    (Object.keys(out) as ExportFailKind[]).forEach((k) => {
      out[k] = a[k].updatedAt >= b[k].updatedAt ? a[k] : b[k];
    });
    return out;
  };
  const [exportHelpStored, setExportHelpStored] = useState<HelpStored>(() => readHelpStored());
  // 컴포넌트가 노출하는 단순한 형태 (kind -> boolean[])
  const exportHelpChecked = useMemo(() => {
    const out: Record<ExportFailKind, boolean[]> = {
      popup: exportHelpStored.popup.checked,
      daily: exportHelpStored.daily.checked,
      network: exportHelpStored.network.checked,
      empty: exportHelpStored.empty.checked,
      unknown: exportHelpStored.unknown.checked,
    };
    return out;
  }, [exportHelpStored]);
  // 변경 시 localStorage에 저장 — 쓰기 직전 스토리지를 다시 읽어 병합한다.
  // 다른 탭이 더 최신으로 갱신한 kind는 그대로 보존된다.
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const onDisk = readHelpStored();
      const merged = mergeHelpStored(exportHelpStored, onDisk);
      window.localStorage.setItem(HELP_STORAGE_KEY, JSON.stringify(merged));
      // 디스크에 더 최신 항목이 있었다면 메모리에도 반영
      const changed = (Object.keys(merged) as ExportFailKind[]).some(
        (k) => merged[k] !== exportHelpStored[k],
      );
      if (changed) setExportHelpStored(merged);
    } catch {
      /* quota / private mode 무시 */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exportHelpStored, HELP_STORAGE_KEY]);
  // 다른 탭에서 변경되면 병합(최신 우선)으로 동기화
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onStorage = (e: StorageEvent) => {
      if (e.key !== HELP_STORAGE_KEY) return;
      const incoming = readHelpStored();
      setExportHelpStored((prev) => mergeHelpStored(prev, incoming));
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [HELP_STORAGE_KEY]);
  const toggleHelpStep = (kind: ExportFailKind, idx: number) => {
    setExportHelpStored((prev) => {
      const total = EXPORT_HELP[kind].steps.length;
      const cur =
        prev[kind].checked.length === total
          ? [...prev[kind].checked]
          : Array<boolean>(total).fill(false);
      cur[idx] = !cur[idx];
      return { ...prev, [kind]: { checked: cur, updatedAt: Date.now() } };
    });
  };
  const resetHelpSteps = (kind: ExportFailKind) => {
    setExportHelpStored((prev) => ({
      ...prev,
      [kind]: {
        checked: Array<boolean>(EXPORT_HELP[kind].steps.length).fill(false),
        updatedAt: Date.now(),
      },
    }));
  };

  // 캘린더 미리보기 영역으로 스크롤하기 위한 ref
  const calendarRef = useRef<HTMLDivElement | null>(null);

  // 도움말 모달에서 "해당 기간 캘린더로 이동" 클릭 시 호출.
  // - daily 오류: reason 내 YYYY-MM-DD를 추출해 해당 날짜로 선택
  // - 그 외: 내보내기 시작일(rangeFrom)로 선택
  // 선택 후 모달을 닫고 캘린더로 부드럽게 스크롤한다.
  // 체크리스트 완료 상태(exportHelpChecked)는 kind별로 보관되어 있으므로
  // 이 함수에서 절대 초기화하지 않는다. 모달을 닫아도 다음에 동일 kind로
  // 다시 열리면 진행률이 그대로 유지된다. 사용자가 즉시 다시 확인할 수
  // 있도록 토스트의 "도움말 다시 열기" 액션으로 보존된 상태를 재오픈한다.
  const jumpToCalendarFromHelp = () => {
    if (!exportHelp) return;
    // 모달을 닫기 전에 재오픈에 필요한 정보를 캡처 (체크 상태는 건드리지 않음)
    const snapshot = exportHelp;
    let targetYmd: string | null = null;
    const m = /(\d{4}-\d{2}-\d{2})/.exec(exportHelp.reason);
    if (m) targetYmd = m[1];
    else if (rangeFrom) targetYmd = rangeFrom;
    if (targetYmd) {
      const d = new Date(targetYmd + "T00:00:00");
      if (!isNaN(d.getTime())) setSelected(d);
    }
    setExportHelp(null);
    // 다음 프레임에 스크롤 (모달 닫힘 애니메이션과 충돌 회피)
    setTimeout(() => {
      calendarRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 50);
    // 체크리스트 진행률은 보존되므로, 사용자가 원하면 즉시 다시 열 수 있도록 안내
    toast.message("캘린더로 이동했습니다", {
      description: "해결 가이드 체크리스트의 완료 상태는 그대로 유지됩니다.",
      duration: 6000,
      action: {
        label: "도움말 다시 열기",
        onClick: () => setExportHelp(snapshot),
      },
    });
  };

  const resolveOrientation = (days: number): "portrait" | "landscape" => {
    if (orientationMode === "portrait") return "portrait";
    if (orientationMode === "landscape") return "landscape";
    return days >= autoLandscapeThreshold ? "landscape" : "portrait";
  };

  const exportRange = async (format: "csv" | "pdf") => {
    if (rangeExporting) return;
    if (!rangeFrom || !rangeTo) {
      toast.error("시작일과 종료일을 선택하세요");
      return;
    }
    const start = new Date(rangeFrom + "T00:00:00");
    const end = new Date(rangeTo + "T00:00:00");
    if (isNaN(start.getTime()) || isNaN(end.getTime())) {
      toast.error("유효한 날짜를 입력하세요");
      return;
    }
    if (end < start) {
      toast.error("종료일은 시작일 이후여야 합니다");
      return;
    }
    const days = Math.floor((end.getTime() - start.getTime()) / 86400000) + 1;
    if (days > 92) {
      toast.error("최대 92일까지 한 번에 내보낼 수 있습니다");
      return;
    }
    const printWindow = format === "pdf" ? window.open("", "_blank") : null;
    if (format === "pdf" && !printWindow) {
      toast.error("팝업이 차단되어 PDF 창을 열 수 없습니다");
      return;
    }
    if (printWindow) printWindow.opener = null;
    rangeCancelRef.current = false;
    setRangeExporting(true);
    setRangeProgress({ current: 0, total: days });
    const progressToastId = `range-export-${format}`;
    toast.loading(`기간 ${format.toUpperCase()} 생성 중... (0/${days}일)`, { id: progressToastId });
    const all: ExportRow[] = [];
    const failExport = (reason: string, opts?: { allowRetry?: boolean; kind?: ExportFailKind }) => {
      printWindow?.close();
      if (!alive.current) return;
      toast.dismiss(progressToastId);
      const kind = classifyExportError(reason, opts?.kind);
      const guide = EXPORT_HELP[kind];
      const allowRetry = opts?.allowRetry ?? guide.allowRetry;
      const failToastId = `${progressToastId}-fail`;
      toast.error(`기간 ${format.toUpperCase()} 내보내기 실패 · ${guide.title}`, {
        id: failToastId,
        description: (
          <div className="space-y-2">
            <p className="text-xs leading-relaxed text-muted-foreground">{guide.summary}</p>
            <p className="text-[11px] leading-relaxed text-muted-foreground/80">원인: {reason}</p>
            <button
              type="button"
              onClick={() => {
                setExportHelp({ kind, reason, format });
                toast.dismiss(failToastId);
              }}
              className="text-xs font-medium text-gold underline underline-offset-2 hover:text-gold/80"
            >
              자세한 도움말 보기 →
            </button>
          </div>
        ),
        duration: 14000,
        action: allowRetry
          ? {
              label: "재시도",
              onClick: () => {
                void exportRange(format);
              },
            }
          : undefined,
      });
    };
    try {
      for (let i = 0; i < days; i++) {
        if (rangeCancelRef.current || !alive.current) {
          printWindow?.close();
          toast.dismiss(progressToastId);
          toast.info(`기간 내보내기를 취소했습니다 (${i}/${days}일 처리)`);
          return;
        }
        const d = new Date(start);
        d.setDate(start.getDate() + i);
        try {
          all.push(...(await buildRowsForDate(d)));
        } catch (err) {
          const msg = safeActionError(err, "일정을 내보내지 못했습니다.");
          failExport(`${formatYMD(d)} 처리 중 오류: ${msg}`, { kind: "daily" });
          return;
        }
        setRangeProgress({ current: i + 1, total: days });
        toast.loading(`기간 ${format.toUpperCase()} 생성 중... (${i + 1}/${days}일)`, {
          id: progressToastId,
        });
        // 한 프레임 양보하여 취소 버튼이 반응하도록 함
        if (i % 3 === 2) {
          await new Promise((r) => setTimeout(r, 0));
        }
      }
    } finally {
      if (alive.current) {
        setRangeExporting(false);
        setRangeProgress({ current: 0, total: 0 });
      }
    }
    if (rangeCancelRef.current) {
      printWindow?.close();
      toast.dismiss(progressToastId);
      setRangeExporting(false);
      setRangeProgress({ current: 0, total: 0 });
      return;
    }
    const filtered = applyFilters(all);
    if (filtered.length === 0) {
      failExport("해당 기간/필터 조건에 일치하는 일정이 없습니다.", {
        kind: "empty",
        allowRetry: false,
      });
      setRangeExporting(false);
      setRangeProgress({ current: 0, total: 0 });
      return;
    }
    const orientation: "portrait" | "landscape" = resolveOrientation(days);
    const title = `기간 일정 (${rangeFrom} ~ ${rangeTo} · ${days}일)${filterSummary() ? ` · ${filterSummary()}` : ""}`;
    try {
      if (format === "csv") {
        const filename = `schedule_${rangeFrom}_to_${rangeTo}.csv`;
        const content = downloadCSV(filename, filtered);
        saveExportHistory({
          kind: "range",
          format: "csv",
          title,
          filename,
          content,
          rowCount: filtered.length,
        });
        toast.dismiss(progressToastId);
        toast.success(`기간 CSV 생성 완료 (${days}일, ${filtered.length}건)`);
      } else {
        const filename = `schedule_${rangeFrom}_to_${rangeTo}.pdf`;
        const html = openPDF(title, filtered, orientation, printWindow);
        if (html) {
          saveExportHistory({
            kind: "range",
            format: "pdf",
            title,
            filename,
            content: html,
            rowCount: filtered.length,
          });
          toast.dismiss(progressToastId);
          toast.success(`기간 PDF 생성 완료 (${days}일, ${filtered.length}건)`);
        } else {
          failExport("PDF 창을 열 수 없습니다.", { kind: "popup" });
        }
      }
    } catch (err) {
      const msg = safeActionError(err, "일정을 내보내지 못했습니다.");
      failExport(msg || "알 수 없는 오류가 발생했습니다.");
    } finally {
      setRangeExporting(false);
      setRangeProgress({ current: 0, total: 0 });
    }
  };

  const saveExportHistory = async (params: {
    kind: "selected" | "week" | "range";
    format: "csv" | "pdf";
    title: string;
    filename: string;
    content: string;
    rowCount: number;
  }) => {
    try {
      if (!alive.current || !ownerId) return;
      const { data: u } = await supabase.auth.getUser();
      const userId = u?.user?.id;
      if (!alive.current || !userId || userId !== ownerId) return;
      await supabase.from("export_history").insert({
        user_id: userId,
        kind: params.kind,
        format: params.format,
        title: params.title,
        filename: params.filename,
        content: params.content,
        row_count: params.rowCount,
        filters: {
          depositorSearch: depositorSearch.trim() || null,
          availableOnly,
          statuses: statusFilter ? Array.from(statusFilter) : null,
          timeFrom: timeFrom || null,
          timeTo: timeTo || null,
        },
      });
    } catch {
      // 이력 저장 실패는 무시 (사용자 다운로드는 이미 완료됨)
    }
  };

  // 적용된 필터 요약 문구
  const filterSummary = (): string => {
    const parts: string[] = [];
    const q = depositorSearch.trim();
    if (q) parts.push(`예약자: "${q}"`);
    if (availableOnly) parts.push("가용만");
    else if (statusFilter && statusFilter.size > 0) {
      parts.push(
        `상태: ${Array.from(statusFilter)
          .map((s) => STATUS_LABEL[s] ?? s)
          .join("/")}`,
      );
    }
    if (timeFrom || timeTo) {
      parts.push(`시간대: ${timeFrom || "처음"}~${timeTo || "끝"}`);
    }
    return parts.join(" · ");
  };

  return (
    <>
      <section className="rounded-2xl border border-gold/20 bg-card/40 backdrop-blur-sm p-5 mb-6">
        <h2 className="font-display text-lg font-semibold mb-1 flex items-center gap-2">
          <Clock className="h-4 w-4 text-gold" />
          가용시간 & 예약 현황
        </h2>
        <p className="text-xs text-muted-foreground mb-4">
          등록한 주간 가용시간과 실제 예약 현황을 한 화면에서 확인하세요. 날짜를 선택하면 해당 일의
          슬롯과 예약 목록이 표시됩니다.
        </p>
        <div className="mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-gold/15 bg-background/40 p-3">
          <Download className="h-3.5 w-3.5 text-gold" />
          <span className="text-xs text-muted-foreground mr-1">
            내보내기{filterSummary() ? ` (필터 적용: ${filterSummary()})` : ""}:
          </span>
          <Button
            size="sm"
            variant="outline"
            className="h-7 text-xs"
            onClick={() => exportSelected("csv")}
            disabled={!selected}
          >
            선택일 CSV
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="h-7 text-xs"
            onClick={() => exportSelected("pdf")}
            disabled={!selected}
          >
            선택일 PDF
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="h-7 text-xs"
            onClick={() => exportWeek("csv")}
          >
            주간 CSV
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="h-7 text-xs"
            onClick={() => exportWeek("pdf")}
          >
            주간 PDF
          </Button>
          <span className="text-[11px] text-muted-foreground ml-auto">
            주간: {formatYMD(weekStart)} ~{" "}
            {(() => {
              const d = new Date(weekStart);
              d.setDate(weekStart.getDate() + 6);
              return formatYMD(d);
            })()}
          </span>
        </div>
        {/* 사용자 지정 기간 내보내기 */}
        <div className="mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-gold/15 bg-background/40 p-3">
          <Download className="h-3.5 w-3.5 text-gold" />
          <span className="text-xs text-muted-foreground mr-1">기간 내보내기:</span>
          <input
            type="date"
            value={rangeFrom}
            onChange={(e) => setRangeFrom(e.target.value)}
            className="h-7 rounded-md border border-border/60 bg-background/60 px-2 text-xs"
          />
          <span className="text-xs text-muted-foreground">~</span>
          <input
            type="date"
            value={rangeTo}
            onChange={(e) => setRangeTo(e.target.value)}
            className="h-7 rounded-md border border-border/60 bg-background/60 px-2 text-xs"
          />
          {[7, 14, 30].map((n) => (
            <button
              key={n}
              type="button"
              onClick={() => {
                const s = new Date(today);
                const e = new Date(today);
                e.setDate(s.getDate() + n - 1);
                setRangeFrom(formatYMD(s));
                setRangeTo(formatYMD(e));
              }}
              className="h-7 rounded-md border border-border/60 bg-background/40 px-2 text-[11px] text-muted-foreground hover:text-foreground hover:border-gold/40"
            >
              오늘부터 {n}일
            </button>
          ))}
          <Button
            size="sm"
            variant="outline"
            className="h-7 text-xs"
            onClick={() => exportRange("csv")}
            disabled={rangeExporting}
          >
            {rangeExporting ? "내보내는 중..." : "기간 CSV"}
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="h-7 text-xs"
            onClick={() => exportRange("pdf")}
            disabled={rangeExporting}
          >
            {rangeExporting ? "내보내는 중..." : "기간 PDF"}
          </Button>
          {rangeExporting && (
            <Button
              size="sm"
              variant="destructive"
              className="h-7 text-xs"
              onClick={() => {
                rangeCancelRef.current = true;
              }}
            >
              취소
            </Button>
          )}
          {rangeExporting && rangeProgress.total > 0 && (
            <div className="flex w-full items-center gap-2 mt-1">
              <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-background/60 border border-border/40">
                <div
                  className="h-full bg-gold transition-all duration-150"
                  style={{
                    width: `${Math.round((rangeProgress.current / rangeProgress.total) * 100)}%`,
                  }}
                />
              </div>
              <span className="text-[11px] text-muted-foreground tabular-nums">
                {rangeProgress.current}/{rangeProgress.total}일 (
                {Math.round((rangeProgress.current / rangeProgress.total) * 100)}%)
              </span>
            </div>
          )}
          <div className="flex w-full flex-wrap items-center gap-2 mt-1">
            <span className="text-[11px] text-muted-foreground">PDF 방향:</span>
            {(
              [
                { v: "auto", label: "자동" },
                { v: "portrait", label: "세로" },
                { v: "landscape", label: "가로" },
              ] as const
            ).map((o) => (
              <button
                key={o.v}
                type="button"
                onClick={() => setOrientationMode(o.v)}
                disabled={rangeExporting}
                className={`h-7 rounded-md border px-2 text-[11px] transition-colors disabled:opacity-50 ${
                  orientationMode === o.v
                    ? "border-gold/60 bg-gold/10 text-foreground"
                    : "border-border/60 bg-background/40 text-muted-foreground hover:text-foreground hover:border-gold/40"
                }`}
              >
                {o.label}
              </button>
            ))}
            {orientationMode === "auto" && (
              <label className="flex items-center gap-1 text-[11px] text-muted-foreground">
                가로 전환 기준:
                <input
                  type="number"
                  min={1}
                  max={92}
                  value={autoLandscapeThreshold}
                  disabled={rangeExporting}
                  onChange={(e) => {
                    const n = parseInt(e.target.value, 10);
                    if (!isNaN(n) && n >= 1 && n <= 92) setAutoLandscapeThreshold(n);
                  }}
                  className="h-7 w-14 rounded-md border border-border/60 bg-background/40 px-2 text-[11px] text-foreground"
                />
                일 이상
              </label>
            )}
            <span className="text-[11px] text-muted-foreground">
              {(() => {
                if (!rangeFrom || !rangeTo) return "";
                const s = new Date(rangeFrom + "T00:00:00");
                const e = new Date(rangeTo + "T00:00:00");
                if (isNaN(s.getTime()) || isNaN(e.getTime()) || e < s) return "";
                const d = Math.floor((e.getTime() - s.getTime()) / 86400000) + 1;
                const o = resolveOrientation(d);
                return `→ ${o === "landscape" ? "가로" : "세로"}로 출력`;
              })()}
            </span>
          </div>
          <span className="text-[11px] text-muted-foreground ml-auto">
            {(() => {
              if (!rangeFrom || !rangeTo) return "";
              const s = new Date(rangeFrom + "T00:00:00");
              const e = new Date(rangeTo + "T00:00:00");
              if (isNaN(s.getTime()) || isNaN(e.getTime()) || e < s) return "";
              const d = Math.floor((e.getTime() - s.getTime()) / 86400000) + 1;
              return `${d}일`;
            })()}
          </span>
        </div>
        {/* 내보내기 컬럼 선택 */}
        <div className="mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-gold/15 bg-background/40 p-3">
          <span className="text-xs text-muted-foreground mr-1">내보낼 항목:</span>
          {EXPORT_COLUMNS.map((c) => {
            const checked = exportCols.has(c.key);
            return (
              <label
                key={c.key}
                className={`flex items-center gap-1.5 cursor-pointer rounded-md border px-2 py-1 text-xs transition-colors ${
                  checked
                    ? "border-gold/60 bg-gold/10 text-foreground"
                    : "border-border/60 bg-background/40 text-muted-foreground hover:text-foreground"
                }`}
              >
                <input
                  type="checkbox"
                  className="h-3 w-3 accent-[hsl(var(--gold,45_70%_55%))]"
                  checked={checked}
                  onChange={() => toggleExportCol(c.key)}
                />
                {c.label}
              </label>
            );
          })}
          <button
            type="button"
            onClick={() => setExportCols(new Set(EXPORT_COLUMNS.map((c) => c.key)))}
            className="ml-auto text-[11px] text-muted-foreground hover:text-foreground underline-offset-2 hover:underline"
          >
            전체 선택
          </button>
        </div>
        {/* 표시 필터: 화면과 내보내기에 모두 적용 */}
        <div className="mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-gold/15 bg-background/40 p-3">
          <span className="text-xs text-muted-foreground mr-1">표시 필터:</span>
          <button
            type="button"
            onClick={() => setAvailableOnly((v) => !v)}
            className={cn(
              "text-[11px] px-2 py-1 rounded-md border font-medium transition-all",
              availableOnly
                ? "border-gold bg-gold/20 text-gold"
                : "border-border bg-muted/20 text-muted-foreground hover:border-gold/40",
            )}
          >
            {availableOnly ? "✓ " : ""}가용만
          </button>
          <span className="text-[11px] text-muted-foreground mx-1">상태:</span>
          {blockingList.map((s) => {
            const active = !availableOnly && (statusFilter === null || statusFilter.has(s));
            return (
              <button
                key={s}
                type="button"
                disabled={availableOnly}
                onClick={() => {
                  setStatusFilter((prev) => {
                    const base = prev ?? new Set(blockingList);
                    const next = new Set(base);
                    if (next.has(s)) next.delete(s);
                    else next.add(s);
                    return next;
                  });
                }}
                className={cn(
                  "text-[11px] px-2 py-1 rounded-md border font-medium transition-all",
                  active
                    ? "border-mystic/40 bg-mystic/15 text-foreground"
                    : "border-border bg-muted/20 text-muted-foreground hover:border-gold/40",
                  availableOnly && "opacity-50 cursor-not-allowed",
                )}
              >
                {active ? "✓ " : ""}
                {STATUS_LABEL[s] ?? s}
              </button>
            );
          })}
          {(availableOnly || statusFilter !== null || depositorSearch || timeFrom || timeTo) && (
            <button
              type="button"
              onClick={() => {
                setAvailableOnly(false);
                setStatusFilter(null);
                setDepositorSearch("");
                setTimeFrom("");
                setTimeTo("");
              }}
              className="text-[11px] text-gold hover:underline ml-auto"
            >
              초기화
            </button>
          )}
        </div>
        <div className="mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-gold/15 bg-background/40 p-3">
          <span className="text-xs text-muted-foreground">시간대 필터:</span>
          <input
            type="time"
            value={timeFrom}
            onChange={(e) => setTimeFrom(e.target.value)}
            className="h-7 rounded-md border border-gold/20 bg-background/60 px-2 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-gold/40"
            aria-label="시간대 시작"
          />
          <span className="text-xs text-muted-foreground">~</span>
          <input
            type="time"
            value={timeTo}
            onChange={(e) => setTimeTo(e.target.value)}
            className="h-7 rounded-md border border-gold/20 bg-background/60 px-2 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-gold/40"
            aria-label="시간대 끝"
          />
          {(timeFrom || timeTo) && (
            <button
              type="button"
              onClick={() => {
                setTimeFrom("");
                setTimeTo("");
              }}
              className="text-[11px] text-gold hover:underline"
            >
              시간대 초기화
            </button>
          )}
          <span className="text-[11px] text-muted-foreground ml-auto">
            예약자·상태·시간대 필터는 화면 표시와 CSV/PDF·기간 내보내기에 함께 적용됩니다.
          </span>
        </div>
        <div className="mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-gold/15 bg-background/40 p-3">
          <span className="text-xs text-muted-foreground">
            예약 가능 시간 계산에 포함하는 취소 외 상태:
          </span>
          {blockingList.length === 0 ? (
            <span className="text-xs text-muted-foreground">
              선택된 표시 상태 없음 (실제 예약 가능 여부와는 별개)
            </span>
          ) : (
            blockingList.map((s) => (
              <span
                key={s}
                className="text-[11px] px-2 py-0.5 rounded-md border border-gold/30 bg-gold/10 text-gold font-medium"
              >
                {STATUS_LABEL[s] ?? s}
              </span>
            ))
          )}
        </div>
        <div className="grid md:grid-cols-2 gap-5">
          <div ref={calendarRef} className="flex justify-center md:justify-start scroll-mt-20">
            <Calendar
              mode="single"
              selected={selected}
              month={month}
              onMonthChange={setMonth}
              onSelect={setSelected}
              disabled={(date) => date < today}
              modifiers={{
                hasSlots: (date) =>
                  date >= today &&
                  monthRules !== null &&
                  applyDateAvailability(
                    rows,
                    monthRules.filter((rule) => rule.schedule_date === formatYMD(date)),
                    date.getDay(),
                  ).length > 0,
              }}
              modifiersClassNames={{
                hasSlots:
                  "relative after:content-[''] after:absolute after:bottom-1 after:left-1/2 after:-translate-x-1/2 after:h-1 after:w-1 after:rounded-full after:bg-gold",
              }}
              className={cn(
                "p-3 pointer-events-auto rounded-lg border border-gold/20 bg-background/40",
              )}
            />
          </div>
          <div>
            <div className="flex items-center justify-between gap-2 mb-2 flex-wrap">
              <p className="text-sm font-medium">
                {selected ? formatDate(selected) : "날짜를 선택하세요"}
              </p>
              {selected && (
                <div className="relative">
                  <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
                  <input
                    type="text"
                    value={depositorSearch}
                    onChange={(e) => setDepositorSearch(e.target.value)}
                    placeholder="예약자 이름 검색"
                    className="h-8 w-40 rounded-md border border-gold/20 bg-background/60 pl-7 pr-2 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-gold/40"
                  />
                </div>
              )}
            </div>
            {!selected ? (
              <p className="text-xs text-muted-foreground">달력에서 날짜를 골라주세요.</p>
            ) : preview.key !== selectedKey ? (
              <p role="status" className="text-sm">
                예약 가능 시간을 확인하고 있습니다.
              </p>
            ) : preview.error ? (
              <p role="alert" className="text-sm text-destructive">
                {preview.error}
              </p>
            ) : slotsForSelected.length === 0 ? (
              <>
                <p className="text-xs text-muted-foreground py-6 text-center rounded-lg border border-dashed border-border bg-muted/10">
                  이 날짜에는 예약 가능한 운영시간이 없습니다. 휴무·날짜별 예외를 확인해주세요.
                </p>
                {bookingsForSelected.length > 0 && <BookingList items={bookingsForSelected} />}
              </>
            ) : (
              (() => {
                const q = depositorSearch.trim().toLowerCase();
                const filteredSlots = slotsForSelected.filter((s) => {
                  if (availableOnly && !s.available) return false;
                  if (s.booking) {
                    if (statusFilter && !statusFilter.has(s.booking.status)) return false;
                    if (q && !(s.booking.depositor_name ?? "").toLowerCase().includes(q))
                      return false;
                  } else if (q) {
                    // 예약자 검색 중에는 가용 슬롯 숨김
                    return false;
                  }
                  if (timeFrom && s.time < timeFrom) return false;
                  if (timeTo && s.time > timeTo) return false;
                  return true;
                });
                const available = filteredSlots.filter((s) => s.available);
                const bookedCount = filteredSlots.filter((s) => s.booking).length;
                const pastCount = filteredSlots.filter((s) => s.past && !s.booking).length;
                return (
                  <>
                    <div className="flex flex-wrap gap-2">
                      {filteredSlots.map((s, i) => {
                        if (!s.booking) {
                          return (
                            <span
                              key={`${s.time}-${i}`}
                              className="text-xs px-2.5 py-1 rounded-md border border-gold/30 bg-gold/10 text-gold font-medium"
                              title={s.available ? "예약 가능" : "지난 시간"}
                            >
                              {s.time} · {s.duration}분{s.past ? " · 지난 시간" : ""}
                            </span>
                          );
                        }
                        const isConfirmed = s.booking.status === "confirmed";
                        return (
                          <span
                            key={`${s.time}-${i}`}
                            className={cn(
                              "text-xs px-2.5 py-1 rounded-md border font-medium",
                              isConfirmed
                                ? "border-mystic/40 bg-mystic/15 text-foreground"
                                : "border-border bg-muted/30 text-muted-foreground",
                            )}
                            title={`${STATUS_LABEL[s.booking.status] ?? s.booking.status}${
                              s.booking.depositor_name ? ` · ${s.booking.depositor_name}` : ""
                            }`}
                          >
                            {s.time} ·{" "}
                            {STATUS_LABEL[s.booking.status] ??
                              (s.booking.status === "occupied" ? "점유" : s.booking.status)}
                          </span>
                        );
                      })}
                    </div>
                    <p className="text-[11px] text-muted-foreground mt-2">
                      {q ? (
                        <>
                          검색 결과: 가용 시작 시간 {available.length}개 · 점유 {bookedCount}개 ·
                          지난 시간 {pastCount}개
                        </>
                      ) : (
                        <>
                          가용 시작 시간 {available.length}개 · 점유 {bookedCount}개 · 지난 시간{" "}
                          {pastCount}개
                        </>
                      )}
                    </p>
                    {bookingsForSelected.length > 0 && <BookingList items={bookingsForSelected} />}
                  </>
                );
              })()
            )}
            <p className="text-[11px] text-muted-foreground mt-3">
              * 달력 점은 휴무·예외를 반영한 운영시간 등록 표시입니다. 선택일의 30분 상담 가능
              시간은 고객 예약과 같은 DB 규칙으로 확인합니다. 점유 시작 시간 개수는 예약 건수와
              다릅니다.
            </p>
          </div>
        </div>
      </section>
      <Dialog
        open={!!exportHelp}
        onOpenChange={(o) => {
          if (!o) setExportHelp(null);
        }}
      >
        <DialogContent className="max-w-md">
          {exportHelp &&
            (() => {
              const kind = exportHelp.kind;
              const help = EXPORT_HELP[kind];
              const checks =
                exportHelpChecked[kind].length === help.steps.length
                  ? exportHelpChecked[kind]
                  : Array(help.steps.length).fill(false);
              const doneCount = checks.filter(Boolean).length;
              const allDone = doneCount === help.steps.length;
              return (
                <>
                  <DialogHeader>
                    <DialogTitle className="text-base">{help.title}</DialogTitle>
                    <DialogDescription className="text-xs leading-relaxed">
                      {help.summary}
                    </DialogDescription>
                  </DialogHeader>
                  <div className="space-y-3 text-sm">
                    <div>
                      <div className="mb-1.5 flex items-center justify-between">
                        <p className="text-xs font-medium text-foreground">해결 단계 체크리스트</p>
                        <div className="flex items-center gap-2">
                          <span
                            className={cn(
                              "text-[11px] font-medium tabular-nums",
                              allDone ? "text-primary" : "text-muted-foreground",
                            )}
                            aria-live="polite"
                          >
                            {doneCount}/{help.steps.length}
                            {allDone ? " · 완료" : ""}
                          </span>
                          <button
                            type="button"
                            onClick={() => resetHelpSteps(kind)}
                            className="text-[11px] text-muted-foreground underline-offset-2 hover:underline disabled:opacity-50"
                            disabled={doneCount === 0}
                          >
                            초기화
                          </button>
                        </div>
                      </div>
                      <ul className="space-y-1.5">
                        {help.steps.map((s, i) => {
                          const checked = checks[i];
                          const id = `help-step-${kind}-${i}`;
                          return (
                            <li
                              key={i}
                              className={cn(
                                "flex items-start gap-2 rounded-md border border-border/60 p-2 transition-colors",
                                checked && "bg-muted/40 border-border",
                              )}
                            >
                              <Checkbox
                                id={id}
                                checked={checked}
                                onCheckedChange={() => toggleHelpStep(kind, i)}
                                className="mt-0.5"
                              />
                              <label
                                htmlFor={id}
                                className={cn(
                                  "flex-1 cursor-pointer text-xs leading-relaxed",
                                  checked
                                    ? "text-muted-foreground line-through"
                                    : "text-foreground",
                                )}
                              >
                                <span className="mr-1 text-muted-foreground">{i + 1}.</span>
                                {s}
                              </label>
                            </li>
                          );
                        })}
                      </ul>
                      {allDone && (
                        <p className="mt-2 text-[11px] text-primary">
                          모든 단계를 완료했습니다. 다시 시도해 보세요.
                        </p>
                      )}
                    </div>
                    <div className="rounded-md border border-border bg-muted/30 p-2.5">
                      <p className="text-[11px] font-medium text-muted-foreground mb-0.5">
                        원인 메시지
                      </p>
                      <p className="text-[11px] font-mono break-all text-foreground/80">
                        {exportHelp.reason}
                      </p>
                    </div>
                  </div>
                  <DialogFooter className="gap-2 sm:gap-2">
                    <Button variant="outline" size="sm" onClick={() => setExportHelp(null)}>
                      닫기
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={jumpToCalendarFromHelp}
                      title={
                        /(\d{4}-\d{2}-\d{2})/.test(exportHelp.reason)
                          ? "오류가 발생한 날짜로 이동"
                          : "내보내기 시작일로 이동"
                      }
                    >
                      해당 날짜 캘린더로 이동
                    </Button>
                    {help.allowRetry && (
                      <Button
                        size="sm"
                        onClick={() => {
                          const fmt = exportHelp.format;
                          setExportHelp(null);
                          void exportRange(fmt);
                        }}
                      >
                        다시 시도
                      </Button>
                    )}
                  </DialogFooter>
                </>
              );
            })()}
        </DialogContent>
      </Dialog>
    </>
  );
}

function BookingList({
  items,
}: {
  items: Array<{
    time: string;
    status: string;
    depositor_name: string | null;
    duration_min: number;
    party_size: number | null;
    price: number | null;
  }>;
}) {
  return (
    <div className="mt-4 rounded-lg border border-gold/15 bg-background/40 p-3">
      <p className="text-xs font-medium text-muted-foreground mb-2">
        이 날짜의 예약 ({items.length}건)
      </p>
      <ul className="space-y-1.5">
        {items.map((b, i) => {
          const isConfirmed = b.status === "confirmed";
          return (
            <li key={`${b.time}-${i}`} className="flex flex-wrap items-center gap-2 text-xs">
              <span className="font-mono font-medium text-foreground w-12">{b.time}</span>
              <span className="text-muted-foreground">{b.duration_min}분</span>
              <span className="text-muted-foreground">
                {b.party_size == null ? "인원 확인 중" : `${b.party_size}명`}
              </span>
              <span className="text-muted-foreground">
                {b.price == null ? "금액 확인 중" : `${b.price.toLocaleString()}원`}
              </span>
              <span
                className={cn(
                  "px-1.5 py-0.5 rounded text-[10px] font-medium",
                  isConfirmed
                    ? "bg-mystic/15 text-foreground border border-mystic/30"
                    : "bg-muted/40 text-muted-foreground border border-border",
                )}
              >
                {STATUS_LABEL[b.status] ?? b.status}
              </span>
              <span className="text-muted-foreground truncate">{b.depositor_name ?? "—"}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
