import { withinCancellationWindow } from "@/lib/booking-cancellation";
import { canReportDeposit, depositReview, paidBooking, refundLabel } from "@/lib/deposit-review";
import { DepositReviewNotice } from "@/components/deposit-review-notice";
import { ConsultRoomLink } from "@/components/consult-room-link";
import { safeActionError } from "@/lib/action-error";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useState, useEffect, useRef, useCallback } from "react";
import { useServerFn } from "@tanstack/react-start";
import { avatarUploadStatusFn, uploadAvatarFn } from "@/lib/avatar.functions";
import { saveDisplayNameFn } from "@/lib/profile.functions";
import { AVATAR_MIME_TYPES, MAX_AVATAR_BYTES } from "@/lib/avatar-validation";
import { loadAccountProfile, resolveAvatarUrl, updateAccountPassword } from "@/lib/account-profile";
import {
  Calendar,
  Clock,
  User,
  Sparkles,
  Edit,
  X as XIcon,
  Loader2,
  CalendarCheck,
  Settings,
  Camera,
  KeyRound,
  Bell,
  Download,
  AlertCircle,
  HelpCircle,
} from "lucide-react";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import {
  useManualReduceMotion,
  useSystemReduceMotion,
  setManualReduceMotion,
} from "@/lib/motion-preference";
import { SiteHeader } from "@/components/site-header";
import { SiteFooter } from "@/components/site-footer";
import { DevelopmentDiagnostics } from "@/components/development-diagnostics";
import { CounselorWorkspaceLinks } from "@/components/counselor-workspace-links";
import { OperationsWorkspaceLinks } from "@/components/operations-workspace-links";
import { CounselorLibrary } from "@/components/counselor-library";
import { AccountPreferencesPanel } from "@/components/member-settings";
import { MyBookingCalendar } from "@/components/my-booking-calendar";
import { CancelBookingModal } from "@/components/cancel-booking-modal";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { BookingReviewEntry } from "@/components/tarotist-reviews";
import { ExportHistoryList } from "@/components/export-history-list";
import { useAuth } from "@/lib/auth";
import { toast } from "@/lib/toast-dedupe";
import { formatBookingDate } from "@/lib/format-booking-date";
import type { AccountBooking as Booking } from "@/lib/account-bookings";
import { useAccountBookings } from "@/hooks/use-account-bookings";
import { useAccountUnreadCount } from "@/hooks/use-account-unread-count";
import { useRescheduleNotices } from "@/hooks/use-reschedule-notices";

export const Route = createFileRoute("/mypage")({
  validateSearch: (input: Record<string, unknown>): { view?: "favorites" } =>
    input.view === "favorites" ? { view: "favorites" } : {},
  head: () => ({
    meta: [
      { title: "마이페이지 — 다온신타로" },
      {
        name: "description",
        content: "예정된 상담에 입장하거나 예약 변경과 문의 내역을 확인하세요.",
      },
    ],
  }),
  component: MyPage,
});

const statusLabel = {
  pending_payment: "입금 대기",
  confirmed: "예약 확정",
  completed: "완료",
  cancelled: "취소",
} as const;

function bookingStart(b: Pick<Booking, "booking_date" | "booking_time">) {
  return Date.parse(`${b.booking_date}T${b.booking_time.slice(0, 5)}:00+09:00`);
}

function ConsultationShortcuts() {
  return (
    <>
      <Button className="h-11 px-1.5 sm:px-3" size="sm" variant="outline" asChild>
        <Link to="/instant">실시간 상담</Link>
      </Button>
      <Button className="h-11 px-1.5 sm:px-3" size="sm" variant="outline" asChild>
        <Link to="/consult">예약 상담</Link>
      </Button>
      <Button className="h-11 px-1.5 sm:px-3" size="sm" variant="outline" asChild>
        <Link to="/messages">문의 채팅</Link>
      </Button>
      <Button className="h-11 px-1.5 sm:px-3" size="sm" variant="outline" asChild>
        <Link to="/payments/history">결제내역</Link>
      </Button>
    </>
  );
}

