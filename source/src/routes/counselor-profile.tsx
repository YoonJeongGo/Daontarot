import {
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { SiteHeader } from "@/components/site-header";
import { SiteFooter } from "@/components/site-footer";
import { Button } from "@/components/ui/button";
import { CatalogFailure, catalogFieldClass } from "@/components/catalog-ui";
import { useCatalogAlive } from "@/lib/use-catalog-alive";
import { useAuth } from "@/lib/auth";
import { CounselorExtensionManager } from "@/components/counselor-extensions";
import { CounselorPublicationStatus } from "@/components/counselor-publication";
import { catalogManagementSchema, counselorProfileSchema } from "@/lib/catalog-input";
import { getCatalogManagementFn, saveCounselorProfileFn } from "@/lib/catalog.functions";
import { VoiceEditor } from "@/components/voice-editor";
import { CatalogNoteListing } from "@/components/catalog-note-listing";
import type { CatalogManagement, CounselorProfileInput } from "@/lib/catalog.types";
import { announceCommunityChange, useCommunityLoad } from "@/lib/use-community-load";
import { useUnsavedChanges } from "@/lib/use-unsaved-changes";
import {
  classifyCatalogManagementFailure,
  safeCatalogManagementError,
} from "@/lib/catalog-management-feedback";

export const Route = createFileRoute("/counselor-profile")({
  validateSearch: (raw: Record<string, unknown>) => {
    const parsed = catalogManagementSchema.safeParse({ counselorId: raw.counselorId || undefined });
    return parsed.success ? parsed.data : {};
  },
  head: () => ({ meta: [{ title: "공개 소개 관리 | 다온신타로" }] }),
  component: () => <CounselorProfileManagementPage />,
});

const CounselorVenueEditor = lazy(() => import("@/components/counselor-venue-editor"));

export function CounselorProfileManagementPage() {
  const { user, loading, error } = useAuth();
  const search = Route.useSearch();
  return (
    <div className="flex min-h-screen flex-col">
      <SiteHeader teacherPage />
      <main className="container mx-auto max-w-3xl flex-1 space-y-7 px-4 py-10">
        <h1 className="font-display text-3xl font-semibold">상담사 소개 관리</h1>
        <p className="text-sm leading-relaxed text-muted-foreground">
          내 소개와 상담 사례를 준비하고 공개 상태를 확인해요.
        </p>
        {error ? (
          <CatalogFailure message={error} />
        ) : !user ? (
          loading ? (
            <p role="status">계정을 확인하고 있어요.</p>
          ) : (
            <Button variant="outlineGold" asChild>
              <Link
                to="/login"
                search={{
                  redirectTo: `/counselor-profile${search.counselorId ? `?counselorId=${search.counselorId}` : ""}`,
                }}
              >
                로그인하고 권한 확인
              </Link>
            </Button>
          )
        ) : (
          <ManagementSession
            key={`${user.id}:${search.counselorId ?? "own"}`}
            actorId={user.id}
            counselorId={search.counselorId}
            suspended={loading}
          />
        )}
      </main>
      <SiteFooter />
    </div>
  );
}

type EditorState = { dirty: boolean; pending: boolean };
const cleanEditor: EditorState = { dirty: false, pending: false };
function ManagementSession({
  actorId,
  counselorId,
  suspended,
}: {
  actorId: string;
  counselorId?: string;
  suspended: boolean;
}) {
  const getManagement = useServerFn(getCatalogManagementFn);
  const navigate = useNavigate();
  const [profileState, setProfileState] = useState(cleanEditor);
  const [faqState, setFaqState] = useState(cleanEditor);
  const [venueState, setVenueState] = useState(cleanEditor);
  const [voiceState, setVoiceState] = useState(cleanEditor);
  const [venueOpen, setVenueOpen] = useState(false);
  const [accessDenied, setAccessDenied] = useState(false);
  const savedScope = useRef<CatalogManagement | null>(null);
  const resolvedCounselor = useRef(counselorId);
  const editorArea = useRef<HTMLDivElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const refreshQueued = useRef(false);
  const [checking, setChecking] = useState(false);
  const result = useCommunityLoad(
    `catalog-management:${actorId}:${counselorId ?? "own"}`,
    true,
    () => getManagement({ data: { counselorId: resolvedCounselor.current } }),
    false,
    true,
    safeCatalogManagementError,
  );
  const readFailure = result.error
    ? classifyCatalogManagementFailure(new Error(result.error))
    : null;
  const denied = accessDenied || readFailure === "authentication" || readFailure === "forbidden";
  const matching =
    result.data?.actorId === actorId &&
    (!resolvedCounselor.current || result.data.selected?.id === resolvedCounselor.current);
  if (denied || (result.data && !matching)) savedScope.current = null;
  else if (matching && !result.loading) {
    savedScope.current = result.data;
    if (result.data?.selected) resolvedCounselor.current = result.data.selected.id;
  }
  const data = denied ? null : savedScope.current;
  const masked = suspended || checking || result.loading || !!result.error;
  const anyPending =
    profileState.pending || faqState.pending || venueState.pending || voiceState.pending;
  const pending = useRef(false);
  pending.current = anyPending || suspended || checking || result.loading;
  useUnsavedChanges(`${actorId}:${counselorId ?? "own"}`, {
    dirty: profileState.dirty || faqState.dirty || venueState.dirty || voiceState.dirty,
    pending: anyPending || checking || result.loading || suspended,
    enabled: !!data?.selected && !denied,
    clearOnDiscard: false,
  });
  const refreshAccess = () => {
    if (pending.current) {
      refreshQueued.current = true;
      return;
    }
    previousFocus.current = editorArea.current?.contains(document.activeElement)
      ? (document.activeElement as HTMLElement)
      : null;
    setChecking(true);
    result.reload();
  };
  const latestRefresh = useRef(refreshAccess);
  latestRefresh.current = refreshAccess;
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === "visible") latestRefresh.current();
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);
  useEffect(() => {
    if (!result.loading) setChecking(false);
  }, [result.loading, result.data, result.error]);
  useEffect(() => {
    if (suspended) refreshQueued.current = true;
  }, [suspended]);
  useEffect(() => {
    if (!pending.current && refreshQueued.current) {
      refreshQueued.current = false;
      latestRefresh.current();
    }
  }, [anyPending, suspended, checking, result.loading]);
  useLayoutEffect(() => {
    if (!masked && previousFocus.current) {
      const target = previousFocus.current;
      previousFocus.current = null;
      if (target.isConnected && document.activeElement === document.body) target.focus();
    }
  }, [masked]);
  const revoke = () => {
    savedScope.current = null;
    setAccessDenied(true);
  };
  const retry = () => {
    setAccessDenied(false);
    setChecking(true);
    result.reload();
  };
  return (
    <>
      {masked && !result.error && <p role="status">소개 관리 권한을 확인하고 있어요.</p>}
      {(denied || result.error || (!result.loading && result.data && !matching)) && (
        <CatalogFailure
          message={result.error ?? "현재 계정의 관리 권한을 확인하지 못했습니다."}
          retry={retry}
        />
      )}
      {data && !data.selected && (
        <p className="rounded-xl border p-5">
          현재 계정에서 관리할 수 있는 상담사 소개가 없습니다.
        </p>
      )}
      {data?.selected && (
        <div ref={editorArea} hidden={masked} inert={masked} className="space-y-7">
          {data.isAdmin && (
            <label className="block space-y-2 text-sm">
              관리할 상담사
              <select
                className={catalogFieldClass}
                value={data.selected.id}
                disabled={anyPending || masked}
                onChange={(event) => {
                  if (anyPending || masked) return;
                  void navigate({
                    to: "/counselor-profile",
                    search: { counselorId: event.target.value },
                  });
                }}
              >
                {data.counselors.map((item) => (
                  <option value={item.id} key={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <CounselorPublicationStatus actorId={actorId} counselorId={data.selected.id} />
          {data.selected.noteListing && (
            <CatalogNoteListing
              key={actorId + ":" + data.selected.id + ":" + data.selected.noteListing.revision}
              actorId={actorId}
              counselorId={data.selected.id}
              value={data.selected.noteListing}
              reload={result.reload}
            />
          )}
          <VoiceEditor
            key={actorId + ":" + data.selected.id}
            actorId={actorId}
            counselorId={data.selected.id}
            suspended={masked || profileState.pending || faqState.pending || venueState.pending}
            onState={setVoiceState}
          />
          <CounselorProfileEditor
            key={`${actorId}:${data.selected.id}`}
            actorId={actorId}
            initial={data}
            onEditorStateChange={setProfileState}
            peerPending={faqState.pending || venueState.pending || voiceState.pending}
            suspended={masked}
            onAccessDenied={revoke}
          />
          <CounselorExtensionManager
            key={`extensions:${actorId}:${data.selected.id}`}
            actorId={actorId}
            counselorId={data.selected.id}
            onEditorStateChange={setFaqState}
            peerPending={profileState.pending || venueState.pending || voiceState.pending}
            suspended={masked}
            onAccessDenied={revoke}
          />
          {venueOpen ? (
            <Suspense fallback={<p role="status">장소 안내를 불러오는 중</p>}>
              <CounselorVenueEditor
                key={`venue:${actorId}:${data.selected.id}`}
                actorId={actorId}
                counselorId={data.selected.id}
                suspended={masked || profileState.pending || faqState.pending || voiceState.pending}
                onState={setVenueState}
                onDenied={revoke}
              />
            </Suspense>
          ) : (
            <Button type="button" variant="outline" onClick={() => setVenueOpen(true)}>
              방문 장소 안내 관리
            </Button>
          )}
        </div>
      )}
    </>
  );
}

type EditableProfile = NonNullable<CatalogManagement["selected"]>;
function inputFrom(profile: EditableProfile): CounselorProfileInput {
  return {
    counselorId: profile.id,
    revision: profile.revision,
    region: profile.region,
    fields: [...profile.fields],
    methods: [...profile.methods],
    concernTags: [...profile.concernTags],
    styleTags: [...profile.styleTags],
    introduction: profile.introduction,
    photoUrl: profile.photoUrl ?? "",
    cases: profile.cases.map((item) => ({ ...item })),
    blogLinks: profile.blogLinks.map(({ id, revision, label, url }) => ({
      id,
      revision,
      label,
      url,
    })),
  };
}
const splitProfileTags = (text: string) =>
  text
    .split(",")
    .map((tag) => tag.trim())
    .filter(Boolean);
function profileSnapshot(
  input: CounselorProfileInput,
  concerns = input.concernTags.join(","),
  styles = input.styleTags.join(","),
  identities = true,
) {
  return JSON.stringify([
    input.region.trim(),
    input.fields,
    input.methods,
    splitProfileTags(concerns),
    splitProfileTags(styles),
    input.introduction.trim(),
    input.photoUrl.trim(),
    input.cases.map(({ title, body }) => [title.trim(), body.trim()]),
    input.blogLinks.map(({ id, revision, label, url }) =>
      identities
        ? [id ?? null, revision ?? null, label.trim(), url.trim()]
        : [label.trim(), url.trim()],
    ),
  ]);
}

export function CounselorProfileEditor({
  actorId,
  initial,
  reload,
  onEditorStateChange,
  suspended = false,
  peerPending = false,
  onAccessDenied,
}: {
  actorId: string;
  initial: CatalogManagement;
  reload?: () => void;
  onEditorStateChange?: (state: EditorState) => void;
  suspended?: boolean;
  peerPending?: boolean;
  onAccessDenied?: () => void;
}) {
  const initialProfile = initial.selected!;
  const [draft, setDraft] = useState(() => inputFrom(initialProfile));
  const [linkKeys, setLinkKeys] = useState(() => initialProfile.blogLinks.map((item) => item.id));
  const [linkStates, setLinkStates] = useState(() => initialProfile.blogLinks);
  const [concerns, setConcerns] = useState(initialProfile.concernTags.join(", "));
  const [styles, setStyles] = useState(initialProfile.styleTags.join(", "));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [savedMessage, setSavedMessage] = useState("");
  const [confirmReload, setConfirmReload] = useState(false);
  const [uncertain, setUncertain] = useState<CounselorProfileInput | null>(null);
  const reloadFocus = useRef<HTMLButtonElement>(null);
  const keepInput = useRef<HTMLButtonElement>(null);
  const completedActionFocus = useRef<HTMLElement | null>(null);
  const [revoked, setRevoked] = useState(false);
  const savedSnapshot = useRef(profileSnapshot(inputFrom(initialProfile)));
  const dirty = profileSnapshot(draft, concerns, styles) !== savedSnapshot.current;
  const alive = useCatalogAlive();
  const lock = useRef(false);
  const save = useServerFn(saveCounselorProfileFn);
  const getManagement = useServerFn(getCatalogManagementFn);
  const blocked = busy || suspended || peerPending || revoked;
  useEffect(() => {
    if (initial.actorId === actorId && initial.selected?.id === draft.counselorId)
      setLinkStates(initial.selected.blogLinks);
  }, [initial, actorId, draft.counselorId]);
  useLayoutEffect(() => {
    onEditorStateChange?.({ dirty: !revoked && dirty, pending: !revoked && busy });
  }, [dirty, busy, revoked, onEditorStateChange]);
  useLayoutEffect(() => {
    if (confirmReload) keepInput.current?.focus();
  }, [confirmReload]);
  useLayoutEffect(() => {
    if (busy || !completedActionFocus.current) return;
    const target = completedActionFocus.current;
    completedActionFocus.current = null;
    if (!target.isConnected && document.activeElement === document.body)
      reloadFocus.current?.focus();
  }, [busy, uncertain, confirmReload]);
  useLayoutEffect(() => () => onEditorStateChange?.(cleanEditor), [onEditorStateChange]);
  const adopt = (profile: EditableProfile) => {
    const next = inputFrom(profile);
    savedSnapshot.current = profileSnapshot(next);
    setDraft(next);
    setLinkKeys(profile.blogLinks.map((item) => item.id));
    setLinkStates(profile.blogLinks);
    setConcerns(profile.concernTags.join(", "));
    setStyles(profile.styleTags.join(", "));
  };
  const denyIfRequired = (failure: unknown) => {
    const kind = classifyCatalogManagementFailure(failure);
    if (kind !== "authentication" && kind !== "forbidden") return false;
    setRevoked(true);
    setError(safeCatalogManagementError(failure));
    setSavedMessage("");
    onEditorStateChange?.(cleanEditor);
    onAccessDenied?.();
    return true;
  };
  const readCurrent = async () => {
    const value = await getManagement({ data: { counselorId: draft.counselorId } });
    if (value.actorId !== actorId || value.selected?.id !== draft.counselorId)
      throw new Error("이 상담사 정보를 관리할 권한이 없습니다.");
    return value.selected;
  };
  const startBusy = () => {
    lock.current = true;
    setBusy(true);
    onEditorStateChange?.({ dirty, pending: true });
  };
  const refreshProfile = async () => {
    if (lock.current || blocked) return;
    completedActionFocus.current = document.activeElement as HTMLElement | null;
    startBusy();
    setError("");
    setSavedMessage("");
    try {
      const current = await readCurrent();
      if (!alive.current) return;
      adopt(current);
      setUncertain(null);
      setConfirmReload(false);
      setSavedMessage("최신 소개를 불러왔습니다.");
      reload?.();
    } catch (failure) {
      if (alive.current && !denyIfRequired(failure))
        setError("최신 소개를 확인하지 못했습니다. 입력 내용은 유지됩니다.");
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  };
  const resolveUncertain = async (attempt: CounselorProfileInput) => {
    try {
      const checked = await readCurrent();
      if (!alive.current) return;
      if (
        checked.revision >= attempt.revision &&
        profileSnapshot(inputFrom(checked), undefined, undefined, false) ===
          profileSnapshot(attempt, undefined, undefined, false) &&
        attempt.blogLinks.every(
          (item, index) => !item.id || item.id === checked.blogLinks[index]?.id,
        )
      ) {
        adopt(checked);
        setUncertain(null);
        setError("");
        setSavedMessage("현재 저장본이 입력 내용과 일치합니다.");
      } else if (checked.revision === attempt.revision) {
        setUncertain(null);
        setError(
          "현재 저장본에는 변경 내용이 없습니다. 입력 내용은 유지됩니다. 다시 저장할 수 있어요.",
        );
      } else {
        setError(
          "저장 결과를 확인하지 못했습니다. 입력 내용은 유지됩니다. 최신 내용을 확인해 주세요.",
        );
      }
    } catch (failure) {
      if (alive.current && !denyIfRequired(failure))
        setError(
          "저장 결과를 확인하지 못했습니다. 입력 내용은 유지됩니다. 최신 내용을 확인해 주세요.",
        );
    }
  };
  const checkUncertain = async () => {
    if (lock.current || blocked || !uncertain) return;
    completedActionFocus.current = document.activeElement as HTMLElement | null;
    startBusy();
    try {
      await resolveUncertain(uncertain);
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  };
  const patch = (change: Partial<CounselorProfileInput>) => {
    setDraft((value) => ({ ...value, ...change }));
    setSavedMessage("");
  };
  const moveLink = (index: number, destination: number) => {
    if (blocked || uncertain || destination < 0 || destination >= draft.blogLinks.length) return;
    const links = [...draft.blogLinks],
      keys = [...linkKeys];
    links.splice(destination, 0, links.splice(index, 1)[0]);
    keys.splice(destination, 0, keys.splice(index, 1)[0]);
    patch({ blogLinks: links });
    setLinkKeys(keys);
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (lock.current || blocked || uncertain || initial.actorId !== actorId) return;
    const parsed = counselorProfileSchema.safeParse({
      ...draft,
      concernTags: splitProfileTags(concerns),
      styleTags: splitProfileTags(styles),
    });
    setError("");
    setSavedMessage("");
    if (!parsed.success) {
      setError(
        "입력 내용을 확인해주세요. 태그는 중복 없이 입력하고, 사례와 링크는 제목·내용을 모두 채워주세요. 외부 링크와 사진은 HTTPS 주소만 사용할 수 있습니다.",
      );
      return;
    }
    startBusy();
    try {
      const saved = await save({ data: parsed.data });
      if (!alive.current) return;
      if (saved.actorId !== actorId || saved.selected?.id !== draft.counselorId)
        throw new Error("이 상담사 정보를 관리할 권한이 없습니다.");
      // The save response is authoritative; a later read failure must not invite a stale-revision retry.
      adopt(saved.selected);
      announceCommunityChange();
      try {
        const checked = await readCurrent();
        if (!alive.current) return;
        adopt(checked);
        setSavedMessage("소개를 저장하고 저장된 내용을 다시 확인했습니다.");
      } catch (failure) {
        if (alive.current && !denyIfRequired(failure))
          setSavedMessage(
            "저장 응답을 받았지만 재조회하지 못했습니다. 최신 내용 다시 불러오기로 확인해주세요.",
          );
      }
    } catch (failure) {
      if (!alive.current || denyIfRequired(failure)) return;
      if (classifyCatalogManagementFailure(failure) === "unknown") {
        // No idempotency key exists for this API. A read can establish the current
        // stored value, but cannot attribute the commit to the lost response.
        setUncertain(parsed.data);
        await resolveUncertain(parsed.data);
      } else setError(`${safeCatalogManagementError(failure)} 입력 내용은 유지됩니다.`);
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  };
  if (revoked)
    return <CatalogFailure message={error || "현재 계정의 관리 권한을 확인하지 못했습니다."} />;
  if (initial.actorId !== actorId)
    return <CatalogFailure message="현재 계정의 관리 정보가 아닙니다." />;
  return (
    <form onSubmit={(event) => void submit(event)} className="space-y-6">
      <div className="space-y-2 rounded-xl border border-gold/20 p-4">
        <h2 className="font-display text-xl font-semibold">{initialProfile.name} 선생님</h2>
        <p className="text-sm text-muted-foreground">
          30분 기준 {initialProfile.price30min.toLocaleString("ko-KR")}원 · 이름과 금액은 기존 예약
          설정을 따릅니다.
        </p>
      </div>
      <fieldset disabled={blocked || !!uncertain} className="space-y-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <p className="text-sm font-medium">상담 분야</p>
            <p className="text-sm text-muted-foreground">타로</p>
          </div>
          <div>
            <p className="text-sm font-medium">이용 방식</p>
            <p className="text-sm text-muted-foreground">
              예약 상담 · 실시간 접수는 선생님 상담실에서 별도 설정
            </p>
          </div>
        </div>
        <label className="block space-y-2 text-sm">
          공개 활동 지역
          <input
            className={catalogFieldClass}
            value={draft.region}
            maxLength={40}
            onChange={(event) => patch({ region: event.target.value })}
          />
          <span className="block text-xs text-muted-foreground">
            공개할 활동 지역만 입력해주세요. 개인의 상세 주소를 입력하는 칸이 아닙니다.
          </span>
        </label>
        <label className="block space-y-2 text-sm">
          고민 주제 태그 (쉼표 구분, 최대 10개)
          <input
            className={catalogFieldClass}
            value={concerns}
            maxLength={320}
            onChange={(event) => {
              setConcerns(event.target.value);
              setSavedMessage("");
            }}
          />
        </label>
        <label className="block space-y-2 text-sm">
          상담 스타일 태그 (쉼표 구분, 최대 8개)
          <input
            className={catalogFieldClass}
            value={styles}
            maxLength={260}
            onChange={(event) => {
              setStyles(event.target.value);
              setSavedMessage("");
            }}
          />
        </label>
        <label className="block space-y-2 text-sm">
          상세 소개
          <textarea
            className={`${catalogFieldClass} min-h-40`}
            maxLength={6000}
            value={draft.introduction}
            onChange={(event) => patch({ introduction: event.target.value })}
          />
        </label>
        <label className="block space-y-2 text-sm">
          프로필 사진 HTTPS 주소 (선택)
          <input
            className={catalogFieldClass}
            type="url"
            maxLength={2048}
            value={draft.photoUrl}
            onChange={(event) => patch({ photoUrl: event.target.value })}
          />
        </label>
        <section className="space-y-3" aria-label="소개 사례 편집">
          <h3 className="font-semibold">소개 사례 (최대 5개)</h3>
          <p className="text-xs text-muted-foreground">
            공개 가능한 익명 사례만 입력하고 고객의 개인정보는 포함하지 마세요.
          </p>
          {draft.cases.map((item, index) => (
            <div key={index} className="space-y-3 rounded-xl border p-4">
              <label className="block space-y-2 text-sm">
                사례 {index + 1} 제목
                <input
                  className={catalogFieldClass}
                  value={item.title}
                  maxLength={100}
                  onChange={(event) =>
                    patch({
                      cases: draft.cases.map((entry, i) =>
                        i === index ? { ...entry, title: event.target.value } : entry,
                      ),
                    })
                  }
                />
              </label>
              <label className="block space-y-2 text-sm">
                사례 {index + 1} 내용
                <textarea
                  className={`${catalogFieldClass} min-h-24`}
                  value={item.body}
                  maxLength={3000}
                  onChange={(event) =>
                    patch({
                      cases: draft.cases.map((entry, i) =>
                        i === index ? { ...entry, body: event.target.value } : entry,
                      ),
                    })
                  }
                />
              </label>
              <Button
                variant="outline"
                size="sm"
                type="button"
                onClick={() => patch({ cases: draft.cases.filter((_, i) => i !== index) })}
              >
                사례 {index + 1} 삭제
              </Button>
            </div>
          ))}
          <Button
            variant="outlineGold"
            size="sm"
            type="button"
            disabled={draft.cases.length >= 5}
            onClick={() => patch({ cases: [...draft.cases, { title: "", body: "" }] })}
          >
            소개 사례 추가
          </Button>
        </section>
        <section className="space-y-3" aria-label="외부 링크 편집">
          <h3 className="font-semibold">외부 소개·블로그 (최대 5개)</h3>
          {draft.blogLinks.map((item, index) => (
            <div key={linkKeys[index]} className="min-w-0 space-y-3 rounded-xl border p-4">
              {item.id && linkStates.find((link) => link.id === item.id)?.hidden && (
                <p className="text-sm text-muted-foreground">비공개 링크</p>
              )}
              <label className="block space-y-2 text-sm">
                링크 {index + 1} 제목
                <input
                  className={catalogFieldClass}
                  value={item.label}
                  maxLength={80}
                  onChange={(event) =>
                    patch({
                      blogLinks: draft.blogLinks.map((entry, i) =>
                        i === index ? { ...entry, label: event.target.value } : entry,
                      ),
                    })
                  }
                />
              </label>
              <label className="block space-y-2 text-sm">
                링크 {index + 1} HTTPS 주소
                <input
                  className={catalogFieldClass}
                  type="url"
                  value={item.url}
                  maxLength={2048}
                  onChange={(event) =>
                    patch({
                      blogLinks: draft.blogLinks.map((entry, i) =>
                        i === index ? { ...entry, url: event.target.value } : entry,
                      ),
                    })
                  }
                />
              </label>
              <Button
                variant="outline"
                size="sm"
                type="button"
                onClick={() => {
                  patch({ blogLinks: draft.blogLinks.filter((_, i) => i !== index) });
                  setLinkKeys((keys) => keys.filter((_, i) => i !== index));
                }}
              >
                링크 {index + 1} 삭제
              </Button>
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  type="button"
                  disabled={index === 0}
                  onClick={() => moveLink(index, index - 1)}
                >
                  링크 {index + 1} 위로
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  type="button"
                  disabled={index === draft.blogLinks.length - 1}
                  onClick={() => moveLink(index, index + 1)}
                >
                  링크 {index + 1} 아래로
                </Button>
              </div>
            </div>
          ))}
          <Button
            variant="outlineGold"
            size="sm"
            type="button"
            disabled={draft.blogLinks.length >= 5}
            onClick={() => {
              patch({ blogLinks: [...draft.blogLinks, { label: "", url: "" }] });
              setLinkKeys((keys) => [...keys, `new-${crypto.randomUUID()}`]);
            }}
          >
            외부 링크 추가
          </Button>
        </section>
      </fieldset>
      {error && <CatalogFailure message={error} />}
      {savedMessage && (
        <p role="status" className="text-sm">
          {savedMessage}
        </p>
      )}
      <div className="flex flex-wrap gap-3">
        <Button
          variant="gold"
          type="submit"
          aria-disabled={blocked || !!uncertain}
          aria-busy={busy}
        >
          소개 저장
        </Button>
        <Button
          ref={reloadFocus}
          variant="outlineGold"
          type="button"
          aria-disabled={blocked}
          onClick={() => {
            if (!blocked) {
              if (dirty) setConfirmReload(true);
              else void refreshProfile();
            }
          }}
        >
          최신 내용 다시 불러오기
        </Button>
      </div>
      {uncertain && (
        <Button
          type="button"
          variant="outline"
          aria-disabled={blocked}
          aria-busy={busy}
          onClick={() => void checkUncertain()}
        >
          저장 상태 확인
        </Button>
      )}
      {confirmReload && (
        <div
          role="alertdialog"
          aria-label="소개 다시 불러오기 확인"
          className="space-y-3 rounded-xl border p-4"
        >
          <p className="text-sm">저장하지 않은 입력을 버리고 서버의 최신 소개를 불러올까요?</p>
          <div className="flex gap-3">
            <Button
              ref={keepInput}
              variant="outline"
              type="button"
              disabled={blocked}
              onClick={() => {
                setConfirmReload(false);
                reloadFocus.current?.focus();
              }}
            >
              입력 유지
            </Button>
            <Button
              type="button"
              aria-disabled={blocked}
              aria-busy={busy}
              onClick={() => void refreshProfile()}
            >
              입력 버리고 불러오기
            </Button>
          </div>
        </div>
      )}
    </form>
  );
}
