import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useCommunityLoad, announceCommunityChange } from "@/lib/use-community-load";
import { useCatalogAlive } from "@/lib/use-catalog-alive";
import { catalogExtensionSchema, DISCOVERY_AREAS } from "@/lib/catalog-discovery";
import type { CatalogExtensionManagement } from "@/lib/catalog-discovery";
import {
  catalogManagementNotices,
  classifyCatalogManagementFailure,
  safeCatalogManagementError,
} from "@/lib/catalog-management-feedback";
import {
  getCatalogExtensionManagementFn,
  getCatalogExtensionsFn,
  publishCatalogFaqsFn,
  saveCatalogExtensionsFn,
} from "@/lib/catalog-discovery.functions";
import { Button } from "./ui/button";
import { CatalogFailure, catalogFieldClass } from "./catalog-ui";

export type CounselorExtensionEditorState = { dirty: boolean; pending: boolean };
type ExtensionProtection = {
  onEditorStateChange?: (state: CounselorExtensionEditorState) => void;
  onAccessDenied?: () => void;
  suspended?: boolean;
  peerPending?: boolean;
};
type ExtensionAttempt = {
  action: "save" | "publish" | "unpublish";
  revision: number;
  publicationRevision: number;
  area: string;
  faqs: { question: string; answer: string }[];
};
const sameExtensionValues = (
  left: Pick<CatalogExtensionManagement, "area" | "faqs">,
  right: Pick<CatalogExtensionManagement, "area" | "faqs">,
) =>
  left.area === right.area &&
  left.faqs.length === right.faqs.length &&
  left.faqs.every(
    (item, index) =>
      item.question.trim() === right.faqs[index].question.trim() &&
      item.answer.trim() === right.faqs[index].answer.trim(),
  );

