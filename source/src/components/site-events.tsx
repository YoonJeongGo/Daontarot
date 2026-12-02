import { useEffect, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useAuth } from "@/lib/auth";
import { useAdminAccess } from "@/hooks/use-admin-access";
import { SiteHeader } from "./site-header";
import { SiteFooter } from "./site-footer";
import { EventInvitePanel } from "./event-invites";
import { PublicShareControls } from "./public-share-controls";
import { eventShareUrl } from "@/lib/public-share";
import { Button } from "./ui/button";
import {
  SupportFeedback,
  SupportLoadState,
  SupportPager,
  supportInput,
  supportPanel,
} from "./support-ui";
import { useCommunityLoad, announceCommunityChange } from "@/lib/use-community-load";
import { useSupportMutation } from "@/lib/support-client";
import {
  eventDate,
  eventHref,
  eventImages,
  eventLocalInput,
  eventPhases,
  safeEventReadError,
  type EventSearch,
  type SiteEvent,
  type EventDetail,
} from "@/lib/site-events";
import {
  siteEventListFn,
  siteEventGetFn,
  siteEventAdminListFn,
  siteEventAdminGetFn,
  siteEventSaveFn,
  siteEventPublishFn,
} from "@/lib/site-events.functions";

const defaultSearch: EventSearch = { phase: "all", query: "", page: 1 };
function Frame({ title, children }: { title: string; children: ReactNode }) {
  return (
    <>
      <SiteHeader />
      <main className="container mx-auto max-w-4xl space-y-6 px-4 py-8">
        <h1 className="text-2xl font-bold">{title}</h1>
        {children}
      </main>
      <SiteFooter />
    </>
  );
}
function Cover({ event }: { event: SiteEvent }) {
  return (
    <img
      className="aspect-[5/2] w-full rounded-lg object-cover"
      src={`/event-art/${Object.hasOwn(eventImages, event.imageKey) ? event.imageKey : "stars"}.svg`}
      alt=""
    />
  );
}
function Period({ event }: { event: SiteEvent }) {
  return (
    <div className="space-y-1 text-sm">
      <p className="font-semibold">{eventPhases[event.phase]} · 시험 행사</p>
      <p className="text-muted-foreground break-words">
        {eventDate(event.startsAt)} ~ {eventDate(event.endsAt)} (한국 시간)
      </p>
    </div>
  );
}
function Filters({
  search,
  onSearch,
}: {
  search: EventSearch;
  onSearch: (value: EventSearch) => void;
}) {
  const [query, setQuery] = useState(search.query);
  useEffect(() => setQuery(search.query), [search.query]);
  return (
    <form
      className="flex flex-wrap items-end gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        onSearch({ ...search, query: query.trim(), page: 1 });
      }}
    >
      <label className="min-w-0 flex-1">
        이벤트 검색
        <input
          className={supportInput}
          maxLength={80}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </label>
      <label>
        진행 상태
        <select
          className={supportInput}
          value={search.phase}
          onChange={(e) =>
            onSearch({ ...search, phase: e.target.value as EventSearch["phase"], page: 1 })
          }
        >
          {Object.entries(eventPhases).map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <Button type="submit">검색</Button>
    </form>
  );
}
export function SiteEventsPage({
  search,
  onSearch,
}: {
  search: EventSearch;
  onSearch: (value: EventSearch) => void;
}) {
  const list = useServerFn(siteEventListFn);
  const result = useCommunityLoad(
    `site-events:${JSON.stringify(search)}`,
    true,
    () => list({ data: search }),
    true,
    false,
    safeEventReadError,
  );
  useEffect(() => {
    if (result.data && result.data.page !== search.page)
      onSearch({ ...search, page: result.data.page });
  }, [result.data, search, onSearch]);
  return (
    <Frame title="이벤트">
      <Filters search={search} onSearch={onSearch} />
      <SupportLoadState {...result} />
      {result.data && (
        <>
          {result.data.items.length === 0 ? (
            <p className={supportPanel}>
              {search.query ? "검색 결과가 없습니다." : "게시된 이벤트가 없습니다."}
            </p>
          ) : (
            <ul className="grid gap-5 sm:grid-cols-2">
              {result.data.items.map((event) => (
                <li key={event.id} className={supportPanel}>
                  <Link
                    to="/events/$eventId"
                    params={{ eventId: event.id }}
                    search={search}
                    className="block space-y-3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-gold"
                  >
                    <Cover event={event} />
                    <h2 className="text-lg font-semibold break-words">{event.title}</h2>
                    <p className="break-words">{event.summary}</p>
                    <Period event={event} />
                  </Link>
                </li>
              ))}
            </ul>
          )}
          <SupportPager {...result.data} onPage={(page) => onSearch({ ...search, page })} />
        </>
      )}
    </Frame>
  );
}
export function SiteEventDetailPage({
  eventId,
  search,
}: {
  eventId: string;
  search: EventSearch & { invite?: string };
}) {
  const get = useServerFn(siteEventGetFn);
  const { user, loading } = useAuth();
  const result = useCommunityLoad(
    `site-event:${eventId}`,
    true,
    () => get({ data: { id: eventId } }),
    true,
    false,
    safeEventReadError,
  );
  const destination = `/events/${eventId}` + eventHref(search).slice("/events".length);
  return (
    <Frame title="이벤트">
      <Link to="/events" search={search} className="underline">
        이벤트 목록
      </Link>
      <SupportLoadState {...result} />
      {result.data && (
        <article className={supportPanel}>
          <Cover event={result.data.event} />
          <h2 className="text-xl font-bold break-words">{result.data.event.title}</h2>
          <Period event={result.data.event} />
          <p className="whitespace-pre-wrap break-words">{result.data.event.body}</p>
          <section className="space-y-2">
            <h3 className="font-semibold">유의사항</h3>
            <p className="whitespace-pre-wrap break-words">{result.data.event.terms}</p>
          </section>
          <p className="text-sm text-muted-foreground">
            시험 행사입니다. 실제 보상은 지급되지 않습니다.
          </p>
          {loading ? (
            <p role="status">로그인 상태 확인 중입니다.</p>
          ) : user ? (
            <PublicShareControls
              scopeKey={`${eventId}:${user.id}:${result.data.event.publishedAt}`}
              fallbackLabel="공개 이벤트 링크"
              prepare={async () => {
                const fresh = (await get({ data: { id: eventId } })).event;
                if (fresh.id !== eventId || !fresh.published || !fresh.publishedAt)
                  throw new Error("NOT_PUBLIC");
                // Public reads expose the publication timestamp, not admin draft revisions.
                if (fresh.publishedAt !== result.data?.event.publishedAt) {
                  result.reload();
                  throw new Error("SHARE_CHANGED");
                }
                return { url: eventShareUrl(window.location.origin, fresh.id), title: fresh.title };
              }}
            />
          ) : (
            <Button asChild>
              <Link to="/login" search={{ redirectTo: destination }}>
                로그인하고 링크 복사
              </Link>
            </Button>
          )}
          <EventInvitePanel eventId={eventId} search={search} code={search.invite} />
          <Link className="block underline" to="/events" search={search}>
            다른 이벤트 보기
          </Link>
        </article>
      )}
      {!result.loading && !result.data && user && (
        <EventInvitePanel eventId={eventId} search={search} code={search.invite} />
      )}
    </Frame>
  );
}
export function AdminSiteEventsPage() {
  const access = useAdminAccess();
  return (
    <Frame title="이벤트 관리">
      {access.loading ? (
        <p role="status">권한 확인 중입니다.</p>
      ) : !access.isAdmin || !access.userId ? (
        <p role="alert">관리자만 이벤트를 관리할 수 있습니다.</p>
      ) : (
        <AdminEvents key={access.userId} ownerId={access.userId} />
      )}
    </Frame>
  );
}
function AdminEvents({ ownerId }: { ownerId: string }) {
  const [search, setSearch] = useState(defaultSearch),
    [selectedId, setSelectedId] = useState<string | null>(null),
    [editor, setEditor] = useState(0);
  const list = useServerFn(siteEventAdminListFn),
    get = useServerFn(siteEventAdminGetFn);
  const rows = useCommunityLoad(
    `site-events:admin:${ownerId}:${JSON.stringify(search)}`,
    true,
    () => list({ data: search }),
    true,
    false,
    safeEventReadError,
  );
  const detail = useCommunityLoad(
    `site-event:admin:${ownerId}:${selectedId}`,
    !!selectedId,
    () => get({ data: { id: selectedId! } }),
    false,
    true,
    safeEventReadError,
  );
  return (
    <>
      <Link to="/events" search={defaultSearch} className="underline">
        공개 이벤트 보기
      </Link>
      <Filters search={search} onSearch={setSearch} />
      <Button
        variant="outline"
        onClick={() => {
          setSelectedId(null);
          setEditor((x) => x + 1);
        }}
      >
        새 이벤트
      </Button>
      <SupportLoadState {...rows} />
      {rows.data && (
        <>
          <ul className="divide-y">
            {rows.data.items.map((event) => (
              <li key={event.id} className="py-3 space-y-1">
                <button
                  className="font-semibold underline text-left break-words"
                  onClick={() => setSelectedId(event.id)}
                >
                  {event.title}
                </button>
                <p className="text-sm">
                  {event.published ? "게시 중" : "미게시"} · {eventPhases[event.phase]}
                  {event.hasUnpublishedChanges ? " · 저장된 변경 있음" : ""}
                </p>
              </li>
            ))}
          </ul>
          <SupportPager {...rows.data} onPage={(page) => setSearch({ ...search, page })} />
        </>
      )}
      {selectedId && <SupportLoadState {...detail} />}
      {(!selectedId || detail.data) && (
        <EventEditor
          key={
            selectedId
              ? `${selectedId}:${detail.data?.event.revision}:${detail.data?.event.publicationRevision}`
              : `new:${editor}`
          }
          ownerId={ownerId}
          detail={detail.data}
          onReload={detail.reload}
          onSaved={(id) => {
            setSelectedId(id);
            detail.reload();
            rows.reload();
            announceCommunityChange();
          }}
        />
      )}
    </>
  );
}
function EventEditor({
  ownerId,
  detail,
  onReload,
  onSaved,
}: {
  ownerId: string;
  detail: EventDetail | null;
  onReload: () => void;
  onSaved: (id: string) => void;
}) {
  const event = detail?.event;
  const [title, setTitle] = useState(event?.title ?? ""),
    [summary, setSummary] = useState(event?.summary ?? ""),
    [body, setBody] = useState(event?.body ?? ""),
    [terms, setTerms] = useState(event?.terms ?? ""),
    [imageKey, setImageKey] = useState(event?.imageKey ?? "stars");
  const [startsAt, setStartsAt] = useState(eventLocalInput(event?.startsAt ?? "")),
    [endsAt, setEndsAt] = useState(eventLocalInput(event?.endsAt ?? "")),
    [reason, setReason] = useState("");
  const mutation = useSupportMutation(ownerId),
    save = useServerFn(siteEventSaveFn),
    publish = useServerFn(siteEventPublishFn);
  const dirty =
    title !== (event?.title ?? "") ||
    summary !== (event?.summary ?? "") ||
    body !== (event?.body ?? "") ||
    terms !== (event?.terms ?? "") ||
    imageKey !== (event?.imageKey ?? "stars") ||
    startsAt !== eventLocalInput(event?.startsAt ?? "") ||
    endsAt !== eventLocalInput(event?.endsAt ?? "");
  const invalidPeriod =
    !Number.isFinite(Date.parse(startsAt)) ||
    !Number.isFinite(Date.parse(endsAt)) ||
    Date.parse(endsAt) <= Date.parse(startsAt);
  const valid =
    title.trim() &&
    summary.trim() &&
    body.trim() &&
    terms.trim() &&
    reason.trim() &&
    !invalidPeriod;
  const submit = () => {
    if (!valid) return;
    const payload = {
      id: event?.id ?? null,
      title,
      summary,
      body,
      terms,
      imageKey,
      startsAt: new Date(startsAt).toISOString(),
      endsAt: new Date(endsAt).toISOString(),
      revision: event?.revision ?? 0,
      reason,
    };
    void mutation.run(
      "event-save",
      payload,
      (requestId) => save({ data: { ...payload, requestId } }),
      (result) => onSaved(result.id),
    );
  };
  const setPublished = (value: boolean) => {
    if (!event || dirty || !reason.trim()) return;
    const payload = {
      id: event.id,
      publish: value,
      revision: event.revision!,
      publicationRevision: event.publicationRevision!,
      reason,
    };
    void mutation.run(
      "event-publish",
      payload,
      (requestId) => publish({ data: { ...payload, requestId } }),
      (result) => onSaved(result.id),
    );
  };
  return (
    <section className={supportPanel}>
      <h2 className="text-lg font-semibold">{event ? "이벤트 수정" : "새 이벤트"}</h2>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <fieldset disabled={mutation.pending} className="space-y-4">
          <label className="block">
            제목
            <input
              className={supportInput}
              maxLength={120}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              required
            />
          </label>
          <label className="block">
            짧은 소개
            <input
              className={supportInput}
              maxLength={240}
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              required
            />
          </label>
          <label className="block">
            본문
            <textarea
              className={supportInput}
              rows={7}
              maxLength={12000}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              required
            />
          </label>
          <label className="block">
            유의사항
            <textarea
              className={supportInput}
              rows={4}
              maxLength={4000}
              value={terms}
              onChange={(e) => setTerms(e.target.value)}
              required
            />
          </label>
          <label className="block">
            표지
            <select
              className={supportInput}
              value={imageKey}
              onChange={(e) => setImageKey(e.target.value as typeof imageKey)}
            >
              {Object.entries(eventImages).map(([key, value]) => (
                <option key={key} value={key}>
                  {value}
                </option>
              ))}
            </select>
          </label>
          <div className="grid gap-4 sm:grid-cols-2">
            <label>
              시작 시각
              <input
                type="datetime-local"
                className={supportInput}
                value={startsAt}
                onChange={(e) => setStartsAt(e.target.value)}
                required
              />
            </label>
            <label>
              종료 시각
              <input
                type="datetime-local"
                className={supportInput}
                value={endsAt}
                onChange={(e) => setEndsAt(e.target.value)}
                required
              />
            </label>
          </div>
          <p className="text-sm text-muted-foreground">
            입력 시각은 이 기기의 시간대를 따릅니다. 공개 화면에는 한국 시간으로 표시됩니다.
          </p>
          {startsAt && endsAt && invalidPeriod && (
            <p role="alert">종료 시각은 시작 시각 뒤여야 합니다.</p>
          )}
          <label className="block">
            변경 사유
            <input
              className={supportInput}
              value={reason}
              maxLength={240}
              onChange={(e) => setReason(e.target.value)}
              required
            />
          </label>
          <p className="text-sm text-muted-foreground">
            시험 행사로 게시됩니다. 실제 참여 보상이나 외부 발송은 제공하지 않습니다.
          </p>
          <div className="flex flex-wrap gap-3">
            <Button type="submit" disabled={!valid || mutation.pending}>
              저장
            </Button>
            {event && (
              <>
                <Button
                  type="button"
                  disabled={dirty || !reason.trim() || mutation.pending}
                  onClick={() => setPublished(true)}
                >
                  게시
                </Button>
                <Button
                  variant="outline"
                  type="button"
                  disabled={dirty || !event.published || !reason.trim() || mutation.pending}
                  onClick={() => setPublished(false)}
                >
                  게시 중단
                </Button>
              </>
            )}
          </div>
          {event && dirty && (
            <p className="text-sm">
              변경 내용을 먼저 저장해 주세요. 기존 게시 내용은 그대로 유지됩니다.
            </p>
          )}
        </fieldset>
      </form>
      <SupportFeedback {...mutation} />
      {event && mutation.error && (
        <Button type="button" variant="outline" disabled={mutation.pending} onClick={onReload}>
          입력 지우고 불러오기
        </Button>
      )}
      {detail && (
        <details>
          <summary className="cursor-pointer">변경 기록</summary>
          <ol className="space-y-2 py-3">
            {detail.history.map((item, i) => (
              <li key={`${item.createdAt}:${i}`} className="break-words text-sm">
                {{ saved: "저장", published: "게시", unpublished: "게시 중단" }[item.action]} ·{" "}
                {eventDate(item.createdAt)} · {item.reason}
              </li>
            ))}
          </ol>
        </details>
      )}
    </section>
  );
}