function ReservationControls({
  booking: b,
  now,
  openCancel,
  cancelling,
}: {
  booking: Booking;
  now: number;
  openCancel: () => void;
  cancelling: boolean;
}) {
  const live = !b.payment_environment || b.payment_environment === "live";
  const pending = canReportDeposit(b);
  const reviewing = !!depositReview(b);
  const untilStart = bookingStart(b) - now;
  const cancelAllowed = withinCancellationWindow(
    { booking_date: b.booking_date, booking_time: b.booking_time.slice(0, 5) },
    now,
  );
  return (
    <div className="flex w-full flex-wrap items-center gap-2 border-t border-gold/10 pt-3">
      {live && reviewing && <DepositReviewNotice flagged={!!b.deposit_flagged_at} />}
      {live && pending && (
        <Button variant="gold" size="sm" asChild>
          <Link
            to="/payments/checkout"
            search={{ bookingId: b.id }}
            data-testid="mypage-deposit-report-link"
          >
            입금 안내 · 보고
          </Link>
        </Button>
      )}
      {live && paidBooking(b) && <ConsultRoomLink bookingId={b.id} />}
      {live && b.tarotist_id && (
        <Button variant="outline" size="sm" asChild>
          <Link to="/messages" search={{ counselorId: b.tarotist_id, bookingId: b.id }}>
            이 예약 문의
          </Link>
        </Button>
      )}
      {b.is_instant && pending && live && (
        <Button asChild size="sm" variant="ghost">
          <Link to="/instant">미입금 취소</Link>
        </Button>
      )}
      {(!b.is_instant || b.status === "confirmed") && (
        <details className="w-full text-sm">
          <summary className="w-fit cursor-pointer py-2 font-medium text-muted-foreground hover:text-foreground">
            {b.is_instant ? "상담 상세" : "예약 관리"}
          </summary>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" asChild>
              <Link to="/booking/$bookingId" params={{ bookingId: b.id }}>
                예약 상세
              </Link>
            </Button>
            {!reviewing && b.status === "confirmed" && live && (
              <Button size="sm" variant="outline" asChild>
                <Link to="/consultation/$bookingId" params={{ bookingId: b.id }}>
                  상담 기록
                </Link>
              </Button>
            )}
            {!reviewing && !b.is_instant && untilStart > 0 && (
              <Button size="sm" variant="outline" asChild>
                <Link
                  to="/booking-change/$bookingId"
                  params={{ bookingId: b.id }}
                  search={{ tab: "change" }}
                >
                  <Edit className="h-3.5 w-3.5" />
                  시간 변경
                </Link>
              </Button>
            )}
            {!reviewing && !b.is_instant && cancelAllowed && (
              <Button
                size="sm"
                variant="ghost"
                onClick={openCancel}
                disabled={cancelling}
                className="text-destructive hover:text-destructive"
              >
                <XIcon className="h-3.5 w-3.5" />
                취소
              </Button>
            )}
          </div>
          {!reviewing && !b.is_instant && (
            <p className="mt-2 flex items-center gap-1 text-xs text-muted-foreground">
              <AlertCircle className="h-3 w-3 shrink-0" />
              {cancelAllowed
                ? "상담 시작 24시간 전까지 취소할 수 있어요."
                : "상담 시작 24시간 이내에는 취소할 수 없어요."}
            </p>
          )}
        </details>
      )}
    </div>
  );
}

const statusBadgeClass: Record<keyof typeof statusLabel, string> = {
  pending_payment: "bg-amber-500/15 text-amber-300 border-amber-500/40",
  confirmed: "bg-gold/15 text-gold border-gold/30",
  completed: "bg-secondary/40 text-muted-foreground border-border",
  cancelled: "bg-destructive/15 text-destructive border-destructive/30",
};

function getPaymentBadge(b: Booking) {
  const refund = refundLabel(b);
  if (refund)
    return {
      label: b.status === "cancelled" ? "취소 · " + refund : refund,
      className: statusBadgeClass.cancelled,
    };
  const review = depositReview(b);
  if (review) return { label: review, className: statusBadgeClass.pending_payment };
  return {
    label: statusLabel[b.status],
    className: statusBadgeClass[b.status],
  };
}

const favoritesReturn = "/mypage?view=favorites";

function MyPageMenuLinks({ signedIn }: { signedIn: boolean }) {
  return (
    <div className="flex flex-wrap gap-2">
      <Button variant="outline" asChild>
        {signedIn ? (
          <Link to="/mypage" search={{ view: "favorites" }}>
            찜목록
          </Link>
        ) : (
          <Link to="/login" search={{ redirectTo: favoritesReturn }}>
            찜목록
          </Link>
        )}
      </Button>
      {!signedIn && <ConsultationShortcuts />}
      <Button variant="outline" asChild>
        {signedIn ? (
          <Link to="/benefits" search={{ view: "coupons" }}>
            쿠폰함
          </Link>
        ) : (
          <Link to="/login" search={{ redirectTo: "/benefits?view=coupons" }}>
            쿠폰함
          </Link>
        )}
      </Button>
      <Button variant="outline" asChild>
        <Link to="/benefits">출석·혜택</Link>
      </Button>
      <Button variant="outline" asChild>
        {signedIn ? (
          <Link to="/benefits" search={{ view: "points" }}>
            포인트 내역
          </Link>
        ) : (
          <Link to="/login" search={{ redirectTo: "/benefits?view=points" }}>
            포인트 내역
          </Link>
        )}
      </Button>
      <Button variant="outline" asChild>
        <Link to="/events">이벤트</Link>
      </Button>
      <Button variant="outline" asChild>
        <Link to="/coupon-quotes">시험 견적</Link>
      </Button>
      <Button variant="outline" asChild>
        {signedIn ? (
          <Link to="/gifts">선물함</Link>
        ) : (
          <Link to="/login" search={{ redirectTo: "/gifts" }}>
            선물함
          </Link>
        )}
      </Button>
      <Button variant="outline" asChild>
        <Link to="/fortune" search={{ from: "mypage" }}>
          운세 기록
        </Link>
      </Button>
      <Button variant="outline" asChild>
        <Link to="/compatibility">궁합 기록</Link>
      </Button>
      <Button variant="outline" asChild>
        <Link to="/videos">영상 목록</Link>
      </Button>
      <Button variant="outline" asChild>
        <Link to="/videos/history">시청 기록</Link>
      </Button>
      <Button variant="outline" asChild>
        <Link to="/subscriptions">알림 구독</Link>
      </Button>
      <Button variant="outline" asChild>
        <Link to="/trial-deals" search={{ page: 1 }}>
          시험 특가
        </Link>
      </Button>
      <Button variant="outline" asChild>
        <Link to="/trial-deals/mine" search={{ page: 1 }}>
          내 시험 신청
        </Link>
      </Button>
      <Button variant="outlineGold" asChild>
        <Link to="/question-requests">질문 의뢰</Link>
      </Button>
      <Button variant="outline" asChild>
        <Link to="/audio-notes">음성 노트</Link>
      </Button>
      <Button variant="outline" asChild>
        {signedIn ? (
          <Link to="/my-reviews">내 후기</Link>
        ) : (
          <Link to="/login" search={{ redirectTo: "/my-reviews" }}>
            내 후기
          </Link>
        )}
      </Button>
      <Button variant="outline" asChild>
        <Link to="/community" search={{ scope: "mine" }}>
          내 글
        </Link>
      </Button>
      <Button variant="outline" asChild>
        <Link to="/questions" search={{ scope: "mine" }}>
          내 질문
        </Link>
      </Button>
      <Button variant="outline" asChild>
        <Link to="/counselor-apply">상담사 입점</Link>
      </Button>
      <Button variant="outline" asChild>
        <Link to="/support">고객센터</Link>
      </Button>
      <Button variant="outline" asChild>
        <Link to="/help">자주 묻는 질문</Link>
      </Button>
      <Button variant="outline" asChild>
        <Link to="/notices">서비스 공지</Link>
      </Button>
      <Button variant="outline" asChild>
        <Link to="/policies">정책 문서</Link>
      </Button>
    </div>
  );
}

