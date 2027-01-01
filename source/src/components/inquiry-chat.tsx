import { lazy, memo, Suspense, useMemo, useRef, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { useAuth } from "@/lib/auth";
import { inquiryConnectionLabel, inquiryRows, inquiryShouldSend } from "@/lib/inquiry-display";
import { inquiryPurposeLabels, inquiryStarters } from "@/lib/inquiry-purpose";
import { useInquiryTimeline } from "@/lib/use-inquiry-chat";
import { ChatComposerGuide } from "./chat-composer-guide";
import { InquiryInboxList } from "./inquiry-inbox";
import { InquiryLinkedBookings } from "./inquiry-linked-bookings";
import { InquiryPurposeStart, InquiryPurposePanel } from "./inquiry-purpose";
import {
  inquiryInboxHref,
  inquiryConversationHref,
  readInquiryInboxSearch,
  type InquiryInboxSearch,
} from "@/lib/inquiry-inbox-state";
import { useInquiryScroll, useInquiryViewport } from "@/lib/use-inquiry-layout";

import type { InquiryRoom } from "@/lib/inquiry-chat";
import { INQUIRY_BODY_LIMIT, useInquiryComposer } from "@/hooks/use-inquiry-composer";
import { PeerRestriction, ReportInquiry } from "./inquiry-safety-controls";
import { SiteHeader } from "./site-header";
import { SiteFooter } from "./site-footer";
import { Button } from "./ui/button";
import { CatalogFailure } from "./catalog-ui";

const InquiryServiceQuotes = lazy(() =>
  import("./inquiry-service-quotes").then((module) => ({ default: module.InquiryServiceQuotes })),
);
const InquiryPhoneTrial = lazy(() =>
  import("./inquiry-phone-trial").then((module) => ({ default: module.InquiryPhoneTrial })),
);

export function InquiryShell({
  title,
  returnTo,
  children,
}: {
  title: string;
  returnTo: string;
  children: (actorId: string) => ReactNode;
}) {
  const { user, loading, error, retryConnection } = useAuth();
  return (
    <div className="flex min-h-screen flex-col">
      <SiteHeader />
      <main className="container mx-auto max-w-4xl flex-1 space-y-4 px-4 py-6">
        <h1 className="font-display text-3xl font-semibold">{title}</h1>
        <p className="text-sm text-muted-foreground">
          예약이나 이용 방법을 물어보세요. 상담은 예약 상세에서 상담방에 입장해 주세요.
        </p>
        {loading ? (
          <p role="status">계정 확인 중</p>
        ) : error ? (
          <CatalogFailure message={error} retry={retryConnection} />
        ) : !user ? (
          <Button asChild variant="outlineGold">
            <Link to="/login" search={{ redirectTo: returnTo }}>
              로그인
            </Link>
          </Button>
        ) : (
          <div key={user.id}>{children(user.id)}</div>
        )}
        <details className="text-sm text-muted-foreground">
          <summary className="cursor-pointer py-2">문의 이용 안내</summary>
          <p className="py-2">
            예약 시간과 이용 방법을 묻는 공간이에요. 이 문의방에서는 유료 상담이나 전화·영상 연결을
            제공하지 않아요.
          </p>
          <p>
            <Link to="/support" className="underline">
              고객센터
            </Link>{" "}
            · 메시지 전송이 제한되어도 예약·취소·정산 문의는 할 수 있어요.
          </p>
        </details>
      </main>
      <SiteFooter />
    </div>
  );
}
export function InquiryInbox({
  counselorId,
  bookingId,
  state = readInquiryInboxSearch({}),
  onStateChange = () => {},
}: {
  counselorId?: string;
  bookingId?: string;
  state?: InquiryInboxSearch;
  onStateChange?: (state: InquiryInboxSearch, replace?: boolean) => void;
}) {
  const search = readInquiryInboxSearch({ ...state, counselorId, bookingId });
  return (
    <InquiryShell title="상담사 문의" returnTo={inquiryInboxHref(search)}>
      {(actorId) => (
        <InquiryInboxList
          key={actorId}
          actorId={actorId}
          state={search}
          onStateChange={onStateChange}
        >
          {counselorId && (
            <InquiryPurposeStart
              key={`${actorId}:${counselorId}:${bookingId ?? ""}:${search.purpose ?? ""}`}
              actorId={actorId}
              counselorId={counselorId}
              bookingId={bookingId}
              inboxSearch={search}
              onPurposeChange={(purpose) => onStateChange({ ...search, purpose }, true)}
            />
          )}
        </InquiryInboxList>
      )}
    </InquiryShell>
  );
}
export function InquiryConversation({
  roomId,
  inboxSearch = readInquiryInboxSearch({}),
  openCounselorQuotes = false,
}: {
  roomId: string;
  inboxSearch?: InquiryInboxSearch;
  openCounselorQuotes?: boolean;
}) {
  const { user, loading, error, retryConnection } = useAuth();
  const viewport = useInquiryViewport();
  return (
    <div
      className="fixed inset-x-0 z-40 overflow-hidden bg-background"
      style={viewport}
      data-testid="inquiry-viewport"
    >
      <main className="mx-auto h-full min-h-0 max-w-4xl border-x border-gold/10">
        {user && !loading && !error ? (
          <ConversationSession
            key={`${user.id}:${roomId}:${openCounselorQuotes}`}
            actorId={user.id}
            roomId={roomId}
            inboxSearch={inboxSearch}
            openCounselorQuotes={openCounselorQuotes}
          />
        ) : (
          <div className="space-y-4 p-4">
            <Button asChild variant="outline">
              <Link to="/messages" search={inboxSearch}>
                대화 목록
              </Link>
            </Button>
            <h1 className="font-display text-xl font-semibold">문의 채팅</h1>
            {loading ? (
              <p role="status">계정 확인 중</p>
            ) : error ? (
              <CatalogFailure message={error} retry={retryConnection} />
            ) : (
              <Button asChild variant="gold">
                <Link
                  to="/login"
                  search={{
                    redirectTo: inquiryConversationHref(roomId, inboxSearch, openCounselorQuotes),
                  }}
                >
                  로그인
                </Link>
              </Button>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
export function ConversationSession({
  actorId,
  roomId,
  inboxSearch = readInquiryInboxSearch({}),
  openCounselorQuotes = false,
}: {
  actorId: string;
  roomId: string;
  inboxSearch?: InquiryInboxSearch;
  openCounselorQuotes?: boolean;
}) {
  const timeline = useInquiryTimeline(actorId, roomId);
  const scroll = useInquiryScroll(timeline.messages, timeline.markRead);

  const composer = useInquiryComposer(actorId, roomId, timeline.room, () => {
    scroll.jumpToLatest();
    timeline.reload();
  });
  const peerRead = timeline.room?.peerReadSeq ?? 0;
  const rows = useMemo(
    () => inquiryRows(timeline.messages, peerRead, timeline.unreadAfter),
    [timeline.messages, peerRead, timeline.unreadAfter],
  );
  const waitingForSentMessage = composer.sentSeq > (timeline.messages.at(-1)?.seq ?? 0);
  const openedFromWork =
    openCounselorQuotes && !!timeline.room?.serviceQuotesEnabled && !timeline.room.amCustomer;
  const [optionsOverride, setOptionsOpen] = useState<boolean>();
  const [quotesOverride, setQuotesOpen] = useState<boolean>();
  const optionsOpen = optionsOverride ?? openedFromWork;
  const quotesOpen = quotesOverride ?? openedFromWork;
  const quoteTrigger = useRef<HTMLButtonElement>(null);
  const party =
    timeline.room?.amCustomer && timeline.room.counselorId === inboxSearch.counselorId
      ? inboxSearch.chat15Party
      : undefined;
  const starter =
    inquiryStarters[timeline.room?.purpose?.kind ?? "other"][
      timeline.room?.amCustomer ? "customer" : "counselor"
    ];
  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="inquiry-conversation">
      <header
        className="flex shrink-0 items-center gap-2 border-b border-gold/20 bg-card/40 px-3 py-2"
        style={{ paddingTop: "max(0.5rem, env(safe-area-inset-top, 0px))" }}
      >
        <Button asChild variant="ghost" size="sm" className="min-h-[44px] px-2 py-1">
          <Link
            to="/messages"
            search={inboxSearch}
            resetScroll={false}
            aria-label="대화 목록으로 돌아가기"
          >
            ← 목록
          </Link>
        </Button>
        <div className="min-w-0 flex-1">
          <h1
            className="truncate font-display text-lg font-semibold"
            title={timeline.room?.peerLabel}
          >
            {timeline.room?.peerLabel ?? "문의 채팅"}
          </h1>
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <span
              aria-hidden="true"
              className={`size-2 shrink-0 rounded-full ${timeline.connection === "connected" ? "bg-emerald-400" : "bg-gold"}`}
            />
            <span
              role="status"
              data-testid="inquiry-connection"
              title="메시지 연결 상태"
              className="shrink-0"
            >
              {inquiryConnectionLabel(timeline.connection)}
            </span>
            <span className="truncate">
              ·{" "}
              {timeline.room?.purpose
                ? inquiryPurposeLabels[timeline.room.purpose.kind]
                : "일반 문의"}
            </span>
          </div>
        </div>
        <Button
          variant="ghost"
          size="sm"
          className="min-h-[44px] px-2 py-1"
          aria-expanded={optionsOpen}
          aria-controls="inquiry-options"
          onClick={() => setOptionsOpen(!optionsOpen)}
        >
          더보기
        </Button>
      </header>
      {timeline.room && !optionsOpen && (
        <InquiryShortcuts room={timeline.room} showBookings={() => setOptionsOpen(true)} />
      )}
      {optionsOpen && (
        <section
          id="inquiry-options"
          aria-label="대화 설정"
          className="max-h-[35%] shrink-0 space-y-3 overflow-y-auto border-b p-3"
        >
          {timeline.room && (
            <>
              {timeline.room.bookingIds.length > 0 && (
                <InquiryLinkedBookings
                  key={`${actorId}:${roomId}:${timeline.room.amCustomer}:${timeline.room.bookingIds.join(",")}`}
                  actorId={actorId}
                  room={timeline.room}
                />
              )}
              <div className="flex flex-wrap gap-x-4 text-sm text-gold">
                {timeline.room.amCustomer ? (
                  <>
                    <Link
                      className="inline-flex min-h-11 items-center"
                      to="/consult"
                      search={{ tarotistId: timeline.room.counselorId }}
                    >
                      이 선생님 예약하기
                    </Link>
                    <Link
                      className="inline-flex min-h-11 items-center"
                      to="/instant"
                      search={{ counselorId: timeline.room.counselorId }}
                    >
                      실시간 접수 확인
                    </Link>
                  </>
                ) : (
                  <Link
                    className="inline-flex min-h-11 items-center"
                    to="/counselor-dashboard"
                    search={{ profile: timeline.room.counselorId }}
                  >
                    선생님 상담실
                  </Link>
                )}
              </div>
            </>
          )}
          {timeline.room && (
            <InquiryPurposePanel
              actorId={actorId}
              room={timeline.room}
              onChange={timeline.reload}
            />
          )}
          <div className="flex flex-wrap gap-2">
            {timeline.room?.serviceQuotesEnabled && (
              <Button ref={quoteTrigger} variant="outline" onClick={() => setQuotesOpen(true)}>
                서비스 견적
              </Button>
            )}
            <Button variant="outline" onClick={timeline.reload}>
              대화 새로고침
            </Button>
            <Button asChild variant="outline">
              <Link to="/support">고객센터</Link>
            </Button>
            <Button asChild variant="outline">
              <Link to="/">홈</Link>
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            예약 시간과 이용 방법을 묻는 일반 문의방이에요. 유료 상담은 예약에 연결된 상담방에서
            진행해 주세요.
          </p>
          <p className="text-xs text-muted-foreground">비밀번호 등 민감한 정보는 보내지 마세요.</p>
          {timeline.room?.phoneTrialEnabled === true && (
            <Suspense fallback={null}>
              <InquiryPhoneTrial
                key={`${actorId}:${roomId}`}
                roomId={roomId}
                actorId={actorId}
                customer={timeline.room.amCustomer}
                canRequest={timeline.room.canSend && !timeline.room.peerRestrictedByMe}
              />
            </Suspense>
          )}
          {timeline.room && (
            <>
              <PeerRestriction
                key={`${actorId}:${roomId}`}
                actorId={actorId}
                roomId={roomId}
                restrictedByMe={timeline.room.peerRestrictedByMe}
                onChange={timeline.reload}
              />
            </>
          )}
        </section>
      )}
      {timeline.room?.serviceQuotesEnabled && (
        <Suspense fallback={null}>
          <InquiryServiceQuotes
            roomId={roomId}
            actorId={actorId}
            customer={timeline.room.amCustomer}
            canWrite={timeline.room.canSend && !timeline.room.peerRestrictedByMe}
            open={quotesOpen}
            close={() => setQuotesOpen(false)}
            returnFocus={() => quoteTrigger.current?.focus()}
          />
        </Suspense>
      )}
      {timeline.error && (
        <div className="max-h-[25%] shrink-0 overflow-y-auto px-3 py-1">
          <CatalogFailure message={timeline.error} retry={timeline.reload} />
        </div>
      )}
      <div
        ref={scroll.viewportRef}
        onScroll={scroll.onScroll}
        role="region"
        aria-label="대화 내용"
        tabIndex={0}
        data-testid="inquiry-scroll"
        className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-3 py-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-gold/60"
        style={{ overflowAnchor: "none" }}
      >
        {timeline.loading && <p role="status">대화 조회 중</p>}
        {timeline.room && (
          <>
            {timeline.older && (
              <div className="flex justify-center">
                <Button
                  variant="outline"
                  disabled={timeline.loadingEarlier}
                  onClick={() => {
                    scroll.captureAnchor();
                    timeline.loadEarlier();
                  }}
                >
                  {timeline.loadingEarlier ? "이전 메시지 조회 중" : "이전 메시지 더 보기"}
                </Button>
              </div>
            )}
            <InquiryBubbles
              rows={rows}
              peerLabel={timeline.room.peerLabel}
              actorId={actorId}
              roomId={roomId}
              earlierUnread={
                timeline.older &&
                timeline.unreadAfter !== null &&
                (timeline.messages[0]?.seq ?? 0) > timeline.unreadAfter + 1
              }
            />
            {!timeline.messages.length && !waitingForSentMessage && timeline.room.canSend && (
              <div className="mx-auto max-w-xs space-y-2 py-6 text-center">
                <p className="font-semibold">
                  {timeline.room.amCustomer ? "선생님께 문의하기" : "손님에게 안내하기"}
                </p>
                {!party && !timeline.room.peerRestrictedByMe && (
                  <>
                    <p className="text-sm text-muted-foreground">
                      예시 문구를 선택하고 수정한 뒤 보내세요.
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      className="w-full break-keep py-3"
                      data-testid="inquiry-example"
                      disabled={!!composer.body || composer.pending}
                      onClick={() => composer.insertExample(starter)}
                    >
                      {starter}
                    </Button>
                  </>
                )}
              </div>
            )}
          </>
        )}
      </div>
      {!scroll.atLatest && (
        <div className="shrink-0 border-t px-3 py-1 text-center">
          <Button
            variant="outlineGold"
            size="sm"
            className="min-h-[44px] px-3 py-1"
            onClick={scroll.jumpToLatest}
            data-testid="inquiry-jump-latest"
          >
            <span aria-live="polite">
              {scroll.newMessages ? `새 메시지 ${scroll.newMessages}개 ↓` : "최신 대화 ↓"}
            </span>
          </Button>
        </div>
      )}
      {timeline.room && (
        <div
          className="max-h-[60%] shrink-0 overflow-y-auto border-t border-gold/20 bg-background px-3 pt-2"
          style={{ paddingBottom: "max(0.5rem, env(safe-area-inset-bottom, 0px))" }}
          data-testid="inquiry-composer"
        >
          {!timeline.room.canSend && (
            <p role="status" className="rounded-xl border border-destructive/40 px-3 py-2 text-sm">
              현재 이 문의방의 전송이 제한되었습니다. 이전 대화는 계속 볼 수 있으며, 예약·취소·정산
              관련 도움은 고객센터에 요청할 수 있습니다.{" "}
              <Link to="/support" className="inline-flex min-h-11 items-center underline">
                고객센터 열기
              </Link>
            </p>
          )}
          {timeline.room.peerRestrictedByMe && (
            <p role="status" className="pb-1 text-xs text-gold">
              수신 제한 중이라 상대방이 답장할 수 없어요. 더보기에서 메시지 수신 제한을 해제할 수
              있어요.
            </p>
          )}
          {waitingForSentMessage && (
            <p role="status" className="pb-1 text-right text-xs text-muted-foreground">
              전송 완료 · 대화 내용을 불러오고 있어요.
            </p>
          )}
          <form onSubmit={composer.submit} className="space-y-1">
            {party && timeline.room.canSend && !timeline.room.peerRestrictedByMe && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!!composer.body || composer.pending}
                onClick={() =>
                  composer.insertExample(`채팅 상담 15분을 ${party}명으로 이용할 수 있을까요?`)
                }
              >
                채팅 15분 · {party}명 문의 문구 넣기
              </Button>
            )}
            <label htmlFor="inquiry-body" className="sr-only">
              문의 메시지
            </label>
            <div className="flex items-end gap-2">
              <textarea
                ref={composer.input}
                id="inquiry-body"
                data-testid="inquiry-message-input"
                className="max-h-[min(8rem,24dvh)] min-h-11 min-w-0 flex-1 resize-none rounded-2xl border border-border bg-secondary/60 px-3.5 py-2.5 text-base leading-6 focus-visible:outline-gold"
                rows={1}
                aria-describedby={
                  composer.error ? "inquiry-hint inquiry-send-error" : "inquiry-hint"
                }
                aria-invalid={composer.tooLong}
                autoComplete="off"
                placeholder={
                  timeline.room.canSend
                    ? timeline.room.amCustomer
                      ? "문의 내용 입력"
                      : "답장 입력"
                    : "전송 제한 중"
                }
                value={composer.body}
                disabled={composer.pending || !timeline.room.canSend}
                onChange={(event) => composer.edit(event.target.value)}
                onKeyDown={(event) => {
                  if (
                    !inquiryShouldSend(
                      event.nativeEvent,
                      window.matchMedia?.("(pointer: coarse)").matches ?? false,
                    )
                  )
                    return;
                  event.preventDefault();
                  if (composer.canSubmit) event.currentTarget.form?.requestSubmit();
                }}
              />
              <Button
                type="submit"
                data-testid="inquiry-send"
                className="max-w-[40%] rounded-2xl px-3"
                variant="gold"
                disabled={!composer.canSubmit}
              >
                {composer.pending ? "보내는 중" : composer.error ? "다시 보내기" : "보내기"}
              </Button>
            </div>
            <ChatComposerGuide
              id="inquiry-hint"
              length={composer.body.length}
              limit={INQUIRY_BODY_LIMIT}
            />
            {composer.error && (
              <div id="inquiry-send-error">
                <CatalogFailure message={composer.error} />
              </div>
            )}
          </form>
        </div>
      )}
    </div>
  );
}
function InquiryShortcuts({ room, showBookings }: { room: InquiryRoom; showBookings: () => void }) {
  const linked = room.purpose?.bookingId;
  const bookingId =
    linked && room.bookingIds.includes(linked)
      ? linked
      : room.bookingIds.length === 1
        ? room.bookingIds[0]
        : null;
  return (
    <nav
      aria-label="일반 문의 바로가기"
      className="flex shrink-0 items-center gap-2 border-b border-gold/15 bg-secondary/40 px-3 text-sm"
    >
      <span className="min-w-0 truncate font-medium">일반 문의</span>
      <span className="hidden min-w-0 truncate text-xs text-muted-foreground sm:inline">
        상담은 예약한 상담방에서 진행해 주세요.
      </span>
      <div className="ml-auto">
        {!room.amCustomer ? (
          <Button asChild variant="link" size="sm">
            <Link to="/counselor-dashboard" search={{ profile: room.counselorId }}>
              선생님 상담실
            </Link>
          </Button>
        ) : bookingId ? (
          <Button asChild variant="link" size="sm">
            <Link to="/booking/$bookingId" params={{ bookingId }} search={{ inquiryRoom: room.id }}>
              예약 상세
            </Link>
          </Button>
        ) : room.bookingIds.length ? (
          <Button variant="link" size="sm" onClick={showBookings}>
            연결 예약 {room.bookingIds.length}건
          </Button>
        ) : (
          <Button asChild variant="link" size="sm">
            <Link to="/consult" search={{ tarotistId: room.counselorId }}>
              예약하기
            </Link>
          </Button>
        )}
      </div>
    </nav>
  );
}
// Editing the composer should not redraw the entire paginated conversation.
const InquiryBubbles = memo(function InquiryBubbles({
  rows,
  peerLabel,
  actorId,
  roomId,
  earlierUnread,
}: {
  rows: ReturnType<typeof inquiryRows>;
  peerLabel: string;
  actorId: string;
  roomId: string;
  earlierUnread: boolean;
}) {
  return (
    <ol aria-label="문의 메시지" data-testid="inquiry-messages">
      {rows.map(({ message, date, time, first, last, read, unreadBoundary }) => (
        <li
          key={message.seq}
          className={first ? "pt-4 first:pt-0" : "pt-1"}
          data-testid="inquiry-message"
          data-inquiry-seq={message.seq}
          data-inquiry-side={message.mine ? "mine" : "peer"}
        >
          {date && (
            <div className="mb-4 flex items-center gap-3 text-xs text-muted-foreground">
              <span className="h-px flex-1 bg-border" />
              <time dateTime={message.createdAt}>{date}</time>
              <span className="h-px flex-1 bg-border" />
            </div>
          )}
          {unreadBoundary && (
            <p
              className="mb-3 rounded-lg bg-gold/10 py-1 text-center text-xs text-gold"
              data-inquiry-unread
            >
              {earlierUnread
                ? "새 메시지 · 위에서 이전 대화도 확인할 수 있어요"
                : "여기부터 새 메시지"}
            </p>
          )}
          {!message.mine && first && (
            <p
              aria-hidden="true"
              className="mb-1 text-xs font-medium text-muted-foreground [overflow-wrap:anywhere]"
            >
              {peerLabel}
            </p>
          )}
          <div className="relative">
            <div className={`flex items-end gap-1.5 ${message.mine ? "flex-row-reverse" : "pr-9"}`}>
              <div
                className={`min-w-0 max-w-[76%] rounded-2xl px-3.5 py-2.5 text-[0.95rem] leading-relaxed sm:max-w-[65%] ${message.mine ? "rounded-tr-sm bg-gold text-gold-foreground" : "rounded-tl-sm bg-secondary text-secondary-foreground"}`}
              >
                <span className="sr-only">{message.mine ? "나" : peerLabel}</span>
                <p
                  dir="auto"
                  className="whitespace-pre-wrap [overflow-wrap:anywhere]"
                  data-testid="inquiry-message-body"
                >
                  {message.body}
                </p>
              </div>
              <div
                className={`min-w-0 text-xs text-muted-foreground ${message.mine ? "text-right" : ""}`}
              >
                <div className={last ? "" : "sr-only"}>
                  {message.mine && (
                    <span className={read ? "block" : "block text-gold"}>
                      {read ? "읽음" : "미읽음"}
                    </span>
                  )}
                  <time dateTime={message.createdAt}>{time}</time>
                </div>
              </div>
            </div>
            {!message.mine && <ReportInquiry actorId={actorId} roomId={roomId} message={message} />}
          </div>
        </li>
      ))}
    </ol>
  );
});
