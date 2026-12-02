import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useAuth } from "@/lib/auth";
import type { CatalogBlogLink } from "@/lib/catalog.types";
import { isSafeCatalogUrl } from "@/lib/catalog-input";
import {
  catalogLinkReportReturn,
  type CatalogLinkReportSearch,
} from "@/lib/catalog-link-navigation";
import { getCounselorProfileFn } from "@/lib/catalog.functions";
import { linkMyReportsFn, linkReportFn } from "@/lib/link-moderation.functions";
import {
  classifyLinkModerationFailure,
  linkReportInputSchema,
  linkReportReasonLabels,
  linkReportReasons,
  linkReportStatusLabels,
  safeLinkModerationError,
  type LinkReportAck,
  type LinkReportInput,
} from "@/lib/link-moderation";
import { clearSupportRequest, supportRequestId } from "@/lib/support-client";
import { useCommunityLoad } from "@/lib/use-community-load";
import { useUnsavedChanges } from "@/lib/use-unsaved-changes";
import { Button } from "./ui/button";
import { CatalogFailure, catalogFieldClass } from "./catalog-ui";

type Props = {
  counselorId: string;
  links: CatalogBlogLink[];
  ready?: boolean;
  requested?: CatalogLinkReportSearch;
  reload?: () => void;
};
const safeLinks = (links: CatalogBlogLink[]) =>
  links.filter((link) => link.url && isSafeCatalogUrl(link.url));
function ExternalAnchor({ link }: { link: CatalogBlogLink }) {
  return (
    <a
      href={link.url}
      target="_blank"
      rel="noopener noreferrer"
      className="min-w-0 break-words text-sm text-gold underline underline-offset-4 [overflow-wrap:anywhere]"
    >
      {link.label} (새 창)
    </a>
  );
}

