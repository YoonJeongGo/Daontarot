import { useState, type FormEvent } from "react";
import { useServerFn } from "@tanstack/react-start";
import {
  decideInquiryQuoteFn,
  inquiryQuotesFn,
  offerInquiryQuoteFn,
  requestInquiryQuoteFn,
  type InquiryQuote,
  type QuoteDecision,
} from "@/lib/inquiry-quotes.functions";
import { useCommunityLoad } from "@/lib/use-community-load";
import { useSupportMutation } from "@/lib/support-client";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";
import { CatalogFailure, catalogFieldClass } from "./catalog-ui";

const labels: Record<InquiryQuote["status"], string> = {
  offered: "확인 대기",
  accepted: "수락",
  declined: "거절",
  withdrawn: "철회",
};
const empty = { title: "", scope: "", amount: "", includesRitual: false };
export function InquiryServiceQuotes({
  roomId,
  actorId,
  customer,
  canWrite,
  open,
  close,
  returnFocus,
}: {
  roomId: string;
  actorId: string;
  customer: boolean;
  canWrite: boolean;
  open: boolean;
  close: () => void;
  returnFocus: () => void;
}) {
  const get = useServerFn(inquiryQuotesFn),
    offer = useServerFn(offerInquiryQuoteFn),
    decide = useServerFn(decideInquiryQuoteFn),
    request = useServerFn(requestInquiryQuoteFn);
  const [page, setPage] = useState(1);
  const [draft, setDraft] = useState(empty);
  const [notice, setNotice] = useState("");
  const mutation = useSupportMutation(actorId);
  const list = useCommunityLoad(`quotes:${actorId}:${roomId}:${page}`, open, () =>
    get({ data: { actorId, roomId, page } }),
  );
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!canWrite || customer) return;
    const data = {
      roomId,
      actorId,
      title: draft.title.trim(),
      scope: draft.scope.trim(),
      amount: Number(draft.amount),
      includesRitual: draft.includesRitual,
    };
    setNotice("");
    void mutation.run(
      "quote-offer:" + roomId,
      data,
      (requestId) => offer({ data: { ...data, requestId } }),
      () => {
        setDraft(empty);
        setNotice("견적을 제시했습니다.");
        setPage(1);
        list.reload();
      },
    );
  }
  function respond(quoteId: string, status: QuoteDecision) {
    setNotice("");
    void mutation.run(
      "quote-decision:" + quoteId,
      { status },
      () => decide({ data: { roomId, actorId, quoteId, status } }),
      () => {
        setNotice(`견적을 ${labels[status]}했습니다.`);
        list.reload();
      },
    );
  }
  function recordRequest(quoteId: string) {
    setNotice("");
    void mutation.run(
      "quote-request:" + quoteId,
      { quoteId },
      () => request({ data: { actorId, roomId, quoteId } }),
      () => {
        setNotice("시험 청구 요청을 기록했습니다.");
        list.reload();
      },
    );
  }
  function refresh() {
    mutation.clear();
    setNotice("");
    list.reload();
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <DialogContent
        className="max-h-[90dvh] overflow-y-auto"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          returnFocus();
        }}
      >
        <DialogHeader>
          <DialogTitle>서비스 견적</DialogTitle>
          <DialogDescription>
            이 대화의 시험 견적입니다. 수락해도 결제되지 않습니다.
          </DialogDescription>
        </DialogHeader>
        {!customer && canWrite && (
          <form className="grid min-w-0 gap-3" onSubmit={submit}>
            <label>
              서비스명
              <input
                className={catalogFieldClass}
                required
                maxLength={100}
                value={draft.title}
                disabled={mutation.pending}
                onChange={(event) => setDraft({ ...draft, title: event.target.value })}
              />
            </label>
            <label>
              제공 내용
              <textarea
                className={catalogFieldClass}
                required
                maxLength={1000}
                value={draft.scope}
                disabled={mutation.pending}
                onChange={(event) => setDraft({ ...draft, scope: event.target.value })}
              />
            </label>
            <label>
              견적 금액(원)
              <input
                className={catalogFieldClass}
                type="number"
                min={1}
                max={2147483647}
                step={1}
                required
                value={draft.amount}
                disabled={mutation.pending}
                onChange={(event) => setDraft({ ...draft, amount: event.target.value })}
              />
            </label>
            <label>
              <input
                type="checkbox"
                checked={draft.includesRitual}
                disabled={mutation.pending}
                onChange={(event) => setDraft({ ...draft, includesRitual: event.target.checked })}
              />{" "}
              굿 포함
            </label>
            <Button
              disabled={
                mutation.pending || !draft.title.trim() || !draft.scope.trim() || !draft.amount
              }
            >
              견적 제시
            </Button>
          </form>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3>견적 내역</h3>
          <Button
            size="sm"
            variant="outline"
            onClick={refresh}
            disabled={list.loading || mutation.pending}
          >
            새로고침
          </Button>
        </div>
        {notice && <p role="status">{notice}</p>}
        {mutation.error && <CatalogFailure message={mutation.error} />}
        {list.loading && <p role="status">견적 확인 중</p>}
        {list.error && <CatalogFailure message={list.error} retry={refresh} />}
        {list.data && (
          <div className="grid min-w-0 gap-3">
            {list.data.items.length === 0 && <p>표시할 견적이 없습니다.</p>}
            {list.data.items.map((item) => (
              <article
                key={item.id}
                className="min-w-0 space-y-2 break-words rounded-xl border p-3"
              >
                <h4 className="font-semibold">{item.title}</h4>
                <p className="whitespace-pre-wrap">{item.scope}</p>
                {item.includesRitual && <p>굿 포함</p>}
                <p>
                  {item.amount.toLocaleString("ko-KR")}원 · {labels[item.status]}
                </p>
                {item.requestedAt && <p>시험 청구 요청됨</p>}
                {!customer && canWrite && item.status === "accepted" && !item.requestedAt && (
                  <Button
                    variant="outline"
                    disabled={mutation.pending}
                    onClick={() => recordRequest(item.id)}
                  >
                    시험 청구 요청
                  </Button>
                )}
                {item.status === "offered" && canWrite && (
                  <div className="flex flex-wrap gap-2">
                    {customer ? (
                      <>
                        <Button
                          disabled={mutation.pending}
                          onClick={() => respond(item.id, "accepted")}
                        >
                          견적 수락
                        </Button>
                        <Button
                          variant="outline"
                          disabled={mutation.pending}
                          onClick={() => respond(item.id, "declined")}
                        >
                          거절
                        </Button>
                      </>
                    ) : (
                      <Button
                        variant="outline"
                        disabled={mutation.pending}
                        onClick={() => respond(item.id, "withdrawn")}
                      >
                        견적 철회
                      </Button>
                    )}
                  </div>
                )}
              </article>
            ))}
            {(page > 1 || list.data.total > 10) && (
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="outline" disabled={page === 1} onClick={() => setPage(page - 1)}>
                  이전
                </Button>
                <span>{page}페이지</span>
                <Button
                  variant="outline"
                  disabled={page * 10 >= list.data.total}
                  onClick={() => setPage(page + 1)}
                >
                  다음
                </Button>
              </div>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
