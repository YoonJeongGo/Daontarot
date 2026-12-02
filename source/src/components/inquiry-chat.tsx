import { lazy, Suspense, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useAuth } from "@/lib/auth";
import { useCommunityLoad } from "@/lib/use-community-load";
import { useSupportMutation } from "@/lib/support-client";
import { useUnsavedChanges } from "@/lib/use-unsaved-changes";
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
import type { InquiryMessage } from "@/lib/inquiry-chat";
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
const when = (value: string) => new Date(value).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" });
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
            예약 시간과 이용 방법을 묻는 공간이에요. 유료 채팅 상담·전화·영상 연결은 제공하지
            않아요.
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
  const openedFromWork =
    openCounselorQuotes && !!timeline.room?.serviceQuotesEnabled && !timeline.room.amCustomer;
  const [optionsOverride, setOptionsOpen] = useState<boolean>();
  const [quotesOverride, setQuotesOpen] = useState<boolean>();
  const optionsOpen = optionsOverride ?? openedFromWork;
  const quotesOpen = quotesOverride ?? openedFromWork;
  const quoteTrigger = useRef<HTMLButtonElement>(null);
  const unsaved = useUnsavedChanges(body);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!body.trim() || !timeline.room?.canSend) return;
    void mutation.run(
      `inquiry-message:${roomId}`,
      { body: body.trim() },
      async (requestId) => {
        const result = await send({ data: { roomId, body: body.trim(), requestId } });
        if (result.actorId !== actorId) throw new Error("계정이 변경되었습니다.");
        return result;
      },
      () => {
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
          <p data-testid="inquiry-connection" className="text-xs text-muted-foreground">
            {timeline.connection === "connected" ? "연결됨" : "연결 확인 중"}
          </p>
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
      {optionsOpen && (
        <section
          id="inquiry-options"
          aria-label="대화 설정"
          className="max-h-[35%] shrink-0 space-y-3 overflow-y-auto border-b p-3"
        >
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
            예약 시간과 이용 방법을 묻는 일반 문의예요. 유료 채팅 상담·전화·영상 연결은 제공하지
            않아요.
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
              {timeline.room.bookingIds.length > 0 && (
                <InquiryLinkedBookings
                  key={`${actorId}:${roomId}:${timeline.room.amCustomer}:${timeline.room.bookingIds.join(",")}`}
                  actorId={actorId}
                  room={timeline.room}
                />
              )}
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
        {timeline.error && <CatalogFailure message={timeline.error} retry={timeline.reload} />}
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
            <ol className="space-y-3" aria-label="문의 메시지" data-testid="inquiry-messages">
              {timeline.messages.map((message) => (
                <li
                  key={message.seq}
                  className={`max-w-full rounded-xl border p-3 ${message.mine ? "ml-5 border-gold/30 bg-gold/5 sm:ml-12" : "mr-5 bg-card/40 sm:mr-12"}`}
                  data-testid="inquiry-message"
                  data-inquiry-seq={message.seq}
                >
                  <p className="break-words text-xs text-muted-foreground">
                    {message.mine ? "나" : timeline.room!.peerLabel} · {when(message.createdAt)}
                    {message.mine &&
                      (message.seq <= timeline.room!.peerReadSeq ? " · 읽음" : " · 미읽음")}
                  </p>
                  <p
                    className="mt-2 whitespace-pre-wrap break-words text-sm [overflow-wrap:anywhere]"
                    data-testid="inquiry-message-body"
                  >
                    {message.body}
                  </p>
                  {!message.mine && (
                    <ReportInquiry actorId={actorId} roomId={roomId} message={message} />
                  )}
                </li>
              ))}
            </ol>
            {!timeline.messages.length && (
              <p className="text-sm">아직 메시지가 없습니다. 문의 내용을 남겨주세요.</p>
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
            <p role="status" className="rounded-xl border border-destructive/40 p-4 text-sm">
              현재 이 문의방의 전송이 제한되었습니다. 이전 대화는 계속 볼 수 있으며, 예약·취소·정산
              관련 도움은 고객센터에 요청할 수 있습니다.
            </p>
          )}
          <form onSubmit={submit} className="space-y-2">
            {inboxSearch.chat15Party &&
              timeline.room.amCustomer &&
              timeline.room.canSend &&
              timeline.room.counselorId === inboxSearch.counselorId && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={!!body || mutation.pending}
                  onClick={() =>
                    setBody(`채팅 상담 15분을 ${inboxSearch.chat15Party}명으로 이용할 수 있을까요?`)
                  }
                >
                  채팅 15분 · {inboxSearch.chat15Party}명 문의 문구 넣기
                </Button>
              )}
            <label htmlFor="inquiry-body" className="sr-only">
              문의 메시지
            </label>
            <div className="flex items-end gap-2">
              <textarea
                id="inquiry-body"
                data-testid="inquiry-message-input"
                className={`${catalogFieldClass} min-h-12 min-w-0 flex-1 resize-none`}
                rows={2}
                placeholder="메시지 입력"
                value={body}
                maxLength={4000}
                disabled={mutation.pending || !timeline.room.canSend}
                onChange={(e) => setBody(e.target.value)}
              />
              <Button
                type="submit"
                data-testid="inquiry-send"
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
            {mutation.error && <CatalogFailure message={mutation.error} />}
          </form>
        </div>
      )}
    </div>
  );
}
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
      {mutation.error && <CatalogFailure message={mutation.error} />}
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
    <details className="mt-3 space-y-2 text-xs">
      <summary className="cursor-pointer">메시지 신고</summary>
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
      {mutation.error && <CatalogFailure message={mutation.error} />}
    </details>
  );
}
