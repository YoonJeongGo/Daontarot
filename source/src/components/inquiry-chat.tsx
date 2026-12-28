import {
  lazy,
  memo,
  Suspense,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { Link } from "@tanstack/react-router";
import { Flag } from "lucide-react";
import { useServerFn } from "@tanstack/react-start";
import { useAuth } from "@/lib/auth";
import { useCommunityLoad } from "@/lib/use-community-load";
import { useSupportMutation } from "@/lib/support-client";
import { useUnsavedChanges } from "@/lib/use-unsaved-changes";
import { inquiryConnectionLabel, inquiryRows, inquiryShouldSend } from "@/lib/inquiry-display";
import { inquiryPurposeLabels, inquiryStarters } from "@/lib/inquiry-purpose";
import { safeActionError } from "@/lib/action-error";
import { useInquiryTimeline } from "@/lib/use-inquiry-chat";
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
import {
  getInquiryRestrictionFn,
  reportInquiryMessageFn,
  restrictInquiryPeerFn,
  sendInquiryMessageFn,
} from "@/lib/inquiry-chat.functions";
import type { InquiryMessage, InquiryRoom } from "@/lib/inquiry-chat";
import { SiteHeader } from "./site-header";
import { SiteFooter } from "./site-footer";
import { Button } from "./ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from "./ui/alert-dialog";
import { CatalogFailure, catalogFieldClass } from "./catalog-ui";
const knownSendErrors = new Set([
  "전송 실패",
  "현재 이용할 수 없는 상담사 또는 문의입니다.",
  "계정이 변경되었습니다.",
  "메시지나 요청이 많습니다. 잠시 후 다시 시도해주세요.",
  "이 문의방의 메시지 전송이 제한되었습니다. 이전 대화와 예약 권리는 유지되며 고객센터를 이용할 수 있습니다.",
  "담당 계정이 변경되어 새 문의 연결을 확인해야 합니다. 고객센터에 문의해주세요.",
  "같은 전송 번호가 다른 내용에 사용되었습니다. 입력을 확인해주세요.",
]);
function sendErrorText(error: string) {
  return knownSendErrors.has(error)
    ? error
    : safeActionError(
        new Error(error),
        "전송을 확인하지 못했어요. 작성한 메시지를 다시 보내주세요.",
      );
}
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
  const send = useServerFn(sendInquiryMessageFn);
  const mutation = useSupportMutation(actorId);
  const [body, setBody] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const restoreInput = useRef(false);
  const [sentSeq, setSentSeq] = useState(0);
  const peerRead = timeline.room?.peerReadSeq ?? 0;
  const rows = useMemo(
    () => inquiryRows(timeline.messages, peerRead, timeline.unreadAfter),
    [timeline.messages, peerRead, timeline.unreadAfter],
  );
  const waitingForSentMessage = sentSeq > (timeline.messages.at(-1)?.seq ?? 0);
  const hasRoom = !!timeline.room;
  useLayoutEffect(() => {
    const field = input.current;
    if (!field) return;
    field.style.height = "auto";
    if (body) field.style.height = field.scrollHeight + 2 + "px";
  }, [body, hasRoom]);
  useEffect(() => {
    if (mutation.pending || !restoreInput.current) return;
    restoreInput.current = false;
    if (document.activeElement === document.body || document.activeElement === input.current)
      input.current?.focus({ preventScroll: true });
  }, [mutation.pending]);
  const openedFromWork =
    openCounselorQuotes && !!timeline.room?.serviceQuotesEnabled && !timeline.room.amCustomer;
  const [optionsOverride, setOptionsOpen] = useState<boolean>();
  const [quotesOverride, setQuotesOpen] = useState<boolean>();
  const optionsOpen = optionsOverride ?? openedFromWork;
  const quotesOpen = quotesOverride ?? openedFromWork;
  const quoteTrigger = useRef<HTMLButtonElement>(null);
  const unsaved = useUnsavedChanges(body);
  const party =
    timeline.room?.amCustomer && timeline.room.counselorId === inboxSearch.counselorId
      ? inboxSearch.chat15Party
      : undefined;
  const starter =
    inquiryStarters[timeline.room?.purpose?.kind ?? "other"][
      timeline.room?.amCustomer ? "customer" : "counselor"
    ];
  const insertExample = (example: string) => {
    if (body || mutation.pending || !timeline.room?.canSend) return;
    setBody(example);
    input.current?.focus({ preventScroll: true });
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!body.trim() || mutation.pending || !timeline.room?.canSend) return;
    restoreInput.current =
      document.activeElement === input.current ||
      document.activeElement?.getAttribute("data-testid") === "inquiry-send";
    void mutation.run(
      `inquiry-message:${roomId}`,
      { body: body.trim() },
      async (requestId) => {
        const result = await send({
          data: { roomId, body: body.trim(), requestId, expectedActorId: actorId },
        });
        if (result.actorId !== actorId) throw new Error("계정이 변경되었습니다.");
        if (!Number.isSafeInteger(result.seq) || result.seq < 1) throw new Error("전송 실패");
        return result;
      },
      (receipt) => {
        setSentSeq(receipt.seq);
        unsaved.clear("");
        setBody("");
        scroll.jumpToLatest();
        timeline.reload();
      },
    );
  };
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
                      disabled={!!body || mutation.pending}
                      onClick={() => insertExample(starter)}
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
          <form onSubmit={submit} className="space-y-1">
            {party && timeline.room.canSend && !timeline.room.peerRestrictedByMe && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!!body || mutation.pending}
                onClick={() => insertExample(`채팅 상담 15분을 ${party}명으로 이용할 수 있을까요?`)}
              >
                채팅 15분 · {party}명 문의 문구 넣기
              </Button>
            )}
            <label htmlFor="inquiry-body" className="sr-only">
              문의 메시지
            </label>
            <div className="flex items-end gap-2">
              <textarea
                ref={input}
                id="inquiry-body"
                data-testid="inquiry-message-input"
                className="max-h-[min(8rem,24dvh)] min-h-11 min-w-0 flex-1 resize-none rounded-2xl border border-border bg-secondary/60 px-3.5 py-2.5 text-base leading-6 focus-visible:outline-gold"
                rows={1}
                aria-describedby="inquiry-hint"
                autoComplete="off"
                placeholder={
                  timeline.room.canSend
                    ? timeline.room.amCustomer
                      ? "문의 내용 입력"
                      : "답장 입력"
                    : "전송 제한 중"
                }
                value={body}
                maxLength={4000}
                disabled={mutation.pending || !timeline.room.canSend}
                onChange={(event) => {
                  setBody(event.target.value);
                  if (mutation.error) mutation.clear();
                }}
                onKeyDown={(event) => {
                  if (
                    !inquiryShouldSend(
                      event.nativeEvent,
                      window.matchMedia?.("(pointer: coarse)").matches ?? false,
                    )
                  )
                    return;
                  event.preventDefault();
                  event.currentTarget.form?.requestSubmit();
                }}
              />
              <Button
                type="submit"
                data-testid="inquiry-send"
                className="max-w-[40%] rounded-2xl px-3"
                variant="gold"
                disabled={mutation.pending || !timeline.room.canSend || !body.trim()}
              >
                {mutation.pending ? "보내는 중" : mutation.error ? "다시 보내기" : "보내기"}
              </Button>
            </div>
            <div
              className={
                body.length >= 3600 ? "text-right text-xs text-muted-foreground" : "sr-only"
              }
            >
              <span>{body.length} / 4,000</span>
            </div>
            <p
              id="inquiry-hint"
              className="hidden text-xs text-muted-foreground sm:pointer-fine:block"
            >
              Enter로 전송 · Shift + Enter로 줄바꿈 · 휴대폰은 보내기 버튼을 눌러주세요.
            </p>
            {mutation.error && <CatalogFailure message={sendErrorText(mutation.error)} />}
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