function MyPage() {
  const { user, loading, error } = useAuth();
  const { view } = Route.useSearch();
  if (loading)
    return (
      <div
        className="min-h-screen flex items-center justify-center"
        role="status"
        aria-label="계정 확인 중"
      >
        <Loader2 className="h-6 w-6 animate-spin text-gold" aria-hidden="true" />
      </div>
    );
  if (!user)
    return (
      <div className="min-h-screen flex flex-col">
        <SiteHeader />
        <main className="container mx-auto max-w-4xl flex-1 space-y-6 px-4 py-10 pb-28">
          <section className="space-y-3">
            <h1 className="font-display text-3xl font-semibold">마이페이지</h1>
            <p className="text-sm text-muted-foreground">
              로그인하면 예약과 내 기록을 확인할 수 있어요.
            </p>
            {error && <p role="alert">{error}</p>}
            <Button variant="gold" asChild>
              <Link
                to="/login"
                search={{ redirectTo: view === "favorites" ? favoritesReturn : "/mypage" }}
              >
                로그인
              </Link>
            </Button>
          </section>
          <nav aria-label="서비스 메뉴">
            <MyPageMenuLinks signedIn={false} />
          </nav>
        </main>
        <SiteFooter />
      </div>
    );
  if (view === "favorites") {
    return (
      <div className="min-h-screen flex flex-col">
        <SiteHeader />
        <main className="container mx-auto w-full max-w-4xl flex-1 space-y-6 px-4 py-10 pb-28">
          <Link to="/mypage" search={{}} className="inline-flex min-h-11 items-center underline">
            마이페이지
          </Link>
          <CounselorLibrary mode="favorites" title="찜목록" headingLevel={1} />
        </main>
        <SiteFooter />
      </div>
    );
  }
  return <MyPageForAccount key={user.id} />;
}

