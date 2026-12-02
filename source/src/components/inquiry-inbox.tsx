import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { listInquiryRoomsByStatusFn } from "@/lib/inquiry-chat.functions";
import { inquiryInboxStatuses } from "@/lib/inquiry-chat";
import { inquiryPurposeLabels } from "@/lib/inquiry-purpose";
import {
  inquiryInboxLabels,
  readInquiryInboxSearch,
  type InquiryInboxSearch,
} from "@/lib/inquiry-inbox-state";
import { useCommunityLoad } from "@/lib/use-community-load";
import { useInquiryEvents } from "@/lib/use-inquiry-chat";
import { Button } from "./ui/button";
import { CatalogFailure, catalogFieldClass } from "./catalog-ui";

const when = (value: string) => new Date(value).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" });
export function InquiryInboxList({
  actorId,
  state,
  onStateChange,
  children,
}: {
  actorId: string;
  state: InquiryInboxSearch;
  onStateChange: (state: InquiryInboxSearch, replace?: boolean) => void;
  children?: ReactNode;
}) {
  const [query, setQuery] = useState(state.query);
  const list = useServerFn(listInquiryRoomsByStatusFn);
  const navigate = useNavigate();
  const key = `inquiry-inbox:${actorId}:${state.query}:${state.status}:${state.page}`;
  const restored = useRef<string | null>(null);
  const result = useCommunityLoad(
    key,
    true,
    async () => {
      const response = await list({
        data: { query: state.query, status: state.status, page: state.page },
      });
      if (response.actorId !== actorId) throw new Error("계정이 변경되었습니다.");
      return response;
    },
    false,
    true,
  );
  const connection = useInquiryEvents(actorId, null, result.reload);
  const data = result.data?.actorId === actorId ? result.data : null;
  useEffect(() => setQuery(state.query), [state.query]);
  useEffect(() => {
    if (!data) return;
    if (data.page !== state.page) {
      onStateChange({ ...state, page: data.page, position: 0 }, true);
      return;
    }
    if (restored.current === key) return;
    const frame = requestAnimationFrame(() => {
      // A browser Back to the original URL uses the router's own saved scroll.
      // An explicit conversation-to-list link carries its position in the URL.
      if (state.position > 0)
        window.scrollTo({ top: state.position, left: 0, behavior: "instant" });
      restored.current = key;
    });
    return () => cancelAnimationFrame(frame);
  }, [data, key, state, onStateChange]);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onStateChange({ ...state, query: query.trim(), page: 1, position: 0 });
  };
  return (
    <div className="space-y-5">
      {children}
      <Button asChild variant="outlineGold">
        <Link to="/counselors">선생님 찾기</Link>
      </Button>
      <form onSubmit={submit} className="flex flex-wrap items-end gap-3">
        <label className="min-w-0 flex-1 space-y-2 text-sm">
          대화 상대
          <input
            className={catalogFieldClass}
            value={query}
            maxLength={80}
            data-testid="inquiry-inbox-query"
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <Button type="submit" variant="outlineGold">
          검색
        </Button>
      </form>
      <nav aria-label="문의·예약 상태" className="flex flex-wrap gap-2">
        {inquiryInboxStatuses.map((status) => (
          <Button
            key={status}
            type="button"
            variant={state.status === status ? "gold" : "outline"}
            aria-pressed={state.status === status}
            data-testid={`inquiry-status-${status}`}
            onClick={() => onStateChange({ ...state, status, page: 1, position: 0 })}
          >
            {inquiryInboxLabels[status]}{" "}
            <span data-testid={`inquiry-count-${status}`}>
              {data ? `${data.counts[status]}개` : "—"}
            </span>
            <span className="sr-only"> 대화방</span>
          </Button>
        ))}
      </nav>
      <p role="status" className="text-xs text-muted-foreground">
        {connection === "connected" ? "연결됨" : "연결 확인 중"}
        {result.loading && " · 문의 목록 조회 중"}
      </p>
      {result.error && <CatalogFailure message={result.error} retry={result.reload} />}
      {data && (
        <>
          <div className="space-y-3">
            {!data.items.length ? (
              <p className="rounded-xl border p-5">조건에 맞는 대화가 없어요.</p>
            ) : (
              data.items.map((room) => (
                <article
                  key={room.id}
                  data-testid="inquiry-room-card"
                  data-room-id={room.id}
                  className="space-y-3 rounded-xl border border-gold/20 p-4"
                >
                  <Link
                    to="/messages/$roomId"
                    params={{ roomId: room.id }}
                    search={state}
                    data-testid="inquiry-room-row"
                    className="block space-y-2"
                    onClick={(event) => {
                      if (
                        event.button !== 0 ||
                        event.metaKey ||
                        event.ctrlKey ||
                        event.shiftKey ||
                        event.altKey
                      )
                        return;
                      event.preventDefault();
                      void navigate({
                        to: "/messages/$roomId",
                        params: { roomId: room.id },
                        search: readInquiryInboxSearch({
                          ...state,
                          position: Math.max(0, Math.round(window.scrollY)),
                        }),
                      });
                    }}
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className="min-w-0 max-w-full font-medium [overflow-wrap:anywhere]"
                        data-testid="inquiry-peer-label"
                      >
                        {room.peerLabel}
                      </span>
                      <span className="text-xs">{inquiryInboxLabels[room.inboxStatus]}</span>
                    </div>
                    <p className="text-sm">미읽음 메시지 {room.unreadCount}개</p>
                    {room.peerRestrictedByMe === true && (
                      <p
                        data-testid="inquiry-own-restriction"
                        className="w-fit max-w-full rounded-md border border-gold/40 px-2 py-1 text-xs"
                      >
                        수신 제한 중
                      </p>
                    )}
                    {typeof room.peerRestrictedByMe !== "boolean" && (
                      <p
                        data-testid="inquiry-restriction-unknown"
                        className="text-xs text-muted-foreground"
                      >
                        수신 제한 확인 불가
                      </p>
                    )}
                    {room.purpose && (
                      <p className="text-xs" data-testid="inquiry-room-purpose">
                        {inquiryPurposeLabels[room.purpose.kind]}
                      </p>
                    )}
                    <p className="whitespace-pre-wrap break-words text-sm text-muted-foreground">
                      {room.lastMessagePreview || "아직 메시지 없음"}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {when(room.updatedAt)}
                      {room.canSend === false && " · 전송 제한 중"}
                    </p>
                  </Link>
                  {room.representativeBooking && (
                    <div className="flex flex-wrap items-center gap-3 border-t pt-3 text-sm">
                      <span>
                        {room.representativeBooking.status === "pending_payment"
                          ? inquiryInboxLabels.pending
                          : inquiryInboxLabels[room.representativeBooking.status]}
                      </span>
                      <time dateTime={room.representativeBooking.scheduledAt}>
                        {when(room.representativeBooking.scheduledAt)}
                      </time>
                      <Link
                        to="/booking/$bookingId"
                        params={{ bookingId: room.representativeBooking.id }}
                        data-testid="inquiry-representative-booking"
                        data-booking-id={room.representativeBooking.id}
                        className="underline"
                      >
                        예약 보기
                      </Link>
                    </div>
                  )}
                </article>
              ))
            )}
          </div>
          <nav className="flex flex-wrap items-center gap-3" aria-label="문의방 페이지">
            <Button
              variant="outline"
              data-testid="inquiry-page-prev"
              disabled={data.page <= 1}
              onClick={() => onStateChange({ ...state, page: data.page - 1, position: 0 })}
            >
              이전
            </Button>
            <span data-testid="inquiry-page-position">
              {data.page} / {Math.max(1, Math.ceil(data.total / data.size))}
            </span>
            <Button
              variant="outline"
              data-testid="inquiry-page-next"
              disabled={data.page * data.size >= data.total}
              onClick={() => onStateChange({ ...state, page: data.page + 1, position: 0 })}
            >
              다음
            </Button>
            <Button variant="outline" onClick={result.reload}>
              목록 새로고침
            </Button>
          </nav>
        </>
      )}
    </div>
  );
}
