import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MutableRefObject,
} from "react";
import { Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useAdminAccess } from "@/hooks/use-admin-access";
import { useCommunityLoad } from "@/lib/use-community-load";
import { useUnsavedChanges } from "@/lib/use-unsaved-changes";
import {
  hiddenLinksFn,
  linkRestoreFn,
  linkModerateFn,
  linkReportGetFn,
  linkReportsFn,
} from "@/lib/link-moderation.functions";
import {
  classifyLinkModerationFailure,
  linkCurrentStatus,
  linkModerationActionLabels,
  linkModerationActions,
  linkReportReasonLabels,
  linkReportStatusLabels,
  linkReportStatuses,
  safeLinkModerationError,
  type HiddenLink,
  type LinkRestoreInput,
  type LinkAdminReport,
  type LinkModerateInput,
  type LinkModerationSearch,
  type LinkReportGetResult,
} from "@/lib/link-moderation";
import { SiteHeader } from "./site-header";
import { SiteFooter } from "./site-footer";
import { Button } from "./ui/button";
import { SupportLoadState, SupportPager, supportInput, supportPanel } from "./support-ui";

const readError = "신고 내용을 불러오지 못했어요. 다시 시도해 주세요.";
const time = (value: string) => new Date(value).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" });
function denied(error: unknown) {
  return ["authentication", "forbidden"].includes(classifyLinkModerationFailure(error));
}
function LinkSnapshot({ label, url }: { label: string; url: string }) {
  return (
    <div className="min-w-0 space-y-1">
      <p className="break-words font-medium">{label}</p>
      <p className="max-w-full break-all text-sm text-muted-foreground">{url}</p>
    </div>
  );
}
export function LinkModerationPage({
  search,
  onSearch,
}: {
  search: LinkModerationSearch;
  onSearch: (value: LinkModerationSearch) => void;
}) {
  const access = useAdminAccess();
  const editor = useRef<HTMLDivElement>(null);
  const focus = useRef<HTMLElement | null>(null);
  const verifiedOwner = useRef<string | null>(null);
  const [blockedOwner, setBlockedOwner] = useState<string | null>(null);
  const allowed = access.sessionVerified && (access.isAdmin || access.can("ops.view"));
  if (!access.userId || verifiedOwner.current !== access.userId || (!access.loading && !allowed))
    verifiedOwner.current = null;
  if (!access.loading && allowed && access.userId) verifiedOwner.current = access.userId;
  const retain =
    !!access.userId && verifiedOwner.current === access.userId && blockedOwner !== access.userId;
  useLayoutEffect(() => {
    if (
      !access.loading &&
      retain &&
      document.activeElement === document.body &&
      focus.current?.isConnected &&
      editor.current?.contains(focus.current)
    )
      focus.current.focus();
  }, [access.loading, retain]);
  return (
    <>
      <SiteHeader />
      <main className="container mx-auto min-w-0 max-w-5xl space-y-6 px-4 py-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-2xl font-bold">링크 신고 관리</h1>
          <Link to="/admin" className="underline">
            관리자
          </Link>
        </div>
        {access.loading && <p role="status">권한을 확인하고 있어요.</p>}
        {retain && access.userId ? (
          <div
            ref={editor}
            hidden={access.loading}
            inert={access.loading}
            onFocusCapture={(event) => {
              if (event.target instanceof HTMLElement) focus.current = event.target;
            }}
          >
            <fieldset disabled={access.loading} className="min-w-0">
              <ModerationSession
                key={access.userId}
                actorId={access.userId}
                suspended={access.loading}
                search={search}
                onSearch={onSearch}
                onDenied={() => setBlockedOwner(access.userId)}
              />
            </fieldset>
          </div>
        ) : (
          !access.loading && <p role="alert">신고를 열람할 권한이 없습니다.</p>
        )}
      </main>
      <SiteFooter />
    </>
  );
}
function ModerationSession({
  actorId,
  suspended,
  search,
  onSearch,
  onDenied,
}: {
  actorId: string;
  suspended: boolean;
  search: LinkModerationSearch;
  onSearch: (value: LinkModerationSearch) => void;
  onDenied: () => void;
}) {
  return (
    <>
      <nav aria-label="링크 관리 범위" className="flex flex-wrap gap-2">
        {(
          [
            ["reports", "접수된 신고"],
            ["hidden", "숨긴 링크"],
          ] as const
        ).map(([view, label]) => (
          <Button
            key={view}
            variant={search.view === view ? "default" : "outline"}
            aria-pressed={search.view === view}
            onClick={() => {
              if (!suspended && search.view !== view)
                onSearch({ ...search, view, reportId: null, linkId: null, page: 1 });
            }}
          >
            {label}
          </Button>
        ))}
      </nav>
      {search.view === "hidden" ? (
        <HiddenSession
          actorId={actorId}
          suspended={suspended}
          search={search}
          onSearch={onSearch}
          onDenied={onDenied}
        />
      ) : (
        <ReportSession
          actorId={actorId}
          suspended={suspended}
          search={search}
          onSearch={onSearch}
          onDenied={onDenied}
        />
      )}
    </>
  );
}
function ReportSession({
  actorId,
  suspended,
  search,
  onSearch,
  onDenied,
}: {
  actorId: string;
  suspended: boolean;
  search: LinkModerationSearch;
  onSearch: (value: LinkModerationSearch) => void;
  onDenied: () => void;
}) {
  const list = useServerFn(linkReportsFn);
  const filters = {
    status: search.status,
    counselorId: search.counselorId,
    query: search.query,
    page: search.page,
  };
  const filterKey = JSON.stringify(filters);
  const loaded = useCommunityLoad(
    `link-reports:${actorId}:${filterKey}`,
    true,
    async () => {
      try {
        const result = await list({ data: filters });
        if (result.actorId !== actorId) throw Error();
        return result;
      } catch (error) {
        if (denied(error)) onDenied();
        throw error;
      }
    },
    false,
    false,
    () => readError,
  );
  // URL navigation is guarded once by the selected editor's router blocker.
  const change = (value: LinkModerationSearch) => {
    if (!suspended) onSearch(value);
  };
  return (
    <div className="space-y-6">
      <ReportFilters
        key={filterKey}
        search={search}
        counselors={loaded.data?.counselors ?? []}
        onChange={change}
      />
      <SupportLoadState loading={loaded.loading} error={loaded.error} reload={loaded.reload} />
      {loaded.data && (
        <section aria-label="링크 신고 목록" className="space-y-4">
          {!loaded.data.canModerate && <p className="text-sm">열람만 할 수 있어요.</p>}
          <h2 className="text-lg font-semibold">신고 {loaded.data.total}개</h2>
          {!loaded.data.items.length && <p>조건에 맞는 신고가 없어요.</p>}
          <ul className="space-y-3">
            {loaded.data.items.map((item) => (
              <li key={item.id} className={supportPanel}>
                <p className="break-words font-semibold">
                  {item.counselorName} · {linkReportStatusLabels[item.status]}
                </p>
                <LinkSnapshot label={item.label} url={item.url} />
                <p className="text-sm">
                  {linkReportReasonLabels[item.reason]} · {time(item.createdAt)}
                </p>
                <p className="text-sm">현재 상태: {linkCurrentStatus(item.current)}</p>
                <Button variant="outline" onClick={() => change({ ...search, reportId: item.id })}>
                  검토
                </Button>
              </li>
            ))}
          </ul>
          <SupportPager
            page={search.page}
            total={loaded.data.total}
            size={10}
            onPage={(page) => change({ ...search, page, reportId: null })}
          />
        </section>
      )}
      {search.reportId && (
        <ReportDetail
          key={`${actorId}:${search.reportId}`}
          actorId={actorId}
          reportId={search.reportId}
          suspended={suspended}
          onDenied={onDenied}
          onChanged={loaded.reload}
        />
      )}
    </div>
  );
}
function ReportFilters({
  search,
  counselors,
  onChange,
}: {
  search: LinkModerationSearch;
  counselors: { id: string; name: string }[];
  onChange: (value: LinkModerationSearch) => void;
}) {
  const [draft, setDraft] = useState(search);
  return (
    <form
      aria-label="신고 검색 조건"
      className={supportPanel}
      onSubmit={(event) => {
        event.preventDefault();
        onChange({ ...draft, query: draft.query.trim(), page: 1, reportId: null });
      }}
    >
      <div className="grid min-w-0 gap-4 sm:grid-cols-3">
        {search.view === "reports" && (
          <label className="min-w-0">
            처리 상태
            <select
              className={supportInput}
              value={draft.status}
              onChange={(event) =>
                setDraft({ ...draft, status: event.target.value as LinkModerationSearch["status"] })
              }
            >
              {linkReportStatuses.map((status) => (
                <option value={status} key={status}>
                  {linkReportStatusLabels[status]}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="min-w-0">
          상담사
          <select
            className={supportInput}
            value={draft.counselorId ?? ""}
            onChange={(event) => setDraft({ ...draft, counselorId: event.target.value || null })}
          >
            <option value="">전체</option>
            {draft.counselorId && !counselors.some((item) => item.id === draft.counselorId) && (
              <option value={draft.counselorId}>선택한 상담사</option>
            )}
            {counselors.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
        <label className="min-w-0">
          검색
          <input
            className={supportInput}
            value={draft.query}
            maxLength={80}
            placeholder="상담사·링크 이름·주소"
            onChange={(event) => setDraft({ ...draft, query: event.target.value })}
          />
        </label>
      </div>
      <Button type="submit">검색</Button>
    </form>
  );
}
function ReportDetail({
  actorId,
  reportId,
  suspended,
  onDenied,
  onChanged,
}: {
  actorId: string;
  reportId: string;
  suspended: boolean;
  onDenied: () => void;
  onChanged: () => void;
}) {
  const get = useServerFn(linkReportGetFn);
  const moderate = useServerFn(linkModerateFn);
  const [data, setData] = useState<LinkReportGetResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [stale, setStale] = useState(false);
  const [readFailure, setReadFailure] = useState<string | null>(null);
  const [action, setAction] = useState<LinkModerateInput["action"]>("keep");
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const [uncertain, setUncertain] = useState<LinkModerateInput | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const active = useRef(true);
  const generation = useRef(0);
  const latestButton = useRef<HTMLButtonElement>(null);
  const savedFocus = useRef<HTMLElement | null>(null);
  const dirty = !!reason.trim() || confirmed || action !== "keep";
  const guard = useUnsavedChanges(JSON.stringify([action, reason, confirmed]), {
    dirty,
    pending: pending || uncertain !== null,
    clearOnDiscard: false,
  });
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const onDeniedRef = useRef(onDenied);
  onDeniedRef.current = onDenied;
  const load = useCallback(
    async (auditPage = 1) => {
      const serial = ++generation.current;
      setLoading(true);
      setStale(true);
      setReadFailure(null);
      savedFocus.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      try {
        const result = await get({ data: { reportId, auditPage } });
        if (!active.current || serial !== generation.current) return;
        if (result.actorId !== actorId || result.item.id !== reportId) throw Error();
        setData(result);
        setStale(false);
        setReason("");
        setConfirmed(false);
        setAction("keep");
      } catch (cause) {
        if (!active.current || serial !== generation.current) return;
        if (denied(cause)) onDeniedRef.current();
        setReadFailure(readError);
      } finally {
        if (active.current && serial === generation.current) setLoading(false);
      }
    },
    [actorId, get, reportId],
  );
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (
      !loading &&
      document.activeElement === document.body &&
      savedFocus.current &&
      !savedFocus.current.isConnected
    )
      latestButton.current?.focus();
  }, [loading]);
  const reload = (auditPage = data?.auditPage ?? 1) => {
    if (!suspended && !pending && !uncertain && guard.confirmDiscard()) void load(auditPage);
  };
  const submit = async (retry?: LinkModerateInput) => {
    if (
      suspended ||
      busy.current ||
      !data ||
      !data.canModerate ||
      (!retry && (loading || stale || !confirmed || reason.trim().length < 5))
    )
      return;
    const input: LinkModerateInput = retry ?? {
      reportId,
      reportRevision: data.item.revision,
      linkRevision: data.item.current.revision,
      moderationRevision: data.item.current.moderationRevision,
      action,
      reason: reason.trim(),
      confirmed: true,
      requestId: crypto.randomUUID(),
    };
    busy.current = true;
    setPending(true);
    setError("");
    setMessage("");
    try {
      const ack = await moderate({ data: input });
      if (!active.current) return;
      if (
        ack.actorId !== actorId ||
        ack.reportId !== reportId ||
        ack.linkId !== data.item.linkId ||
        ack.action !== input.action
      )
        throw Error();
      setUncertain(null);
      setReason("");
      setConfirmed(false);
      setAction("keep");
      setStale(true);
      setMessage("처리 결과를 확인했어요.");
      guard.clear();
      onChanged();
      void load(data.auditPage);
    } catch (cause) {
      if (!active.current) return;
      const kind = classifyLinkModerationFailure(cause);
      setError(safeLinkModerationError(cause));
      if (kind === "unknown") setUncertain(input);
      else {
        setUncertain(null);
        if (kind === "conflict" || kind === "unavailable" || kind === "requestConflict")
          setStale(true);
      }
      if (denied(cause)) onDeniedRef.current();
    } finally {
      busy.current = false;
      if (active.current) setPending(false);
    }
  };
  return (
    <section aria-label="링크 신고 상세" className={supportPanel}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">신고 검토</h2>
        <Button
          ref={latestButton}
          type="button"
          variant="outline"
          aria-disabled={loading || pending || !!uncertain || suspended}
          onClick={() => {
            if (!loading) reload();
          }}
        >
          최신 내용
        </Button>
      </div>
      {loading && <p role="status">신고 내용을 확인하고 있어요.</p>}
      {readFailure && <p role="alert">{readFailure}</p>}
      {data && (
        <>
          <p className="break-words font-semibold">
            {data.item.counselorName} · {linkReportStatusLabels[data.item.status]}
          </p>
          <div className="grid min-w-0 gap-4 md:grid-cols-2">
            <section
              aria-label="신고 당시 링크"
              className="min-w-0 space-y-2 rounded-lg border p-4"
            >
              <h3 className="font-semibold">신고 당시</h3>
              <LinkSnapshot label={data.item.label} url={data.item.url} />
              <p className="text-sm">
                버전 {data.item.linkRevision} · {time(data.item.createdAt)}
              </p>
            </section>
            <section aria-label="현재 링크" className="min-w-0 space-y-2 rounded-lg border p-4">
              <h3 className="font-semibold">현재</h3>
              <LinkSnapshot label={data.item.current.label} url={data.item.current.url} />
              <p className="text-sm">
                버전 {data.item.current.revision} · {linkCurrentStatus(data.item.current)}
              </p>
            </section>
          </div>
          <p className="font-medium">{linkReportReasonLabels[data.item.reason]}</p>
          <p className="whitespace-pre-wrap break-words">{data.item.detail}</p>
          {data.item.url !== data.item.current.url && (
            <p role="status">신고 이후 주소가 바뀌었어요. 현재 주소를 확인해 주세요.</p>
          )}
          {data.canModerate ? (
            <form
              className="space-y-4"
              onSubmit={(event) => {
                event.preventDefault();
                if (!uncertain) void submit();
              }}
            >
              <fieldset
                className="min-w-0 space-y-4"
                disabled={pending || loading || !!uncertain || stale || suspended}
              >
                <label className="block min-w-0">
                  처리
                  <select
                    className={supportInput}
                    value={action}
                    onChange={(event) => {
                      setAction(event.target.value as LinkModerateInput["action"]);
                      setConfirmed(false);
                    }}
                  >
                    {linkModerationActions.map((value) => (
                      <option
                        key={value}
                        value={value}
                        disabled={
                          value !== "keep" &&
                          (data.item.current.deleted || !data.item.current.counselorActive)
                        }
                      >
                        {linkModerationActionLabels[value]}
                      </option>
                    ))}
                  </select>
                </label>
                <p className="text-sm text-muted-foreground">
                  {action === "keep"
                    ? "링크 공개 상태를 바꾸지 않고 검토를 마쳐요."
                    : action === "hide"
                      ? "현재 주소를 고객에게 표시하지 않아요. 같은 상담사의 동일 주소에도 반영돼요."
                      : "현재 주소의 숨김을 해제해요. 같은 상담사의 동일 주소에도 반영돼요."}
                </p>
                <label className="block min-w-0">
                  처리 사유
                  <textarea
                    className={supportInput}
                    maxLength={500}
                    value={reason}
                    onChange={(event) => setReason(event.target.value)}
                  />
                </label>
                <p className="break-all text-sm">처리할 현재 주소: {data.item.current.url}</p>
                <label className="flex items-start gap-2">
                  <input
                    type="checkbox"
                    checked={confirmed}
                    onChange={(event) => setConfirmed(event.target.checked)}
                  />
                  현재 주소와 처리 내용을 확인했어요.
                </label>
                <Button type="submit" disabled={!confirmed || reason.trim().length < 5}>
                  {linkModerationActionLabels[action]}
                </Button>
              </fieldset>
            </form>
          ) : (
            <p className="text-sm">열람만 할 수 있어요.</p>
          )}
          {pending && <p role="status">처리 결과를 확인하고 있어요.</p>}
          {error && <p role="alert">{error}</p>}
          {message && <p role="status">{message}</p>}
          {uncertain && (
            <Button
              type="button"
              aria-disabled={pending || suspended}
              onClick={() => {
                if (!pending) void submit(uncertain);
              }}
            >
              처리 결과 확인
            </Button>
          )}
          <AuditHistory
            item={data.item}
            page={data.auditPage}
            disabled={pending || loading || !!uncertain || suspended}
            onPage={reload}
          />
        </>
      )}
    </section>
  );
}
function AuditHistory({
  item,
  page,
  disabled,
  onPage,
}: {
  item: LinkAdminReport;
  page: number;
  disabled: boolean;
  onPage: (value: number) => void;
}) {
  return (
    <section aria-label="링크 처리 이력" className="space-y-3">
      <h3 className="font-semibold">처리 이력 {item.auditTotal}개</h3>
      {!item.audit.length && <p>아직 처리 이력이 없어요.</p>}
      <ol className="space-y-3">
        {item.audit.map((entry) => (
          <li key={entry.id} className="space-y-1 rounded-lg border p-3">
            <p>
              {linkModerationActionLabels[entry.action]} · {time(entry.createdAt)}
            </p>
            <p className="whitespace-pre-wrap break-words">{entry.reason}</p>
            <LinkSnapshot label={entry.label} url={entry.url} />
            <p className="text-sm text-muted-foreground">링크 버전 {entry.linkRevision}</p>
          </li>
        ))}
      </ol>
      <fieldset disabled={disabled}>
        <SupportPager page={page} total={item.auditTotal} size={20} onPage={onPage} />
      </fieldset>
    </section>
  );
}
function HiddenSession({
  actorId,
  suspended,
  search,
  onSearch,
  onDenied,
}: {
  actorId: string;
  suspended: boolean;
  search: LinkModerationSearch;
  onSearch: (value: LinkModerationSearch) => void;
  onDenied: () => void;
}) {
  const list = useServerFn(hiddenLinksFn);
  const guardRef = useRef<() => boolean>(() => true);
  const [restored, setRestored] = useState(false);
  const resultHeading = useRef<HTMLHeadingElement>(null);
  const focusResult = useRef(false);
  const filters = { counselorId: search.counselorId, query: search.query, page: search.page };
  const key = JSON.stringify(filters);
  const loaded = useCommunityLoad(
    `hidden-links:${actorId}:${key}`,
    true,
    async () => {
      try {
        const result = await list({ data: filters });
        if (result.actorId !== actorId) throw Error();
        return result;
      } catch (cause) {
        if (denied(cause)) onDenied();
        throw cause;
      }
    },
    false,
    false,
    () => readError,
  );
  const selected = loaded.data?.items.find((item) => item.id === search.linkId);
  useEffect(() => {
    if (focusResult.current && !loaded.loading && loaded.data) {
      if (document.activeElement === document.body) resultHeading.current?.focus();
      focusResult.current = false;
    }
  }, [loaded.loading, loaded.data]);
  const change = (value: LinkModerationSearch) => {
    if (!suspended) onSearch(value);
  };
  return (
    <div className="space-y-6">
      {restored && <p role="status">숨김 해제 결과를 확인했어요.</p>}
      <ReportFilters
        key={key}
        search={search}
        counselors={loaded.data?.counselors ?? []}
        onChange={(value) => change({ ...value, linkId: null })}
      />
      <SupportLoadState
        loading={loaded.loading}
        error={loaded.error}
        reload={() => {
          if (!suspended && guardRef.current()) loaded.reload();
        }}
      />
      {loaded.data && (
        <section aria-label="숨긴 링크 목록" className="space-y-4">
          <h2 ref={resultHeading} tabIndex={-1} className="text-lg font-semibold">
            숨긴 링크 {loaded.data.total}개
          </h2>
          {!loaded.data.items.length && <p>조건에 맞는 숨긴 링크가 없어요.</p>}
          <ul className="space-y-3">
            {loaded.data.items.map((item) => (
              <li key={item.id} className={supportPanel}>
                <p className="break-words font-semibold">
                  {item.counselorName} · {linkCurrentStatus(item)}
                </p>
                <LinkSnapshot label={item.label} url={item.url} />
                <Button variant="outline" onClick={() => change({ ...search, linkId: item.id })}>
                  내용 확인
                </Button>
              </li>
            ))}
          </ul>
          <SupportPager
            page={search.page}
            total={loaded.data.total}
            size={10}
            onPage={(page) => change({ ...search, page, linkId: null })}
          />
        </section>
      )}
      {selected && loaded.data && (
        <HiddenDetail
          key={`${selected.id}:${selected.revision}:${selected.moderationRevision}`}
          actorId={actorId}
          item={selected}
          canModerate={loaded.data.canModerate}
          suspended={suspended}
          guardRef={guardRef}
          onDenied={onDenied}
          onChanged={(success) => {
            if (success) {
              setRestored(true);
              focusResult.current = true;
            }
            loaded.reload();
          }}
        />
      )}
    </div>
  );
}
function HiddenDetail({
  actorId,
  item,
  canModerate,
  suspended,
  guardRef,
  onDenied,
  onChanged,
}: {
  actorId: string;
  item: HiddenLink;
  canModerate: boolean;
  suspended: boolean;
  guardRef: MutableRefObject<() => boolean>;
  onDenied: () => void;
  onChanged: (success?: boolean) => void;
}) {
  const restore = useServerFn(linkRestoreFn);
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [pending, setPending] = useState(false);
  const [stale, setStale] = useState(false);
  const [uncertain, setUncertain] = useState<LinkRestoreInput | null>(null);
  const [error, setError] = useState("");
  const busy = useRef(false);
  const active = useRef(true);
  const guard = useUnsavedChanges(JSON.stringify([reason, confirmed]), {
    dirty: !!reason.trim() || confirmed,
    pending: pending || !!uncertain,
    clearOnDiscard: false,
  });
  useEffect(() => {
    guardRef.current = guard.confirmDiscard;
    return () => {
      guardRef.current = () => true;
    };
  }, [guardRef, guard.confirmDiscard]);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const submit = async (retry?: LinkRestoreInput) => {
    if (
      suspended ||
      busy.current ||
      !canModerate ||
      !item.counselorActive ||
      (!retry && (stale || !confirmed || reason.trim().length < 5))
    )
      return;
    const input: LinkRestoreInput = retry ?? {
      linkId: item.id,
      linkRevision: item.revision,
      moderationRevision: item.moderationRevision,
      reason: reason.trim(),
      confirmed: true,
      requestId: crypto.randomUUID(),
    };
    busy.current = true;
    setPending(true);
    setError("");
    try {
      const ack = await restore({ data: input });
      if (!active.current) return;
      if (ack.actorId !== actorId || ack.linkId !== item.id || ack.action !== "restore")
        throw Error();
      setReason("");
      setConfirmed(false);
      setUncertain(null);
      guard.clear();
      onChanged(true);
    } catch (cause) {
      if (!active.current) return;
      const kind = classifyLinkModerationFailure(cause);
      setError(safeLinkModerationError(cause));
      if (kind === "unknown") setUncertain(input);
      else {
        setUncertain(null);
        setStale(true);
      }
      if (denied(cause)) onDenied();
    } finally {
      busy.current = false;
      if (active.current) setPending(false);
    }
  };
  return (
    <section aria-label="숨긴 링크 상세" className={supportPanel}>
      <h2 className="text-lg font-semibold">숨긴 링크 확인</h2>
      <LinkSnapshot label={item.label} url={item.url} />
      <p>
        버전 {item.revision} · {linkCurrentStatus(item)}
      </p>
      {canModerate ? (
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (!uncertain) void submit();
          }}
        >
          <fieldset
            className="min-w-0 space-y-3"
            disabled={pending || !!uncertain || stale || suspended || !item.counselorActive}
          >
            <p className="text-sm">
              현재 주소의 숨김을 해제해요. 같은 상담사의 동일 주소에도 반영돼요. 신고 처리 상태는
              바뀌지 않아요.
            </p>
            <label className="block">
              복구 사유
              <textarea
                className={supportInput}
                maxLength={500}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
              />
            </label>
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                checked={confirmed}
                onChange={(event) => setConfirmed(event.target.checked)}
              />
              현재 주소와 복구 내용을 확인했어요.
            </label>
            <Button disabled={!confirmed || reason.trim().length < 5}>숨김 해제</Button>
          </fieldset>
        </form>
      ) : (
        <p>열람만 할 수 있어요.</p>
      )}
      {pending && <p role="status">처리 결과를 확인하고 있어요.</p>}
      {error && <p role="alert">{error}</p>}
      {uncertain && (
        <Button
          aria-disabled={pending || suspended}
          onClick={() => {
            if (!pending) void submit(uncertain);
          }}
        >
          처리 결과 확인
        </Button>
      )}
      {stale && (
        <Button
          variant="outline"
          onClick={() => {
            if (!suspended && !pending && !uncertain && guard.confirmDiscard()) onChanged();
          }}
        >
          최신 내용
        </Button>
      )}
      <h3 className="font-semibold">처리 이력 {item.auditTotal}개</h3>
      {item.auditTotal > item.audit.length && (
        <p className="text-sm">최근 {item.audit.length}개를 표시해요.</p>
      )}
      <ol className="space-y-3">
        {item.audit.map((entry) => (
          <li key={entry.id} className="space-y-1 rounded-lg border p-3">
            <p>
              {linkModerationActionLabels[entry.action]} · {time(entry.createdAt)}
            </p>
            <p className="whitespace-pre-wrap break-words">{entry.reason}</p>
            <LinkSnapshot label={entry.label} url={entry.url} />
          </li>
        ))}
      </ol>
    </section>
  );
}