function MyPageForAccount() {
  const { user, loading: authLoading } = useAuth();
  const userId = user?.id;
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const uploadAvatar = useServerFn(uploadAvatarFn);
  const checkAvatarStatus = useServerFn(avatarUploadStatusFn);
  const [avatarAvailable, setAvatarAvailable] = useState(false);
  const [avatarStatusChecked, setAvatarStatusChecked] = useState(false);
  useEffect(() => {
    let cancelled = false;
    setAvatarAvailable(false);
    setAvatarStatusChecked(false);
    if (!userId) return;
    void checkAvatarStatus()
      .then((status) => {
        if (!cancelled) setAvatarAvailable(status.available === true);
      })
      .catch(() => {
        /* Unknown server state cannot enable an upload. */
      })
      .finally(() => {
        if (!cancelled) setAvatarStatusChecked(true);
      });
    return () => {
      cancelled = true;
    };
  }, [userId, checkAvatarStatus]);
  const updateDisplayName = useServerFn(saveDisplayNameFn);
  const navigate = useNavigate();

  const unreadCount = useAccountUnreadCount(userId);
  const notifyReschedules = useRescheduleNotices((bookingId) =>
    navigate({
      to: "/booking-change/$bookingId",
      params: { bookingId },
      search: { tab: "history" },
    }),
  );
  const { bookings, bookingStatus, cancel, retryBookings } = useAccountBookings(
    userId,
    notifyReschedules,
  );
  const [bookingView, setBookingView] = useState<"list" | "calendar">("list");
  const [profileName, setProfileName] = useState<string>("");
  const [avatarUrl, setAvatarUrl] = useState<string>("");

  // 프로필 편집 다이얼로그
  const [profileOpen, setProfileOpen] = useState(false);
  const [draftName, setDraftName] = useState("");
  const [savingProfile, setSavingProfile] = useState(false);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // 비밀번호 변경 다이얼로그
  const [pwOpen, setPwOpen] = useState(false);
  const [newPw, setNewPw] = useState("");
  const [confirmPw, setConfirmPw] = useState("");
  const [savingPw, setSavingPw] = useState(false);

  // 예약 상태 필터
  const [statusFilter, setStatusFilter] = useState<"all" | Booking["status"]>("all");

  // 모션(애니메이션) 설정
  const manualReduceMotion = useManualReduceMotion();
  const systemReduceMotion = useSystemReduceMotion();

  // 인증되지 않으면 로그인으로
  useEffect(() => {
    if (!authLoading && !userId) {
      navigate({
        to: "/login",
        search: { redirectTo: window.location.pathname + window.location.search },
      });
    }
  }, [userId, authLoading, navigate]);

  useEffect(() => {
    if (!userId) return;
    const account = userId;
    let cancelled = false;
    async function loadProfile() {
      const { data } = await loadAccountProfile(account);
      if (cancelled) return;
      if (data?.display_name) setProfileName(data.display_name);
      if (!data?.avatar_url) return;
      const url = await resolveAvatarUrl(data.avatar_url, account);
      if (!cancelled) setAvatarUrl(url);
    }
    void loadProfile().catch(() => {
      // Profile labels can fall back to the authenticated user's information.
    });
    return () => {
      cancelled = true;
    };
  }, [userId]);

  // 상담 시작과 종료는 기기 날짜 대신 한국 시간의 예약 시각을 기준으로 계산한다.
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const timer = window.setInterval(tick, 30000);
    window.addEventListener("focus", tick);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", tick);
    };
  }, []);
  const currentBooking = (b: Booking) => {
    if (depositReview(b)) return true;
    if (b.status !== "confirmed" && b.status !== "pending_payment") return false;
    return bookingStart(b) + (b.duration_min ?? 30) * 60_000 > now;
  };
  const filteredBookings =
    statusFilter === "all"
      ? bookings
      : bookings.filter((b) => (depositReview(b) ? "pending_payment" : b.status) === statusFilter);
  const upcoming = filteredBookings
    .filter(currentBooking)
    .sort(
      (a, b) =>
        Number(!!b.is_instant) - Number(!!a.is_instant) || bookingStart(a) - bookingStart(b),
    );
  const past = filteredBookings.filter((b) => !currentBooking(b));

  const formatDate = (d: string) => formatBookingDate(d);

  // ── 프로필 편집 ────────────────────────────────────────────
  const openProfileEdit = () => {
    setDraftName(profileName || "");
    setProfileOpen(true);
  };

  const saveProfile = async () => {
    if (!userId) return;
    const trimmed = draftName.trim();
    if (trimmed.length < 1) {
      toast.error("닉네임을 입력해주세요");
      return;
    }
    setSavingProfile(true);
    try {
      const saved = await updateDisplayName({ data: { displayName: trimmed } });
      if (!active.current) return;
      setProfileName(saved.displayName ?? trimmed);
      toast.success("프로필이 저장되었습니다");
      setProfileOpen(false);
    } catch (error) {
      if (!active.current) return;
      toast.error(safeActionError(error, "프로필 저장에 실패했어요"));
    } finally {
      if (active.current) setSavingProfile(false);
    }
  };

  const handleAvatarSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !userId) return;
    if (!avatarAvailable) {
      e.target.value = "";
      return;
    }

    if (!AVATAR_MIME_TYPES.some((type) => type === file.type)) {
      toast.error("PNG, JPEG, WebP 이미지만 업로드 가능합니다");
      return;
    }
    if (file.size > MAX_AVATAR_BYTES) {
      toast.error("5MB 이하 이미지를 선택해주세요");
      return;
    }

    setUploadingAvatar(true);
    try {
      const form = new FormData();
      form.set("avatar", file);
      form.set("requestId", crypto.randomUUID());
      const { path } = await uploadAvatar({ data: form });
      if (!active.current) return;
      const resolvedUrl = await resolveAvatarUrl(path, userId);
      if (!active.current) return;
      setAvatarUrl(resolvedUrl);
      toast.success("프로필 사진이 변경되었습니다");
    } catch (error) {
      if (!active.current) return;
      toast.error(
        safeActionError(error, "프로필 사진을 저장하지 못했어요. 기존 사진은 유지됩니다."),
      );
    } finally {
      if (active.current) {
        setUploadingAvatar(false);
        if (fileInputRef.current) fileInputRef.current.value = "";
      }
    }
  };

  // ── 비밀번호 변경 ──────────────────────────────────────────
  const savePassword = async () => {
    if (newPw.length < 6) {
      toast.error("비밀번호는 6자 이상이어야 합니다");
      return;
    }
    if (newPw !== confirmPw) {
      toast.error("비밀번호가 일치하지 않습니다");
      return;
    }
    setSavingPw(true);
    const { error } = await updateAccountPassword(newPw);
    if (!active.current) return;
    setSavingPw(false);
    if (error) {
      toast.error(
        safeActionError(
          error,
          error.code === "same_password"
            ? "기존과 다른 비밀번호를 입력해 주세요."
            : error.code === "weak_password"
              ? "더 안전한 비밀번호를 입력해 주세요."
              : "비밀번호를 변경하지 못했어요. 잠시 후 다시 시도해 주세요.",
        ),
      );
      return;
    }
    toast.success("비밀번호가 변경되었습니다");
    setPwOpen(false);
    setNewPw("");
    setConfirmPw("");
  };

  if (authLoading || !userId) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-gold" />
      </div>
    );
  }

  return (
    <div className="min-h-screen flex flex-col">
      <SiteHeader />

      <main className="flex-1 container mx-auto max-w-4xl px-4 py-6 sm:py-10">
        {/* 프로필 */}
        <div className="flex items-center gap-4 mb-6 flex-wrap">
          <div className="relative group">
            <div className="w-16 h-16 rounded-full bg-gold-gradient flex items-center justify-center text-gold-foreground overflow-hidden">
              {avatarUrl ? (
                <img src={avatarUrl} alt="프로필" className="w-full h-full object-cover" />
              ) : (
                <User className="h-7 w-7" />
              )}
            </div>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={uploadingAvatar || !avatarAvailable}
              className="absolute -bottom-1 -right-1 w-7 h-7 rounded-full bg-card border border-gold/40 flex items-center justify-center hover:bg-gold/15 transition-colors disabled:opacity-60"
              aria-label="프로필 사진 변경"
              aria-describedby={avatarAvailable ? undefined : "avatar-availability"}
            >
              {uploadingAvatar ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-gold" />
              ) : (
                <Camera className="h-3.5 w-3.5 text-gold" />
              )}
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept={AVATAR_MIME_TYPES.join(",")}
              disabled={!avatarAvailable || uploadingAvatar}
              className="hidden"
              onChange={handleAvatarSelect}
            />
          </div>
          <div className="min-w-40 flex-1">
            {!avatarAvailable && (
              <p
                id="avatar-availability"
                role="status"
                className="mb-2 text-sm text-muted-foreground"
              >
                {avatarStatusChecked
                  ? "지금은 사진을 변경할 수 없어요."
                  : "사진 변경 상태를 확인하고 있어요."}
              </p>
            )}
            <h1 className="font-display text-2xl font-semibold break-words">
              {profileName || user?.email?.split("@")[0]} 님
            </h1>
            <p className="text-sm text-muted-foreground flex items-center gap-2 truncate">
              <Sparkles className="h-3.5 w-3.5 text-gold" />
              {user?.email}
            </p>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => window.dispatchEvent(new CustomEvent("notifications:focus-latest"))}
            aria-label={`알림 보기${unreadCount > 0 ? `, 읽지 않음 ${unreadCount}개` : ""}`}
            className="relative"
            data-testid="mypage-unread-badge"
            data-unread-count={unreadCount}
          >
            <Bell className="h-3.5 w-3.5" />
            알림
            {unreadCount > 0 && (
              <span className="ml-1 inline-flex items-center justify-center min-w-[1.25rem] h-5 px-1.5 rounded-full bg-destructive text-destructive-foreground text-[10px] font-semibold">
                {unreadCount > 99 ? "99+" : unreadCount}
              </span>
            )}
          </Button>
          <Button variant="outline" size="sm" onClick={openProfileEdit}>
            <Edit className="h-3.5 w-3.5" />
            프로필 편집
          </Button>
        </div>

        <div className="mb-6 space-y-3">
          <CounselorWorkspaceLinks />
          <nav className="grid grid-cols-2 gap-2 sm:flex" aria-label="상담 바로가기">
            <ConsultationShortcuts />
          </nav>
        </div>

        {/* 예정된 예약 */}
        <Tabs defaultValue="bookings" className="w-full">
          <TabsList className="bg-card/40 border border-gold/20 h-auto min-h-11 w-full flex-wrap justify-start gap-1 p-1 mb-6">
            <TabsTrigger
              value="bookings"
              className="data-[state=active]:bg-gold/15 data-[state=active]:text-gold gap-1.5 px-4"
            >
              <CalendarCheck className="h-4 w-4" />내 예약
            </TabsTrigger>
            <TabsTrigger
              value="exports"
              className="data-[state=active]:bg-gold/15 data-[state=active]:text-gold gap-1.5 px-4"
            >
              <Download className="h-4 w-4" />
              내보내기 이력
            </TabsTrigger>
            <TabsTrigger
              value="settings"
              className="data-[state=active]:bg-gold/15 data-[state=active]:text-gold gap-1.5 px-4"
            >
              <Settings className="h-4 w-4" />
              환경설정
            </TabsTrigger>
            <TabsTrigger
              value="counselors"
              className="data-[state=active]:bg-gold/15 data-[state=active]:text-gold px-4"
            >
              찜 · 최근 본
            </TabsTrigger>
          </TabsList>

          <TabsContent value="counselors" className="space-y-8">
            <CounselorLibrary mode="favorites" title="찜한 상담사" />
            <CounselorLibrary mode="recent" title="최근 본 상담사" />
            <CounselorLibrary mode="searches" title="최근 검색어" />
          </TabsContent>

          <TabsContent value="bookings" className="mt-0 space-y-12">
            {bookingStatus === "ready" && (
              <div role="group" aria-label="예약 보기 방식" className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant={bookingView === "list" ? "default" : "outline"}
                  aria-pressed={bookingView === "list"}
                  onClick={() => setBookingView("list")}
                >
                  목록 보기
                </Button>
                <Button
                  type="button"
                  variant={bookingView === "calendar" ? "default" : "outline"}
                  aria-pressed={bookingView === "calendar"}
                  onClick={() => setBookingView("calendar")}
                >
                  월간 달력 보기
                </Button>
              </div>
            )}
            {bookingStatus === "ready" && bookingView === "calendar" && (
              <MyBookingCalendar bookings={bookings} statusLabels={statusLabel} />
            )}
            <section hidden={bookingStatus === "ready" && bookingView === "calendar"}>
              <div className="flex items-center justify-between gap-4 mb-4 flex-wrap">
                <h2 className="font-display text-xl font-semibold">
                  {bookingStatus === "ready" ? `예정된 상담 (${upcoming.length})` : "내 예약 내역"}
                </h2>
                {bookingStatus === "ready" && (
                  <Select
                    value={statusFilter}
                    onValueChange={(v) => setStatusFilter(v as "all" | Booking["status"])}
                  >
                    <SelectTrigger className="w-40 h-9 bg-card/40 border-gold/20 text-sm">
                      <SelectValue placeholder="전체 상태" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">전체</SelectItem>
                      <SelectItem value="pending_payment">입금 대기·확인 중</SelectItem>
                      <SelectItem value="confirmed">예약 확정</SelectItem>
                      <SelectItem value="completed">완료</SelectItem>
                      <SelectItem value="cancelled">취소</SelectItem>
                    </SelectContent>
                  </Select>
                )}
              </div>

              {bookingStatus === "loading" ? (
                <div role="status" className="flex justify-center py-10">
                  <Loader2 className="h-6 w-6 animate-spin text-gold" aria-hidden="true" />
                  <span className="sr-only">예약 내역을 불러오는 중이에요.</span>
                </div>
              ) : bookingStatus === "error" ? (
                <div className="space-y-3 rounded-2xl border p-5">
                  <p role="alert">예약 내역을 불러오지 못했어요.</p>
                  <Button type="button" variant="outline" onClick={retryBookings}>
                    예약 내역 다시 불러오기
                  </Button>
                </div>
              ) : upcoming.length === 0 && statusFilter !== "all" ? (
                past.length === 0 ? (
                  <p className="py-4 text-sm text-muted-foreground">선택한 상태의 예약이 없어요.</p>
                ) : null
              ) : upcoming.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-gold/30 p-5 sm:p-10 text-center">
                  <p className="text-muted-foreground mb-4">예정된 상담이 없습니다.</p>
                  <Button variant="gold" asChild>
                    <Link to="/consult">예약 상담 신청</Link>
                  </Button>
                </div>
              ) : (
                <div className="space-y-3">
                  {upcoming.map((b) => (
                    <div
                      key={b.id}
                      className="rounded-2xl border border-gold/20 bg-card/40 backdrop-blur-sm p-5"
                    >
                      <div className="flex items-start justify-between gap-4 flex-wrap">
                        <div className="flex-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-2 mb-2">
                            {b.is_instant && <span className="text-xs text-gold">실시간 상담</span>}
                            {(() => {
                              const badge = getPaymentBadge(b);
                              return (
                                <span
                                  className={`text-xs px-2 py-0.5 rounded-md border ${badge.className}`}
                                >
                                  {badge.label}
                                </span>
                              );
                            })()}
                            {b.reschedule_status === "pending" && (
                              <span className="text-xs px-2 py-0.5 rounded-md border bg-blue-500/15 text-blue-300 border-blue-500/40">
                                변경 대기
                              </span>
                            )}
                            {b.reschedule_status === "approved" && (
                              <span className="text-xs px-2 py-0.5 rounded-md border bg-emerald-500/15 text-emerald-300 border-emerald-500/40">
                                변경 반영됨
                              </span>
                            )}
                            {b.reschedule_status === "rejected" && (
                              <span className="text-xs px-2 py-0.5 rounded-md border bg-destructive/15 text-destructive border-destructive/30">
                                변경 반려
                              </span>
                            )}
                          </div>
                          {b.payment_environment && b.payment_environment !== "live" && (
                            <p className="text-sm text-gold mb-2">
                              테스트 예약 · 실제 결제 아님 ·{" "}
                              {b.payment_environment === "simulation" ? "로컬 모의" : "결제사 TEST"}
                            </p>
                          )}
                          {b.is_instant && canReportDeposit(b) && (
                            <p className="mb-1 text-sm text-gold">
                              수락 후 5분 안에 입금 보고를 마쳐 주세요.
                            </p>
                          )}
                          {!canReportDeposit(b) || b.is_instant ? (
                            <p
                              className="font-display text-lg font-semibold mb-2"
                              data-testid={`tarotist-text-${b.id}`}
                            >
                              {b.tarotists?.name} ({b.tarotists?.title})
                            </p>
                          ) : (
                            <Link
                              to="/booking-change/$bookingId"
                              params={{ bookingId: b.id }}
                              search={{ tab: "change" as const }}
                              className="block hover:text-gold transition-colors"
                              data-testid={`tarotist-link-${b.id}`}
                            >
                              <p className="font-display text-lg font-semibold mb-2">
                                {b.tarotists?.name} ({b.tarotists?.title})
                              </p>
                            </Link>
                          )}
                          <div className="flex items-center gap-4 text-sm text-muted-foreground flex-wrap">
                            <span className="flex items-center gap-1.5">
                              <Calendar className="h-4 w-4 text-gold" />
                              {formatDate(b.booking_date)}
                            </span>
                            {!b.is_instant && (
                              <span className="flex items-center gap-1.5">
                                <Clock className="h-4 w-4 text-gold" />
                                {b.booking_time.slice(0, 5)}
                              </span>
                            )}
                            <span>
                              {b.party_size}명 · {b.duration_min}분
                            </span>
                            <span>예약 금액 {b.price.toLocaleString()}원</span>
                          </div>
                          {b.reschedule_status === "pending" &&
                            b.pending_reschedule_date &&
                            b.pending_reschedule_time && (
                              <p className="text-xs text-blue-300 mt-2">
                                요청한 시간: {formatDate(b.pending_reschedule_date)} ·{" "}
                                {b.pending_reschedule_time.slice(0, 5)} (관리자 확인 중)
                              </p>
                            )}
                        </div>
                        <ReservationControls
                          booking={b}
                          now={now}
                          openCancel={() => cancel.openCancelModal(b)}
                          cancelling={cancel.cancelling}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* 지난 기록 */}
            {bookingStatus === "ready" && past.length > 0 && (
              <section hidden={bookingView === "calendar"}>
                <h2 className="font-display text-xl font-semibold mb-4">지난 상담</h2>
                <div className="space-y-3">
                  {past.map((b) => (
                    <div
                      key={b.id}
                      className="rounded-2xl border border-border bg-card/20 p-5 opacity-80"
                    >
                      <div className="flex items-center justify-between flex-wrap gap-2">
                        <div>
                          <p className="font-medium">{b.tarotists?.name}</p>
                          <p className="text-xs text-muted-foreground mt-1">
                            {formatDate(b.booking_date)} ·{" "}
                            {b.is_instant ? "실시간 상담" : b.booking_time.slice(0, 5)}
                          </p>
                          <p className="text-xs text-muted-foreground mt-1">
                            {b.party_size}명 · {b.duration_min}분 · 예약 금액{" "}
                            {b.price.toLocaleString()}원
                          </p>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          {b.tarotist_id &&
                            (!b.payment_environment || b.payment_environment === "live") && (
                              <Button variant="outline" size="sm" asChild>
                                <Link
                                  to="/messages"
                                  search={{ counselorId: b.tarotist_id, bookingId: b.id }}
                                >
                                  지난 예약 문의
                                </Link>
                              </Button>
                            )}
                          <span
                            className={`text-xs px-2 py-0.5 rounded-md border ${getPaymentBadge(b).className}`}
                          >
                            {getPaymentBadge(b).label}
                          </span>
                          {(b.status === "confirmed" ||
                            b.status === "completed" ||
                            (b.status === "cancelled" &&
                              b.is_instant &&
                              b.paid_at &&
                              b.payment_environment === "live")) &&
                            (!b.payment_environment || b.payment_environment === "live") && (
                              <Button variant="outline" size="sm" asChild>
                                <Link to="/consult-room/$bookingId" params={{ bookingId: b.id }}>
                                  {b.is_instant && b.status !== "completed"
                                    ? "입장·환불 확인"
                                    : "대화 내역"}
                                </Link>
                              </Button>
                            )}
                          {(b.status === "confirmed" || b.status === "completed") &&
                            (!b.payment_environment || b.payment_environment === "live") && (
                              <Button variant="gold" size="sm" asChild>
                                <Link to="/consultation/$bookingId" params={{ bookingId: b.id }}>
                                  상담 기록
                                </Link>
                              </Button>
                            )}
                          {b.status === "completed" && b.tarotist_id && (
                            <Button variant="outline" size="sm" asChild>
                              <Link to="/consult" search={{ tarotistId: b.tarotist_id }}>
                                같은 선생님에게 다시 예약
                              </Link>
                            </Button>
                          )}
                        </div>
                      </div>
                      {b.status === "cancelled" &&
                        !b.paid_at &&
                        b.deposit_reported_at &&
                        !refundLabel(b) && (
                          <DepositReviewNotice cancelled flagged={!!b.deposit_flagged_at} />
                        )}
                      {refundLabel(b) && (
                        <p className="mt-2 text-sm">
                          환불 금액 {(b.refund_amount ?? 0).toLocaleString("ko-KR")}원 ·{" "}
                          <Link className="underline" to="/payments/history">
                            처리 내역 보기
                          </Link>
                        </p>
                      )}
                      {b.status === "completed" && <BookingReviewEntry bookingId={b.id} />}
                    </div>
                  ))}
                </div>
              </section>
            )}
          </TabsContent>

          <TabsContent value="exports" className="mt-0">
            <div className="flex items-center justify-between mb-4 flex-wrap gap-2">
              <h2 className="font-display text-xl font-semibold">최근 내보내기</h2>
              <p className="text-xs text-muted-foreground">
                가용시간 관리 페이지에서 내보낸 CSV/PDF를 다시 다운로드할 수 있습니다 (최근 30건).
              </p>
            </div>
            {user && <ExportHistoryList userId={userId} />}
          </TabsContent>

          <TabsContent value="settings" className="mt-0 space-y-6">
            <AccountPreferencesPanel />
            <Button variant="outlineGold" asChild>
              <Link to="/account-settings">계정 연결 · 탈퇴 신청 관리</Link>
            </Button>

            {/* 화면 표시 (모션) 설정 */}
            <section className="rounded-2xl border border-gold/20 bg-card/40 backdrop-blur-sm p-6">
              <div className="flex items-center gap-2 mb-1">
                <Sparkles className="h-4 w-4 text-gold" />
                <h2 className="font-display text-lg font-semibold">화면 표시</h2>
              </div>
              <p className="text-xs text-muted-foreground mb-5">
                애니메이션이 불편하다면 직접 끌 수 있어요.
              </p>
              <div className="flex items-start justify-between gap-4 py-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <Label htmlFor="reduce-motion-switch" className="text-sm font-medium">
                      애니메이션 줄이기
                    </Label>
                    <TooltipProvider delayDuration={150}>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <button
                            type="button"
                            aria-label="애니메이션 줄이기 설명 보기"
                            className="text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-full"
                          >
                            <HelpCircle className="h-4 w-4" aria-hidden="true" />
                          </button>
                        </TooltipTrigger>
                        <TooltipContent
                          side="top"
                          className="max-w-[16rem] text-xs leading-relaxed"
                        >
                          이 설정은 통계 화면의 기간 비교(period-comparison) 차트·범례 전환 속도까지
                          함께 조절합니다. 켜면 전환 시간이 200ms에서 100ms로 짧아지고 이동·스크롤이
                          즉시 일어나며, 기기 설정의 “동작 줄이기”가 켜져 있으면 자동으로 같은 값이
                          적용됩니다.
                        </TooltipContent>
                      </Tooltip>
                    </TooltipProvider>
                  </div>
                  <p className="text-xs text-muted-foreground mt-1">
                    {systemReduceMotion
                      ? "기기 설정에서 이미 애니메이션 최소화가 켜져 있어 항상 적용됩니다."
                      : "전환·이동 효과를 최소화하고 화면이 즉시 바뀝니다."}
                  </p>
                </div>
                <Switch
                  id="reduce-motion-switch"
                  checked={manualReduceMotion || systemReduceMotion}
                  disabled={systemReduceMotion}
                  onCheckedChange={(v) => {
                    setManualReduceMotion(v);
                    toast.success(v ? "애니메이션을 줄입니다" : "애니메이션을 다시 사용합니다");
                  }}
                />
              </div>
            </section>

            {/* 계정 보안 */}
            <section className="rounded-2xl border border-gold/20 bg-card/40 backdrop-blur-sm p-6">
              <div className="flex items-center gap-2 mb-1">
                <KeyRound className="h-4 w-4 text-gold" />
                <h2 className="font-display text-lg font-semibold">계정 보안</h2>
              </div>
              <p className="text-xs text-muted-foreground mb-5">
                안전한 비밀번호를 주기적으로 변경해주세요.
              </p>
              <Button variant="outline" onClick={() => setPwOpen(true)}>
                <KeyRound className="h-4 w-4" />
                비밀번호 변경
              </Button>
            </section>
          </TabsContent>
        </Tabs>
        <div className="mt-6 empty:hidden">
          <OperationsWorkspaceLinks />
        </div>
        <section
          aria-label="내 서비스 바로가기"
          className="mt-10 space-y-4 border-t border-gold/15 pt-6"
        >
          <h2 className="font-display text-xl font-semibold">내 서비스 바로가기</h2>
          <MyPageMenuLinks signedIn />
        </section>
      </main>

      {/* 프로필 편집 다이얼로그 */}
      <Dialog open={profileOpen} onOpenChange={setProfileOpen}>
        <DialogContent className="bg-card border-gold/30">
          <DialogHeader>
            <DialogTitle className="font-display text-xl">프로필 편집</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div>
              <Label className="block text-sm text-gold mb-2">닉네임</Label>
              <Input
                value={draftName}
                onChange={(e) => setDraftName(e.target.value)}
                placeholder="표시할 이름"
                maxLength={30}
                className="bg-input/50 border-gold/20"
              />
              <p className="text-xs text-muted-foreground mt-2">
                타로 선생님과 마이페이지에 표시됩니다.
              </p>
            </div>
          </div>
          <DialogFooter className="gap-2">
            <Button variant="ghost" onClick={() => setProfileOpen(false)}>
              취소
            </Button>
            <Button variant="gold" onClick={saveProfile} disabled={savingProfile}>
              {savingProfile && <Loader2 className="h-4 w-4 animate-spin" />}
              저장
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 비밀번호 변경 다이얼로그 */}
      <Dialog open={pwOpen} onOpenChange={setPwOpen}>
        <DialogContent className="bg-card border-gold/30">
          <DialogHeader>
            <DialogTitle className="font-display text-xl">비밀번호 변경</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div>
              <Label className="block text-sm text-gold mb-2">새 비밀번호 (6자 이상)</Label>
              <Input
                type="password"
                value={newPw}
                onChange={(e) => setNewPw(e.target.value)}
                placeholder="••••••••"
                autoComplete="new-password"
                className="bg-input/50 border-gold/20"
              />
            </div>
            <div>
              <Label className="block text-sm text-gold mb-2">새 비밀번호 확인</Label>
              <Input
                type="password"
                value={confirmPw}
                onChange={(e) => setConfirmPw(e.target.value)}
                placeholder="••••••••"
                autoComplete="new-password"
                className="bg-input/50 border-gold/20"
              />
            </div>
          </div>
          <DialogFooter className="gap-2">
            <Button variant="ghost" onClick={() => setPwOpen(false)}>
              취소
            </Button>
            <Button variant="gold" onClick={savePassword} disabled={savingPw}>
              {savingPw && <Loader2 className="h-4 w-4 animate-spin" />}
              변경
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 예약 취소 확인 모달 */}
      <CancelBookingModal cancel={cancel} open={!!cancel.cancelTarget} />

      <SiteFooter />
      <DevelopmentDiagnostics />
    </div>
  );
}
