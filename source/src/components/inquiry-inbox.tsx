import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { listInquiryRoomsByStatusFn } from "@/lib/inquiry-chat.functions";
import { inquiryConnectionLabel } from "@/lib/inquiry-display";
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
  const filtered = !!state.query || state.status !== "all";
  const resetFilters = () => {
    setQuery("");
    onStateChange({ ...state, query: "", status: "all", page: 1, position: 0 });
  };
  return (
    <div className="space-y-5">
      {children}
      <form onSubmit={submit} className="flex flex-wrap items-center gap-2">
        <label className="min-w-0 flex-1 basis-40 text-sm">
          <span className="sr-only">대화 상대</span>
          <input
            className={catalogFieldClass}
            value={query}
            maxLength={80}
            type="text"
            placeholder="대화 상대 이름으로 찾기"
            autoComplete="off"
            data-testid="inquiry-inbox-query"
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <Button type="submit" variant="outlineGold">
          검색
        </Button>
        <Button asChild variant="gold">
          <Link to="/counselors">선생님 찾기</Link>
        </Button>
      </form>
      <nav aria-label="문의·예약 상태" className="flex flex-wrap gap-2">
        {inquiryInboxStatuses.map((status) => (
          <Button
            key={status}
            type="button"
            variant={state.status === status ? "gold" : "outline"}
            className="rounded-full px-3 text-xs"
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
      <div className="flex flex-wrap items-center justify-between gap-x-2">
        <p role="status" className="min-w-0 text-xs text-muted-foreground [overflow-wrap:anywhere]">
          {inquiryConnectionLabel(connection)}
          {state.query && ` · ‘${state.query}’ 검색 결과`}
          {result.loading && !data && " · 문의 목록 조회 중"}
          {data && ` · 대화방 ${data.total}개`}
        </p>
        {filtered && (
          <Button type="button" variant="link" size="sm" onClick={resetFilters}>
            검색·필터 초기화
          </Button>
        )}
      </div>
      {result.error && <CatalogFailure message={result.error} retry={result.reload} />}
      {data && (
        <>
          <div className="space-y-3">
            {!data.items.length ? (
              <div className="space-y-2 rounded-xl border p-5">
                <p>조건에 맞는 대화가 없어요.</p>
                <p className="text-sm text-muted-foreground">
                  {filtered
                    ? "검색·필터를 초기화하면 전체 대화를 볼 수 있어요."
                    : state.counselorId
                      ? "위에서 문의 목적을 선택하고 문의하기를 눌러주세요."
                      : "선생님 찾기에서 원하는 선생님을 선택해 첫 문의를 시작해 보세요."}
                </p>
              </div>
            ) : (
              data.items.map((room) => (
                <article
                  key={room.id}
                  data-testid="inquiry-room-card"
                  data-room-id={room.id}
                  className={`space-y-3 rounded-2xl border p-4 hover:border-gold/50 ${room.unreadCount > 0 ? "border-gold/40 bg-gold/5" : "border-border bg-card/60"}`}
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
                      <span className="rounded-lg bg-secondary px-2 py-1 text-xs text-secondary-foreground">
                        {room.amCustomer ? "선생님" : "손님"}
                      </span>
                      <span
                        className="min-w-0 max-w-full font-semibold [overflow-wrap:anywhere]"
                        data-testid="inquiry-peer-label"
                      >
                        {room.peerLabel}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {inquiryInboxLabels[room.inboxStatus]}
                      </span>
                      {room.unreadCount > 0 && (
                        <span className="ml-auto rounded-full bg-gold px-2.5 py-1 text-xs font-semibold text-gold-foreground">
                          미읽음 메시지 {room.unreadCount}개
                        </span>
                      )}
                    </div>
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
                    <p
                      dir="auto"
                      className={`line-clamp-2 whitespace-pre-wrap text-sm [overflow-wrap:anywhere] ${room.unreadCount ? "text-foreground" : "text-muted-foreground"}`}
                    >
                      {room.lastMessagePreview || "아직 메시지 없음"}
                    </p>
                    <p className="text-right text-xs text-muted-foreground">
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
