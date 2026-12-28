import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { teacherOpenBookingInquiryFn } from "@/lib/teacher-inbox.functions";
import { ConsultRoomLink } from "@/components/consult-room-link";
import { Button } from "./ui/button";

export function TeacherBookingMode({ instant }: { instant: boolean }) {
  return (
    <span
      className={
        instant
          ? "rounded-full bg-gold/15 px-2 py-1 text-xs text-gold"
          : "rounded-full bg-muted px-2 py-1 text-xs text-muted-foreground"
      }
    >
      {instant ? "실시간 상담" : "예약 상담"}
    </span>
  );
}

function CustomerInquiry({
  actorId,
  bookingId,
  roomId,
}: {
  actorId: string;
  bookingId: string;
  roomId?: string;
}) {
  const open = useServerFn(teacherOpenBookingInquiryFn);
  const navigate = useNavigate();
  const live = useRef(false),
    lock = useRef(false);
  const [busy, setBusy] = useState(false),
    [failed, setFailed] = useState(false);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  async function start() {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setFailed(false);
    try {
      const result = await open({ data: { actorId, bookingId } });
      if (!live.current) return;
      if (result.actorId !== actorId || result.bookingId !== bookingId) throw Error("계정 변경");
      await navigate({ to: "/messages/$roomId", params: { roomId: result.roomId } });
    } catch {
      if (live.current) setFailed(true);
    } finally {
      lock.current = false;
      if (live.current) setBusy(false);
    }
  }
  if (roomId && !busy)
    return (
      <Button size="sm" variant="ghost" className="px-1.5" asChild>
        <Link to="/messages/$roomId" params={{ roomId }}>
          고객 문의
        </Link>
      </Button>
    );
  return (
    <>
      <Button size="sm" variant="outline" disabled={busy} onClick={() => void start()}>
        {busy ? "문의방 여는 중…" : "고객 문의 시작"}
      </Button>
      {failed && (
        <span role="alert" className="text-sm">
          문의방을 열 수 없어요. 담당 예약과 문의 제한 상태를 확인해 주세요.
        </span>
      )}
    </>
  );
}

export function TeacherBookingActions({
  actorId,
  bookingId,
  status,
  timing,
  roomId,
  canOpen = false,
  schedule,
}: {
  actorId: string;
  bookingId: string;
  status: string;
  timing?: "current" | "past" | "upcoming";
  roomId?: string;
  canOpen?: boolean;
  schedule: {
    payment_environment: string;
    reschedule_status: string | null;
    pending_reschedule_date: string | null;
    pending_reschedule_time: string | null;
  };
}) {
  if (schedule.payment_environment && schedule.payment_environment !== "live")
    return (
      <p className="px-4 pb-3 text-sm text-muted-foreground">테스트 예약 · 실제 상담방 이용 불가</p>
    );
  const change =
    schedule.reschedule_status === "pending" &&
    schedule.pending_reschedule_date &&
    schedule.pending_reschedule_time &&
    status !== "completed" &&
    status !== "cancelled";
  const hasRoom = status === "confirmed" || status === "completed";
  const startable = canOpen && (hasRoom || status === "pending_payment");
  if (!change && !hasRoom && !roomId && !startable) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 px-4 pb-3">
      {change && (
        <p className="w-full text-sm text-gold">
          일정 변경 요청 · {schedule.pending_reschedule_date}{" "}
          {schedule.pending_reschedule_time?.slice(0, 5)} · 관리자 승인 대기
        </p>
      )}
      {hasRoom && (
        <>
          <ConsultRoomLink
            bookingId={bookingId}
            archived={status === "completed" || timing === "past"}
            label={
              timing === "current"
                ? "상담방 열기"
                : timing === "past"
                  ? "상담 상태 확인"
                  : timing === "upcoming"
                    ? "입장 시간 확인"
                    : undefined
            }
          />
          <Button size="sm" variant="outline" asChild>
            <Link to="/consultation/$bookingId" params={{ bookingId }}>
              상담 기록
            </Link>
          </Button>
        </>
      )}
      {(roomId || startable) && (
        <CustomerInquiry
          key={actorId + ":" + bookingId}
          actorId={actorId}
          bookingId={bookingId}
          roomId={roomId}
        />
      )}
    </div>
  );
}