export function CounselorPublicExtensions({ counselorId }: { counselorId: string }) {
  const get = useServerFn(getCatalogExtensionsFn);
  const result = useCommunityLoad(`catalog-extensions-public:${counselorId}`, true, () =>
    get({ data: { counselorId } }),
  );
  return (
    <section aria-label="상담사 FAQ와 탐색 정보" className="space-y-4">
      <h2 className="font-display text-xl font-semibold">선생님께 자주 묻는 질문</h2>
      <Link to="/help" search={{ purpose: "booking" }} className="inline-block underline">
        예약·결제 자주 묻는 질문
      </Link>
      {result.loading ? (
        <p role="status">질문과 답변을 불러오고 있어요.</p>
      ) : result.error ? (
        <CatalogFailure message={result.error} retry={result.reload} />
      ) : (
        result.data?.counselorId === counselorId && (
          <>
            {!result.data.faqs.length ? (
              <p className="text-sm text-muted-foreground">
                이 선생님이 게시한 FAQ는 아직 없습니다.
              </p>
            ) : (
              result.data.faqs.map((item, index) => (
                <details
                  key={index}
                  className="rounded-xl border p-4"
                  data-testid="counselor-public-faq"
                >
                  <summary className="cursor-pointer break-words font-medium">
                    {item.question}
                  </summary>
                  <p className="mt-3 whitespace-pre-wrap break-words text-sm">{item.answer}</p>
                </details>
              ))
            )}
            <details
              className="space-y-2 rounded-xl border p-4 text-sm"
              data-testid="counselor-discovery-metrics"
            >
              <summary className="cursor-pointer py-2 font-medium">지역·재상담 기준</summary>
              <p>
                거리 탐색용 공개 지역: {result.data.area?.label ?? "미등록"} · 광역 지역의 대표
                위치이며 상담 장소 주소가 아닙니다.
              </p>
              <p>
                {result.data.regularRatio.status === "available"
                  ? `재상담 고객 비율 ${result.data.regularRatio.percentage}%`
                  : "재상담 고객 비율: 공개 집계 기준을 충족하는 데이터가 아직 없습니다."}
              </p>
              <p className="text-xs text-muted-foreground">
                최근 {result.data.regularRatio.days}일 완료 상담 고객 중 같은 상담사를 2회 이상
                이용한 비율입니다. 고객 {result.data.regularRatio.minimumMembers}명 이상일 때
                공개하며 상담사 본인과 TEST 예약은 제외합니다. 평점·HOT·TOP과 별개입니다.
              </p>
              <p className="text-xs text-muted-foreground">
                지금 상담할 수 있는 선생님은{" "}
                <Link to="/instant" className="text-gold underline underline-offset-4">
                  실시간 상담
                </Link>
                에서 확인해 주세요. 이 선생님과 시간을 미리 정하려면{" "}
                <Link
                  to="/consult"
                  search={{ tarotistId: counselorId }}
                  className="text-gold underline underline-offset-4"
                >
                  예약 시간 확인
                </Link>
                을 눌러주세요.
              </p>
            </details>
          </>
        )
      )}
    </section>
  );
}
export function CounselorExtensionManager({
  counselorId,
  actorId,
  onEditorStateChange,
  onAccessDenied,
  suspended,
  peerPending,
}: {
  counselorId: string;
  actorId: string;
} & ExtensionProtection) {
  const get = useServerFn(getCatalogExtensionManagementFn);
  const result = useCommunityLoad(
    `catalog-extension-management:${actorId}:${counselorId}`,
    true,
    () => get({ data: { counselorId } }),
    false,
    false,
    safeCatalogManagementError,
  );
  useEffect(() => {
    const failure = classifyCatalogManagementFailure(result.error);
    if (failure === "authentication" || failure === "forbidden") onAccessDenied?.();
  }, [result.error, onAccessDenied]);
  if (result.loading) return <p role="status">FAQ 관리 정보를 불러오고 있어요.</p>;
  if (result.error || result.data?.actorId !== actorId || result.data?.counselorId !== counselorId)
    return (
      <CatalogFailure
        message="FAQ 관리 권한이나 최신 정보를 확인하지 못했습니다."
        retry={result.reload}
      />
    );
  return (
    <ExtensionEditor
      key={`${actorId}:${counselorId}`}
      initial={result.data}
      reload={result.reload}
      onEditorStateChange={onEditorStateChange}
      onAccessDenied={onAccessDenied}
      suspended={suspended}
      peerPending={peerPending}
    />
  );
}
export function ExtensionEditor({
  initial,
  reload,
  onEditorStateChange,
  onAccessDenied,
  suspended = false,
  peerPending = false,
}: {
  initial: CatalogExtensionManagement;
  reload: () => void;
} & ExtensionProtection) {
  const [saved, setSaved] = useState(initial);
  // Draft identities stay local. The existing API receives only its ordered question/answer array.
  const nextFaqId = useRef(initial.faqs.length);
  const [faqs, setFaqs] = useState(() =>
    initial.faqs.map((item, draftId) => ({ ...item, draftId })),
  );
  const rows = useRef(new Map<number, HTMLDivElement>());
  const moved = useRef<{ draftId: number; direction: "up" | "down" } | null>(null);
  const [area, setArea] = useState(initial.area);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmReload, setConfirmReload] = useState(false);
  const [uncertain, setUncertain] = useState<ExtensionAttempt | null>(null);
  const [retryReady, setRetryReady] = useState(false);
  const [accessDenied, setAccessDenied] = useState(false);
  const lock = useRef(false);
  const revoked = useRef(false);
  const restoreFocus = useRef<HTMLElement | null>(null);
  const reloadFocus = useRef<HTMLElement | null>(null);
  const latestButton = useRef<HTMLButtonElement>(null);
  const keepInput = useRef<HTMLButtonElement>(null);
  const alive = useCatalogAlive();
  const save = useServerFn(saveCatalogExtensionsFn);
  const publish = useServerFn(publishCatalogFaqsFn);
  const get = useServerFn(getCatalogExtensionManagementFn);
  const faqValues = faqs.map(({ question, answer }) => ({ question, answer }));
  const dirty =
    !accessDenied &&
    (area !== saved.area ||
      faqs.length !== saved.faqs.length ||
      faqs.some(
        (item, index) =>
          item.question !== saved.faqs[index]?.question ||
          item.answer !== saved.faqs[index]?.answer,
      ));
  const current = useRef({ area, faqs: faqValues, dirty, suspended, peerPending });
  current.current = { area, faqs: faqValues, dirty, suspended, peerPending };
  const notify = useRef(onEditorStateChange);
  notify.current = onEditorStateChange;
  useLayoutEffect(() => {
    notify.current?.({ dirty, pending: accessDenied ? false : busy });
  }, [dirty, busy, accessDenied]);
  useLayoutEffect(() => () => notify.current?.({ dirty: false, pending: false }), []);
  useLayoutEffect(() => {
    if (busy || suspended || peerPending) return;
    const element = restoreFocus.current;
    restoreFocus.current = null;
    if (element && document.activeElement === document.body)
      (element.isConnected ? element : latestButton.current)?.focus();
  }, [busy, suspended, peerPending]);
  useEffect(() => {
    if (confirmReload) keepInput.current?.focus();
  }, [confirmReload]);
  const unavailable = () =>
    lock.current || revoked.current || current.current.suspended || current.current.peerPending;
  const begin = () => {
    lock.current = true;
    restoreFocus.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setBusy(true);
    notify.current?.({ dirty: current.current.dirty, pending: true });
  };
  const finish = () => {
    lock.current = false;
    if (alive.current) setBusy(false);
  };
  const revoke = () => {
    revoked.current = true;
    setFaqs([]);
    setArea("");
    setError("");
    setMessage("");
    setUncertain(null);
    setRetryReady(false);
    setConfirmReload(false);
    setAccessDenied(true);
    notify.current?.({ dirty: false, pending: false });
    onAccessDenied?.();
  };
  const rejectAccess = (failure: unknown) => {
    const kind = classifyCatalogManagementFailure(failure);
    if (kind !== "authentication" && kind !== "forbidden") return false;
    revoke();
    return true;
  };
  useEffect(() => {
    const pending = moved.current;
    if (!pending) return;
    moved.current = null;
    const row = rows.current.get(pending.draftId);
    const button = row?.querySelector<HTMLButtonElement>(`[data-move="${pending.direction}"]`);
    if (button && !button.disabled) button.focus();
    else row?.querySelector<HTMLInputElement>("[data-faq-question]")?.focus();
    const index = faqs.findIndex((item) => item.draftId === pending.draftId);
    if (index >= 0) setMessage(`질문을 ${index + 1}번째로 옮겼어요. 저장하면 적용돼요.`);
  }, [faqs]);
  const moveFaq = (draftId: number, direction: "up" | "down") => {
    if (unavailable()) return;
    const index = faqs.findIndex((item) => item.draftId === draftId);
    const offset = direction === "up" ? -1 : 1;
    if (index < 0 || index + offset < 0 || index + offset >= faqs.length) return;
    moved.current = { draftId, direction };
    setFaqs((current) => {
      const from = current.findIndex((item) => item.draftId === draftId);
      const to = from + offset;
      if (from < 0 || to < 0 || to >= current.length) return current;
      const next = [...current];
      [next[from], next[to]] = [next[to], next[from]];
      return next;
    });
  };
  const updateSaved = (value: CatalogExtensionManagement, replaceDraft = true) => {
    if (value.actorId !== initial.actorId || value.counselorId !== initial.counselorId)
      throw new Error(catalogManagementNotices.forbidden);
    setSaved(value);
    if (!replaceDraft) return;
    setArea(value.area);
    setFaqs((current) => {
      const unused = [...current];
      return value.faqs.map((item) => {
        const index = unused.findIndex(
          (old) => old.question.trim() === item.question && old.answer.trim() === item.answer,
        );
        const draftId = index >= 0 ? unused.splice(index, 1)[0].draftId : nextFaqId.current++;
        return { ...item, draftId };
      });
    });
  };
  const readCurrent = async () => {
    const value = await get({ data: { counselorId: initial.counselorId } });
    if (value.actorId !== initial.actorId || value.counselorId !== initial.counselorId)
      throw new Error(catalogManagementNotices.forbidden);
    return value;
  };
  const checkOutcome = async (attempt: ExtensionAttempt) => {
    try {
      const checked = await readCurrent();
      if (!alive.current || revoked.current) return;
      const matches = sameExtensionValues(checked, attempt);
      const verified =
        attempt.action === "save"
          ? checked.revision > attempt.revision && matches
          : checked.revision === attempt.revision &&
            checked.publicationRevision === attempt.publicationRevision + 1 &&
            checked.published === (attempt.action === "publish") &&
            matches;
      if (verified) {
        const unchangedInput = sameExtensionValues(current.current, attempt);
        updateSaved(checked, unchangedInput);
        setUncertain(null);
        setRetryReady(false);
        setError("");
        setMessage(
          unchangedInput
            ? "현재 저장본에서 요청한 내용을 확인했어요."
            : "이전 요청 내용은 저장본에서 확인했어요. 새 입력은 아직 저장되지 않았어요.",
        );
        announceCommunityChange();
      } else {
        const unchangedSaved =
          checked.revision === attempt.revision &&
          checked.publicationRevision === attempt.publicationRevision &&
          sameExtensionValues(checked, saved);
        setRetryReady(unchangedSaved);
        setError(
          checked.revision !== attempt.revision ||
            checked.publicationRevision !== attempt.publicationRevision
            ? "다른 변경이 있어요. 입력은 유지돼요. 최신 내용을 불러와 확인해주세요."
            : unchangedSaved
              ? "저장본은 아직 바뀌지 않았어요. 입력을 유지한 채 다시 시도할 수 있어요."
              : "저장 여부를 확인하지 못했어요. 입력은 유지돼요. 잠시 후 저장 상태를 확인해주세요.",
        );
      }
    } catch (failure) {
      if (!alive.current || revoked.current) return;
      setRetryReady(false);
      if (!rejectAccess(failure))
        setError("저장 여부를 확인하지 못했어요. 입력은 유지돼요. 저장 상태를 다시 확인해주세요.");
    }
  };
  const checkUncertain = async () => {
    if (unavailable() || !uncertain) return;
    begin();
    try {
      await checkOutcome(uncertain);
    } finally {
      finish();
    }
  };
  const refresh = async () => {
    if (unavailable()) return;
    begin();
    setError("");
    setMessage("");
    try {
      const checked = await readCurrent();
      if (!alive.current || revoked.current) return;
      updateSaved(checked);
      setUncertain(null);
      setRetryReady(false);
      if (confirmReload) restoreFocus.current = reloadFocus.current;
      setConfirmReload(false);
      setMessage("최신 내용을 불러왔어요.");
    } catch (failure) {
      if (alive.current && !revoked.current && !rejectAccess(failure))
        setError("최신 내용을 불러오지 못했어요. 입력은 유지돼요.");
    } finally {
      finish();
    }
  };
  const mutate = async (action: "save" | "publish" | "unpublish", explicitRetry = false) => {
    if (
      unavailable() ||
      (uncertain && !(explicitRetry && retryReady && uncertain.action === action))
    )
      return;
    setError("");
    setMessage("");
    const input = catalogExtensionSchema.safeParse({
      counselorId: initial.counselorId,
      revision: saved.revision,
      area,
      faqs: faqValues,
    });
    if (action === "save" && !input.success) {
      setError(
        "지역과 FAQ를 확인해주세요. 질문·답변을 모두 입력하고 FAQ는 10개 이하로 저장해주세요.",
      );
      return;
    }
    if (action !== "save" && dirty) {
      setError("입력한 내용을 먼저 저장하거나 다시 불러온 뒤 게시 상태를 변경해주세요.");
      return;
    }
    const attempt: ExtensionAttempt = {
      action,
      revision: saved.revision,
      publicationRevision: saved.publicationRevision,
      area: action === "save" ? input.data!.area : saved.area,
      faqs: action === "save" ? input.data!.faqs : saved.faqs,
    };
    setUncertain(null);
    setRetryReady(false);
    begin();
    try {
      const result =
        action === "save"
          ? await save({ data: input.data! })
          : await publish({
              data: {
                counselorId: saved.counselorId,
                revision: saved.revision,
                publicationRevision: saved.publicationRevision,
                publish: action === "publish",
              },
            });
      if (!alive.current || revoked.current) return;
      updateSaved(result);
      announceCommunityChange();
      try {
        const checked = await readCurrent();
        if (!alive.current || revoked.current) return;
        updateSaved(checked);
        setMessage(
          action === "save"
            ? "저장했어요. FAQ를 공개하려면 게시를 눌러주세요."
            : action === "publish"
              ? "저장된 FAQ를 게시했습니다."
              : "FAQ를 미게시 상태로 바꿨습니다.",
        );
      } catch (failure) {
        if (alive.current && !revoked.current && !rejectAccess(failure))
          setMessage(
            "변경 응답을 받았지만 재조회에 실패했습니다. 다시 불러와 상태를 확인해주세요.",
          );
      }
    } catch (failure) {
      if (!alive.current || revoked.current || rejectAccess(failure)) return;
      if (classifyCatalogManagementFailure(failure) === "unknown") {
        setUncertain(attempt);
        setError("처리 결과를 확인하고 있어요. 입력은 유지돼요.");
        await checkOutcome(attempt);
      } else setError(safeCatalogManagementError(failure));
    } finally {
      finish();
    }
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void mutate("save");
  };
  if (accessDenied)
    return <CatalogFailure message="FAQ 관리 권한을 확인해주세요." retry={reload} />;
  return (
    <form
      onSubmit={submit}
      aria-label="상담사 FAQ 관리"
      className="space-y-5 rounded-2xl border border-gold/20 p-5"
      hidden={suspended}
      inert={suspended || undefined}
      aria-busy={busy}
    >
      <h2 className="font-display text-xl font-semibold">지역·FAQ</h2>
      <p className="text-sm text-muted-foreground">
        지역은 소개에 저장됩니다. 공개 중인 소개에만 고객이 접근할 수 있어요. FAQ는 초안 저장 후
        게시합니다. 개인 연락처·주소·고객 정보는 넣지 마세요.
      </p>
      <fieldset disabled={busy || suspended || peerPending} className="space-y-4">
        <label className="block space-y-2 text-sm">
          공개 광역 지역
          <select
            className={catalogFieldClass}
            data-testid="counselor-public-area"
            value={area}
            onChange={(e) => setArea(e.target.value)}
          >
            <option value="">미등록</option>
            {DISCOVERY_AREAS.map(([code, label]) => (
              <option key={code} value={code}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {faqs.map((item, index) => (
          <div
            key={item.draftId}
            ref={(element) => {
              if (element) rows.current.set(item.draftId, element);
              else rows.current.delete(item.draftId);
            }}
            className="space-y-3 rounded-xl border p-4"
            data-testid="counselor-faq-row"
          >
            <label className="block space-y-2 text-sm">
              FAQ {index + 1} 질문
              <input
                data-testid={`counselor-faq-question-${index}`}
                data-faq-question
                className={catalogFieldClass}
                maxLength={160}
                value={item.question}
                onChange={(e) =>
                  setFaqs((old) =>
                    old.map((v, i) => (i === index ? { ...v, question: e.target.value } : v)),
                  )
                }
              />
            </label>
            <label className="block space-y-2 text-sm">
              FAQ {index + 1} 답변
              <textarea
                data-testid={`counselor-faq-answer-${index}`}
                className={`${catalogFieldClass} min-h-24`}
                maxLength={3000}
                value={item.answer}
                onChange={(e) =>
                  setFaqs((old) =>
                    old.map((v, i) => (i === index ? { ...v, answer: e.target.value } : v)),
                  )
                }
              />
            </label>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="min-h-11"
                aria-label={`질문 ${index + 1} 위로`}
                data-move="up"
                disabled={busy || index === 0}
                onClick={() => moveFaq(item.draftId, "up")}
              >
                위로
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="min-h-11"
                aria-label={`질문 ${index + 1} 아래로`}
                data-move="down"
                disabled={busy || index === faqs.length - 1}
                onClick={() => moveFaq(item.draftId, "down")}
              >
                아래로
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="min-h-11"
                onClick={() =>
                  setFaqs((old) => old.filter((itemToKeep) => itemToKeep.draftId !== item.draftId))
                }
              >
                FAQ {index + 1} 삭제
              </Button>
            </div>
          </div>
        ))}
        <Button
          type="button"
          variant="outlineGold"
          disabled={faqs.length >= 10}
          onClick={() => {
            const draftId = nextFaqId.current++;
            setFaqs((old) => [...old, { question: "", answer: "", draftId }]);
          }}
        >
          FAQ 추가
        </Button>
      </fieldset>
      <p className="text-sm" data-testid="counselor-faq-publication">
        {saved.published ? "저장된 게시본 공개 중" : "미게시"}
        {dirty ? " · 저장하지 않은 변경 있음" : ""}
      </p>
      {error && <CatalogFailure message={error} />}
      {message && (
        <p role="status" className="text-sm">
          {message}
        </p>
      )}
      <div className="flex flex-wrap gap-3">
        <Button
          type="submit"
          variant="gold"
          data-testid="counselor-faq-save"
          disabled={busy || suspended || peerPending || !!uncertain}
        >
          저장
        </Button>
        <Button
          type="button"
          variant="outlineGold"
          data-testid="counselor-faq-publish"
          disabled={
            busy || suspended || peerPending || !!uncertain || dirty || saved.revision === 0
          }
          onClick={() => void mutate("publish")}
        >
          게시
        </Button>
        <Button
          type="button"
          variant="outline"
          data-testid="counselor-faq-unpublish"
          disabled={busy || suspended || peerPending || !!uncertain || dirty || !saved.published}
          onClick={() => void mutate("unpublish")}
        >
          게시 중단
        </Button>
        <Button
          ref={latestButton}
          type="button"
          variant="outline"
          disabled={busy || suspended || peerPending}
          onClick={(event) => {
            if (unavailable()) return;
            reloadFocus.current = event.currentTarget;
            if (dirty || uncertain) setConfirmReload(true);
            else void refresh();
          }}
        >
          최신 내용 불러오기
        </Button>
        {uncertain && (
          <Button
            type="button"
            variant="outline"
            disabled={busy || suspended || peerPending}
            onClick={() => void checkUncertain()}
          >
            저장 상태 확인
          </Button>
        )}
        {uncertain && retryReady && (
          <Button
            type="button"
            variant="outline"
            disabled={busy || suspended || peerPending}
            onClick={() => void mutate(uncertain.action, true)}
          >
            다시 시도
          </Button>
        )}
      </div>
      {confirmReload && (
        <div
          role="alertdialog"
          aria-label="FAQ 다시 불러오기 확인"
          className="space-y-3 rounded-xl border p-4"
        >
          <p className="text-sm">저장하지 않은 FAQ 입력을 버리고 다시 불러올까요?</p>
          <div className="flex gap-3">
            <Button
              ref={keepInput}
              variant="outline"
              type="button"
              disabled={busy || suspended || peerPending}
              onClick={() => {
                setConfirmReload(false);
                reloadFocus.current?.focus();
              }}
            >
              입력 유지
            </Button>
            <Button
              type="button"
              disabled={busy || suspended || peerPending}
              onClick={() => void refresh()}
            >
              입력 버리고 불러오기
            </Button>
          </div>
        </div>
      )}
    </form>
  );
}