export function CounselorExternalLinks({
  counselorId,
  links,
  ready = true,
  requested = {},
  reload,
}: Props) {
  const { user, loading, error } = useAuth();
  return (
    <section className="min-w-0 space-y-3" aria-label="외부 소개 링크">
      <h2 className="font-display text-xl font-semibold">외부 소개·블로그</h2>
      {user ? (
        <ReportSession
          key={`${user.id}:${counselorId}`}
          actorId={user.id}
          counselorId={counselorId}
          links={links}
          ready={ready}
          requested={requested}
          reload={reload}
          suspended={loading || !!error}
        />
      ) : (
        <>
          {!ready ? (
            <p role="status" className="text-sm">
              링크를 확인하고 있어요.
            </p>
          ) : safeLinks(links).length ? (
            <ul className="space-y-3">
              {safeLinks(links).map((link) => (
                <li
                  key={link.id}
                  className="flex min-w-0 flex-wrap items-start gap-3 rounded-xl border p-3"
                >
                  <div className="min-w-0 flex-1 basis-[12rem]">
                    <ExternalAnchor link={link} />
                  </div>
                  {!loading && !error && (
                    <Button size="sm" variant="outline" asChild>
                      <Link
                        to="/login"
                        search={{
                          redirectTo: catalogLinkReportReturn(counselorId, link.id, link.revision),
                        }}
                      >
                        링크 신고
                      </Link>
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">등록된 외부 소개 링크가 없습니다.</p>
          )}
          {loading && <p role="status">계정을 확인하고 있어요.</p>}
        </>
      )}
      {error && <CatalogFailure message="계정을 확인하지 못했습니다. 다시 로그인해 주세요." />}
    </section>
  );
}

function ReportSession({
  actorId,
  counselorId,
  links,
  ready = true,
  requested = {},
  reload,
  suspended,
}: Props & { actorId: string; suspended: boolean }) {
  const report = useServerFn(linkReportFn),
    getMine = useServerFn(linkMyReportsFn),
    getProfile = useServerFn(getCounselorProfileFn);
  const [target, setTarget] = useState<{ id: string; revision: number } | null>(() =>
    requested.reportLink
      ? {
          id: requested.reportLink,
          revision:
            requested.reportRevision ??
            links.find((link) => link.id === requested.reportLink)?.revision ??
            0,
        }
      : null,
  );
  const [reason, setReason] = useState<LinkReportInput["reason"]>("other"),
    [detail, setDetail] = useState("");
  const [busy, setBusy] = useState(false),
    [checking, setChecking] = useState(false),
    [page, setPage] = useState(1);
  const [frozen, setFrozen] = useState<LinkReportInput | null>(null),
    [ack, setAck] = useState<LinkReportAck | null>(null);
  const [error, setError] = useState(""),
    [revoked, setRevoked] = useState(false),
    [changed, setChanged] = useState(false);
  const active = useRef(true),
    lock = useRef(false),
    input = useRef<HTMLTextAreaElement>(null),
    retry = useRef<HTMLButtonElement>(null),
    refresh = useRef<HTMLButtonElement>(null);
  const selection = useRef<{ start: number; end: number } | null>(null),
    restore = useRef(false);
  const latest = useRef({ suspended, busy, frozen });
  latest.current = { suspended, busy, frozen };
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const focus = useCallback(() => {
    if (latest.current.suspended) return;
    if (latest.current.frozen) {
      retry.current?.focus();
      return;
    }
    input.current?.focus();
    if (selection.current && input.current)
      input.current.setSelectionRange(selection.current.start, selection.current.end);
  }, []);
  const dirty = detail.length > 0 || reason !== "other";
  const guard = useUnsavedChanges(`${actorId}:${counselorId}:${target?.id ?? ""}`, {
    dirty: !!target && dirty && !ack,
    pending: busy || !!frozen,
    enabled: !revoked,
    clearOnDiscard: false,
    onBlocked: focus,
  });
  const mine = useCommunityLoad(
    `link-own:${actorId}:${counselorId}:${target?.id ?? ""}:${page}`,
    !!target && !suspended && !revoked,
    () => getMine({ data: { counselorId, linkId: target!.id, page } }),
    true,
    false,
    safeLinkModerationError,
  );
  const verifiedMine = mine.data?.actorId === actorId ? mine.data : null;
  const current = target ? links.find((link) => link.id === target.id) : undefined;
  const unavailable = !ready || !current,
    stale = changed || (!!current && current.revision !== target?.revision);
  const blocked = busy || checking || suspended || revoked;
  useLayoutEffect(() => {
    if (blocked || !restore.current) return;
    restore.current = false;
    if (document.activeElement === document.body || document.activeElement === input.current)
      focus();
  }, [blocked, frozen, focus]);
  useEffect(() => {
    if (!mine.error) return;
    const kind = classifyLinkModerationFailure(mine.error);
    if (kind === "authentication" || kind === "forbidden") {
      setRevoked(true);
      setDetail("");
      setFrozen(null);
      setAck(null);
    }
  }, [mine.error]);
  const choose = (link: CatalogBlogLink) => {
    if (blocked || frozen || !ready || target?.id === link.id) return;
    if (!guard.confirmDiscard()) {
      focus();
      return;
    }
    setTarget({ id: link.id, revision: link.revision });
    setReason("other");
    setDetail("");
    setError("");
    setAck(null);
    setChanged(false);
    setPage(1);
    requestAnimationFrame(() => input.current?.focus());
  };
  const cancel = () => {
    if (blocked || frozen) return;
    if (!guard.confirmDiscard()) {
      focus();
      return;
    }
    setTarget(null);
    setReason("other");
    setDetail("");
    setError("");
    setAck(null);
    setChanged(false);
  };
  const latestLink = async () => {
    if (lock.current || blocked || frozen || !target) return;
    lock.current = true;
    setChecking(true);
    setError("");
    try {
      const result = await getProfile({ data: { counselorId } });
      if (!active.current) return;
      if (result.id !== counselorId) throw Error("invalid profile");
      const link = result.blogLinks.find((item) => item.id === target.id);
      if (!link) {
        setChanged(true);
        setError("현재 공개된 링크를 확인할 수 없습니다.");
      } else {
        setTarget({ id: link.id, revision: link.revision });
        setChanged(false);
      }
      reload?.();
    } catch {
      if (active.current) setError("최신 링크를 확인하지 못했습니다. 입력은 유지됩니다.");
    } finally {
      lock.current = false;
      if (active.current) setChecking(false);
    }
  };
  const send = async (event?: FormEvent) => {
    event?.preventDefault();
    if (lock.current || blocked || !target || (!frozen && (unavailable || stale))) return;
    lock.current = true;
    setBusy(true);
    setError("");
    restore.current = true;
    const scope = `${actorId}:catalog-link-report:${target.id}`;
    let attempt = frozen;
    try {
      if (!attempt) {
        const payload = {
          linkId: target.id,
          linkRevision: target.revision,
          reason,
          detail: detail.trim(),
        };
        attempt = linkReportInputSchema.parse({
          ...payload,
          requestId: await supportRequestId(scope, payload),
        });
      }
      if (!active.current) return;
      const saved = await report({ data: attempt });
      if (!active.current) return;
      if (
        saved.actorId !== actorId ||
        saved.linkId !== attempt.linkId ||
        saved.linkRevision !== attempt.linkRevision
      )
        throw Error("unknown response");
      setAck(saved);
      setFrozen(null);
      setDetail("");
      setReason("other");
      setChanged(false);
      clearSupportRequest(scope);
      mine.reload();
    } catch (failure) {
      if (!active.current) return;
      const kind = classifyLinkModerationFailure(failure);
      if (kind === "authentication" || kind === "forbidden") {
        setRevoked(true);
        setDetail("");
        setFrozen(null);
        setAck(null);
      } else if (kind === "unknown" && attempt) setFrozen(attempt);
      else {
        setFrozen(null);
        if (kind === "conflict" || kind === "unavailable" || kind === "requestConflict")
          setChanged(true);
        clearSupportRequest(scope);
      }
      setError(
        attempt
          ? safeLinkModerationError(failure)
          : "사유와 내용을 확인해 주세요. 내용은 5자 이상 입력해 주세요.",
      );
    } finally {
      lock.current = false;
      if (active.current) setBusy(false);
    }
  };
  if (revoked)
    return (
      <CatalogFailure
        message={error || "현재 계정의 신고 정보를 확인할 수 없습니다. 다시 로그인해 주세요."}
      />
    );
  return (
    <>
      <div hidden={suspended} inert={suspended} className="space-y-3">
        {!ready ? (
          <p role="status" className="text-sm">
            링크를 확인하고 있어요.
          </p>
        ) : safeLinks(links).length ? (
          <ul className="space-y-3">
            {safeLinks(links).map((link) => (
              <li
                key={link.id}
                className="flex min-w-0 flex-wrap items-start gap-3 rounded-xl border p-3"
              >
                <div className="min-w-0 flex-1 basis-[12rem]">
                  <ExternalAnchor link={link} />
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={blocked || !!frozen}
                  onClick={() => choose(link)}
                >
                  링크 신고
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">등록된 외부 소개 링크가 없습니다.</p>
        )}
        {target && (
          <section aria-label="링크 신고 작성" className="min-w-0 space-y-4 rounded-xl border p-4">
            <h3 className="font-semibold">링크 신고</h3>
            {ready && current && (
              <div className="min-w-0 space-y-1 text-sm">
                <p className="break-words [overflow-wrap:anywhere]">{current.label}</p>
                <p className="break-all text-muted-foreground">{current.url}</p>
              </div>
            )}
            {!frozen && (unavailable || stale) && (
              <p role="status" className="text-sm">
                링크가 변경됐거나 현재 공개되지 않았어요. 최신 링크를 확인해 주세요.
              </p>
            )}
            {ack ? (
              <p role="status" className="text-sm">
                {ack.duplicate
                  ? "이미 접수한 신고가 있어요. 기존 접수 내용을 확인해 주세요."
                  : "신고를 접수했어요. 검토 결과를 여기서 확인할 수 있어요."}
              </p>
            ) : (
              <form onSubmit={(event) => void send(event)} className="space-y-3">
                <fieldset disabled={blocked || !!frozen} className="space-y-3">
                  <label className="block space-y-2 text-sm">
                    신고 사유
                    <select
                      className={catalogFieldClass}
                      value={reason}
                      onChange={(event) =>
                        setReason(event.target.value as LinkReportInput["reason"])
                      }
                    >
                      {linkReportReasons.map((item) => (
                        <option key={item} value={item}>
                          {linkReportReasonLabels[item]}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block space-y-2 text-sm">
                    신고 내용
                    <textarea
                      ref={input}
                      className={`${catalogFieldClass} min-h-28`}
                      maxLength={500}
                      value={detail}
                      onChange={(event) => setDetail(event.target.value)}
                      onSelect={(event) => {
                        selection.current = {
                          start: event.currentTarget.selectionStart,
                          end: event.currentTarget.selectionEnd,
                        };
                      }}
                    />
                  </label>
                </fieldset>
                {!frozen && (
                  <Button type="submit" variant="gold" disabled={blocked || unavailable || stale}>
                    신고 접수
                  </Button>
                )}
              </form>
            )}
            {frozen && (
              <Button
                ref={retry}
                type="button"
                variant="gold"
                disabled={blocked}
                onClick={() => void send()}
              >
                접수 결과 확인
              </Button>
            )}
            {error && <CatalogFailure message={error} />}
            <div className="flex flex-wrap gap-2">
              <Button
                ref={refresh}
                type="button"
                variant="outline"
                disabled={blocked || !!frozen}
                onClick={() => void latestLink()}
              >
                최신 링크
              </Button>
              <Button type="button" variant="ghost" disabled={blocked || !!frozen} onClick={cancel}>
                닫기
              </Button>
            </div>
            <section aria-label="내 신고 접수" className="space-y-3 border-t pt-3">
              <div className="flex flex-wrap items-center gap-3">
                <h4 className="font-medium">내 신고 접수</h4>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={mine.loading}
                  onClick={mine.reload}
                >
                  접수 내역 새로고침
                </Button>
              </div>
              {mine.loading ? (
                <p role="status">접수 내역을 확인하고 있어요.</p>
              ) : mine.error || !verifiedMine ? (
                <CatalogFailure
                  message="접수 내역을 불러오지 못했습니다. 다시 확인해 주세요."
                  retry={mine.reload}
                />
              ) : (
                <>
                  {verifiedMine.items.length ? (
                    <ul className="space-y-3">
                      {verifiedMine.items.map((item) => (
                        <li
                          key={item.id}
                          className="min-w-0 space-y-1 rounded-lg border p-3 text-sm"
                        >
                          <p>{linkReportStatusLabels[item.status]}</p>
                          <p className="break-words [overflow-wrap:anywhere]">{item.label}</p>
                          <p className="break-all text-muted-foreground">{item.url}</p>
                          <p>{linkReportReasonLabels[item.reason]}</p>
                          <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
                            {item.detail}
                          </p>
                          {item.resolution && (
                            <p>
                              {item.resolution === "hide"
                                ? "링크 숨김"
                                : item.resolution === "restore"
                                  ? "숨김 해제"
                                  : "검토 완료"}
                            </p>
                          )}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-sm text-muted-foreground">접수한 신고가 없습니다.</p>
                  )}
                  <div className="flex flex-wrap items-center gap-3">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={page <= 1}
                      onClick={() => setPage((value) => value - 1)}
                    >
                      이전 접수
                    </Button>
                    <span className="text-sm">{page}페이지</span>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={page * 10 >= verifiedMine.total}
                      onClick={() => setPage((value) => value + 1)}
                    >
                      다음 접수
                    </Button>
                  </div>
                </>
              )}
            </section>
          </section>
        )}
      </div>
      {suspended && <p role="status">계정을 확인하고 있어요.</p>}
    </>
  );
}