function PeerRestriction({
  actorId,
  roomId,
  restrictedByMe,
  onChange,
}: {
  actorId: string;
  roomId: string;
  restrictedByMe: boolean;
  onChange: () => void;
}) {
  const get = useServerFn(getInquiryRestrictionFn);
  const restrict = useServerFn(restrictInquiryPeerFn);
  const mutation = useSupportMutation(actorId);
  const [reason, setReason] = useState("");
  const [confirmation, setConfirmation] = useState<{
    restricted: boolean;
    reason: string;
    revision: number;
  } | null>(null);
  const [needsCheck, setNeedsCheck] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const actionRef = useRef<HTMLButtonElement>(null);
  const completedReads = useRef(0);
  const checkAfter = useRef(0);
  const state = useCommunityLoad(
    `inquiry-peer-limit:${actorId}:${roomId}`,
    !mutation.pending,
    async () => {
      const result = await get({ data: { roomId } });
      if (result.actorId !== actorId) throw new Error("계정이 변경되었습니다.");
      if (
        typeof result.restricted !== "boolean" ||
        !Number.isSafeInteger(result.revision) ||
        result.revision < 0
      )
        throw new Error("현재 제한 상태를 확인하지 못했어요.");
      return { ...result, read: ++completedReads.current };
    },
    true,
    false,
    () => "현재 제한 상태를 확인하지 못했어요. 다시 불러와 주세요.",
  );
  const reloadRestriction = state.reload;
  useEffect(() => reloadRestriction(), [restrictedByMe, reloadRestriction]);
  useEffect(() => {
    if (state.data && state.data.read > checkAfter.current) setNeedsCheck(false);
  }, [state.data]);
  const confirmChange = () => {
    if (
      !confirmation ||
      mutation.pending ||
      needsCheck ||
      state.loading ||
      state.error ||
      state.data?.revision !== confirmation.revision
    )
      return;
    const change = confirmation;
    setConfirmation(null);
    setNotice(null);
    void mutation.run(
      `inquiry-restrict:${roomId}`,
      change,
      async () => {
        try {
          const result = await restrict({ data: { roomId, ...change } });
          if (result.actorId !== actorId || result.revision !== change.revision + 1)
            throw new Error("변경 결과를 다시 확인해 주세요.");
          return result;
        } catch (error) {
          checkAfter.current = completedReads.current;
          setNeedsCheck(true);
          throw error;
        }
      },
      () => {
        setReason("");
        setNotice(change.restricted ? "수신을 제한했어요." : "내 수신 제한을 해제했어요.");
        state.reload();
        onChange();
      },
    );
  };
  return (
    <details className="space-y-3 rounded-xl border p-4">
      <summary className="cursor-pointer py-2 text-sm font-medium">메시지 수신 제한</summary>
      <p className="text-xs text-muted-foreground">
        상대방의 이 문의방 발신을 제한하거나 내가 건 제한을 해제합니다. 예약 차단과 별개이며 대화
        열람·예약 취소·고객지원은 유지됩니다. 관리자 제한은 관리자 검토로만 해제됩니다.
      </p>
      {notice && (
        <p role="status" data-testid="inquiry-restriction-notice">
          {notice}
        </p>
      )}
      {mutation.pending && <p role="status">변경 중</p>}
      {needsCheck && <p role="status">현재 제한 상태를 다시 확인해 주세요.</p>}
      {state.error ? (
        <CatalogFailure
          message={notice ? "변경은 저장됐어요. 현재 상태를 다시 불러와 주세요." : state.error}
          retry={state.reload}
        />
      ) : (
        state.data?.actorId === actorId && (
          <>
            <p className="text-sm" data-testid="inquiry-restriction-status">
              내 수신 제한: {state.data.restricted ? "사용 중" : "사용 안 함"}
            </p>
            <label className="block space-y-2 text-sm">
              제한 또는 해제 사유
              <input
                className={catalogFieldClass}
                maxLength={500}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            </label>
            <Button
              ref={actionRef}
              variant="outline"
              disabled={mutation.pending || needsCheck || state.loading || !reason.trim()}
              onClick={() => {
                if (!state.data) return;
                setConfirmation({
                  restricted: !state.data.restricted,
                  reason: reason.trim(),
                  revision: state.data.revision,
                });
              }}
            >
              {state.data.restricted ? "내가 설정한 제한 해제" : "상대 메시지 제한"}
            </Button>
            <Button variant="outline" disabled={mutation.pending} onClick={state.reload}>
              제한 상태 새로고침
            </Button>
          </>
        )
      )}
      {mutation.error && <CatalogFailure message={safeActionError(new Error(mutation.error))} />}
      <AlertDialog
        open={confirmation !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmation(null);
        }}
      >
        <AlertDialogContent
          className="max-h-[85dvh] w-[calc(100%-2rem)] overflow-y-auto"
          onCloseAutoFocus={(event) => {
            const action = actionRef.current;
            if (action?.isConnected && !action.disabled) {
              event.preventDefault();
              action.focus();
            }
          }}
        >
          <AlertDialogTitle>
            {confirmation?.restricted ? "상대 메시지를 제한할까요?" : "내 수신 제한을 해제할까요?"}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {confirmation?.restricted
              ? "이 문의방에서 상대방이 보내는 새 메시지를 제한해요. 이전 대화와 예약은 유지돼요."
              : "내가 설정한 제한을 해제해요. 상대방이나 관리자가 설정한 제한은 따로 적용돼요."}
          </AlertDialogDescription>
          {confirmation && state.data?.revision !== confirmation.revision && (
            <p role="status">상태가 바뀌었어요. 닫고 현재 상태를 확인해 주세요.</p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction
              disabled={
                mutation.pending ||
                needsCheck ||
                state.loading ||
                !!state.error ||
                state.data?.revision !== confirmation?.revision
              }
              onClick={confirmChange}
            >
              {confirmation?.restricted ? "제한하기" : "해제하기"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </details>
  );
}
function ReportInquiry({
  actorId,
  roomId,
  message,
}: {
  actorId: string;
  roomId: string;
  message: InquiryMessage;
}) {
  const [reason, setReason] = useState<"harassment" | "privacy" | "spam" | "other">("harassment");
  const [detail, setDetail] = useState("");
  const [reported, setReported] = useState(false);
  const mutation = useSupportMutation(actorId);
  const report = useServerFn(reportInquiryMessageFn);
  const submit = () =>
    void mutation.run(
      `inquiry-report:${roomId}:${message.seq}`,
      { reason, detail },
      async () => {
        const result = await report({ data: { roomId, messageSeq: message.seq, reason, detail } });
        if (result.actorId !== actorId) throw new Error("계정이 변경되었습니다.");
        return result;
      },
      () => setReported(true),
    );
  return (
    <details className="group max-w-sm space-y-2 text-xs open:my-2 open:rounded-xl open:border open:p-3">
      <summary
        title="메시지 신고"
        className="absolute right-0 top-0 flex size-9 cursor-pointer list-none items-center justify-center rounded-xl text-muted-foreground hover:bg-secondary hover:text-foreground group-open:static group-open:w-fit group-open:gap-2"
      >
        <Flag aria-hidden="true" className="size-3.5" />
        <span className="sr-only group-open:not-sr-only">메시지 신고</span>
      </summary>
      {reported ? (
        <p role="status">신고를 접수했어요. 검토 후 조치하며 예약은 유지돼요.</p>
      ) : (
        <>
          <label className="block">
            신고 이유
            <select
              className={catalogFieldClass}
              value={reason}
              onChange={(e) => setReason(e.target.value as typeof reason)}
            >
              <option value="harassment">괴롭힘</option>
              <option value="privacy">개인정보 노출</option>
              <option value="spam">광고·도배</option>
              <option value="other">기타</option>
            </select>
          </label>
          <label className="block">
            신고 설명 (선택)
            <textarea
              className={catalogFieldClass}
              maxLength={500}
              value={detail}
              onChange={(e) => setDetail(e.target.value)}
            />
          </label>
          <Button size="sm" variant="outline" disabled={mutation.pending} onClick={submit}>
            신고 접수
          </Button>
        </>
      )}
      {mutation.error && <CatalogFailure message={safeActionError(new Error(mutation.error))} />}
    </details>
  );
}
