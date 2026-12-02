import { useEffect, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useAdminAccess } from "@/hooks/use-admin-access";
import { AdminVerificationRetry, AuthConnectionRetry } from "./support-ui";
import { Button } from "@/components/ui/button";
import { useCommunityLoad, announceCommunityChange } from "@/lib/use-community-load";
import { useSupportMutation } from "@/lib/support-client";
import { useUnsavedChanges } from "@/lib/use-unsaved-changes";
import {
  listAdminSupportDocumentsFn,
  getAdminSupportDocumentFn,
  saveSupportDocumentFn,
  publishSupportDocumentFn,
  getSupportSettingsFn,
  saveSupportSettingsFn,
} from "@/lib/support.functions";
import {
  supportDocumentLabels,
  supportPolicyLabels,
  counselorScreeningCategory,
  type SupportDocumentKind,
  type SupportDocumentDetail,
  type SupportSettings,
  supportAudienceLabels,
  supportPurposeLabels,
  supportActionLabels,
  type SupportPurpose,
  type SupportAudience,
  type SupportAction,
} from "@/lib/support-types";
import {
  SupportFrame,
  SupportFeedback,
  SupportLoadState,
  SupportPager,
  supportInput,
  supportPanel,
} from "@/components/support-ui";
import { supportDate } from "@/lib/support-format";
import { SupportFaqBrowser, type FaqNavigation } from "./support-faq-browser";
import { PublicDocumentLibrary } from "./public-document-library";
import { NoticeBody } from "./notice-body";
import { PublicSupportHours } from "./public-support-hours";
import type { PublicationSearch } from "@/lib/support-document-navigation";
import { SupportAudienceEditor, type SupportAudienceDraftState } from "./support-audience-editor";

export function SupportPublicDocuments({
  kind,
  ...navigation
}: { kind: SupportDocumentKind } & FaqNavigation) {
  const [local, setLocal] = useState<PublicationSearch>({ query: "", page: 1 });
  return kind === "faq" ? (
    <SupportFaqBrowser {...navigation} />
  ) : (
    <PublicDocumentLibrary
      kind={kind}
      search={navigation.searchState ?? local}
      onSearch={(search) =>
        navigation.onSearchChange
          ? navigation.onSearchChange({ ...search, purpose: "all" })
          : setLocal(search)
      }
    />
  );
}
export function AdminSupportContent() {
  const access = useAdminAccess();
  const verifiedOwner = useRef<string | null>(null);
  // Rechecking the same actor must not discard an unsaved editor. The retained
  // subtree stays inaccessible until verification finishes; identity/denial
  // immediately removes it instead of transferring drafts to another actor.
  if (verifiedOwner.current !== access.userId) verifiedOwner.current = null;
  if (!access.loading) verifiedOwner.current = access.isAdmin ? access.userId : null;
  const retainEditor = !!access.userId && verifiedOwner.current === access.userId;
  return (
    <SupportFrame title="고객지원 콘텐츠 관리">
      {access.loading && <p role="status">권한 확인 중입니다.</p>}
      {!access.loading &&
        (!access.isAdmin || !access.userId) &&
        (access.connectionError ? (
          <AuthConnectionRetry message={access.connectionError} />
        ) : access.verificationFailed ? (
          <AdminVerificationRetry onRetry={access.reload} />
        ) : (
          <p role="alert">관리자만 고객지원 콘텐츠를 관리할 수 있습니다.</p>
        ))}
      {retainEditor && (
        <div
          hidden={access.loading}
          inert={access.loading}
          style={access.loading ? { display: "none" } : undefined}
        >
          <fieldset disabled={access.loading} className="min-w-0 space-y-4 border-0 p-0">
            <AdminSupportContentBody key={access.userId} ownerId={access.userId!} />
          </fieldset>
        </div>
      )}
    </SupportFrame>
  );
}
function AdminSupportContentBody({ ownerId }: { ownerId: string }) {
  const [kind, setKind] = useState<SupportDocumentKind>("faq");
  const [audience, setAudience] = useState<SupportAudience | "all">("all");
  const [purpose, setPurpose] = useState<SupportPurpose | "all">("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editorKey, setEditorKey] = useState(0);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const discardEditor = useRef<() => boolean>(() => true);
  const [editorPending, setEditorPending] = useState(false);
  const list = useServerFn(listAdminSupportDocumentsFn);
  const get = useServerFn(getAdminSupportDocumentFn);
  const result = useCommunityLoad(
    `support:admin:documents:${ownerId}:${kind}:${page}:${search}:${audience}:${purpose}`,
    true,
    () => list({ data: { kind, query: search, page, audience, purpose } }),
  );
  const detail = useCommunityLoad(
    `support:admin:document:${ownerId}:${selectedId}`,
    !!selectedId,
    () => get({ data: { documentId: selectedId! } }),
    false,
  );
  const selectKind = (value: SupportDocumentKind) => {
    if (value === kind || !discardEditor.current()) return;
    setKind(value);
    setSelectedId(null);
    setPage(1);
    setSearch("");
    setQuery("");
    setEditorKey((x) => x + 1);
  };
  return (
    <>
      <Link to="/admin/support" className="underline">
        고객 문의 관리
      </Link>
      <Link to="/help" className="underline">
        공개 FAQ 보기
      </Link>
      <SupportSettingsEditor ownerId={ownerId} />
      <section className={supportPanel}>
        <h2 className="text-lg font-semibold">문서 목록</h2>
        <label className="block">
          문서 종류
          <select
            data-testid="support-content-kind"
            className={supportInput}
            value={kind}
            disabled={editorPending}
            onChange={(e) => selectKind(e.target.value as SupportDocumentKind)}
          >
            {Object.entries(supportDocumentLabels).map(([value, label]) => (
              <option value={value} key={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <div className="grid gap-3 sm:grid-cols-2">
          <label>
            열람 대상
            <select
              className={supportInput}
              value={audience}
              onChange={(event) => {
                setAudience(event.target.value as SupportAudience | "all");
                setPage(1);
              }}
            >
              <option value="all">전체</option>
              {Object.entries(supportAudienceLabels).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label>
            안내 목적
            <select
              className={supportInput}
              value={purpose}
              onChange={(event) => {
                setPurpose(event.target.value as SupportPurpose | "all");
                setPage(1);
              }}
            >
              <option value="all">전체</option>
              {Object.entries(supportPurposeLabels).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        </div>
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            setSearch(query.trim());
            setPage(1);
          }}
        >
          <label className="min-w-0 flex-1">
            문서 검색
            <input
              className={supportInput}
              value={query}
              maxLength={100}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <Button variant="outline" type="submit">
            검색
          </Button>
        </form>
        <Button
          variant="outline"
          data-testid="support-content-new"
          disabled={editorPending}
          onClick={() => {
            if (!discardEditor.current()) return;
            setSelectedId(null);
            setEditorKey((x) => x + 1);
          }}
        >
          새 {supportDocumentLabels[kind]} 작성
        </Button>
        <SupportLoadState {...result} />
        {result.data && (
          <>
            {result.data.items.length === 0 ? (
              <p>저장된 문서가 없습니다.</p>
            ) : (
              <ul className="divide-y">
                {result.data.items.map((doc) => (
                  <li className="py-3" key={doc.id}>
                    <button
                      type="button"
                      className="font-semibold underline break-words text-left"
                      data-testid="support-admin-document"
                      disabled={editorPending}
                      onClick={() => {
                        if (doc.id !== selectedId && discardEditor.current()) setSelectedId(doc.id);
                      }}
                    >
                      {doc.title}
                    </button>
                    <p className="text-sm">
                      {supportAudienceLabels[doc.audience ?? "public"]} ·{" "}
                      {supportPurposeLabels[doc.purpose ?? "general"]} · 순서 {doc.sortOrder ?? 0} ·{" "}
                      버전 {doc.version} ·{" "}
                      {doc.publishedRevision
                        ? doc.hasUnpublishedChanges
                          ? `게시 중(저장본 ${doc.publishedRevision}) · 새 초안 있음`
                          : "게시 중"
                        : "미게시 초안"}
                    </p>
                  </li>
                ))}
              </ul>
            )}
            <SupportPager {...result.data} onPage={setPage} />
          </>
        )}
      </section>
      <SupportLoadState {...detail} />
      {(!selectedId || detail.data) && (
        <SupportDocumentEditor
          key={`${ownerId}:${selectedId ?? "new"}:${detail.data?.document.revision ?? 0}:${editorKey}`}
          ownerId={ownerId}
          kind={kind}
          detail={selectedId ? detail.data : null}
          discardGuard={discardEditor}
          onPendingChange={setEditorPending}
          onSaved={(id) => {
            setSelectedId(id);
            detail.reload();
            result.reload();
            announceCommunityChange();
          }}
        />
      )}
    </>
  );
}
export function SupportDocumentEditor({
  ownerId,
  kind,
  detail,
  onSaved,
  discardGuard,
  onPendingChange,
}: {
  ownerId: string;
  kind: SupportDocumentKind;
  detail: SupportDocumentDetail | null;
  onSaved: (id: string) => void;
  discardGuard?: { current: () => boolean };
  onPendingChange?: (pending: boolean) => void;
}) {
  const document = detail?.document;
  const [category, setCategory] = useState(
    document?.category ?? (kind === "policy" ? "terms" : "일반"),
  );
  const [title, setTitle] = useState(document?.title ?? "");
  const [body, setBody] = useState(document?.body ?? "");
  const bodyWithAudioLink = body + (body && !body.endsWith("\n") ? "\n" : "") + "/audio-notes";
  const [version, setVersion] = useState(document?.version ?? "");
  const [faqPurpose, setPurpose] = useState<SupportPurpose>(document?.purpose ?? "general");
  const [faqAction, setAction] = useState<SupportAction>(document?.action ?? "none");
  const purpose = kind === "faq" ? faqPurpose : "general";
  const action = kind === "faq" ? faqAction : "none";
  const [sortOrder, setSortOrder] = useState(document?.sortOrder ?? 0);
  const [confirmed, setConfirmed] = useState(false);
  const mutation = useSupportMutation(ownerId);
  const [audienceDraft, setAudienceDraft] = useState<SupportAudienceDraftState>({
    reason: "",
    confirmed: false,
    pending: false,
  });
  const fields = { category, title, body, version, purpose, action, sortOrder };
  const snapshot = JSON.stringify({
    ...fields,
    audienceReason: audienceDraft.reason,
    audienceConfirmed: audienceDraft.confirmed,
  });
  const { clear, confirmDiscard } = useUnsavedChanges(snapshot);
  const busy = mutation.pending || audienceDraft.pending;
  const hasAudienceDraft = !!audienceDraft.reason || audienceDraft.confirmed;
  useEffect(() => {
    const allow = () => !busy && confirmDiscard();
    if (discardGuard) discardGuard.current = allow;
    onPendingChange?.(busy);
    return () => {
      if (discardGuard?.current === allow) discardGuard.current = () => true;
      onPendingChange?.(false);
    };
  }, [busy, discardGuard, onPendingChange, confirmDiscard]);
  const save = useServerFn(saveSupportDocumentFn);
  const publish = useServerFn(publishSupportDocumentFn);
  const dirty =
    !document ||
    title.trim() !== document.title ||
    body.trim() !== document.body ||
    version.trim() !== document.version ||
    category.trim() !== document.category ||
    purpose !== (document.purpose ?? "general") ||
    action !== (document.action ?? "none") ||
    sortOrder !== (document.sortOrder ?? 0);
  const publishSaved = (value: boolean) => {
    if (!document || busy || hasAudienceDraft || dirty) return;
    const data = {
      documentId: document.id,
      expectedRevision: document.revision,
      expectedPublicationRevision: document.publicationRevision,
      publish: value,
      policyConfirmed: confirmed,
    };
    void mutation.run(
      `publish:${document.id}`,
      data,
      (requestId) => publish({ data: { ...data, requestId } }),
      () => {
        setConfirmed(false);
        clear();
        onSaved(document.id);
      },
    );
  };
  return (
    <section className={supportPanel} aria-label="문서 편집">
      <h2 className="text-lg font-semibold">{document ? "문서 편집" : "새 문서 초안"}</h2>
      <p className="text-sm">저장한 초안은 게시하기 전까지 공개 내용에 반영되지 않습니다.</p>
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (busy || hasAudienceDraft) return;
          const data = {
            documentId: document?.id ?? null,
            kind,
            category: category.trim(),
            title: title.trim(),
            body: body.trim(),
            version: version.trim(),
            expectedRevision: document?.revision ?? 0,
            purpose,
            action,
            sortOrder,
          };
          void mutation.run(
            `document:${document?.id ?? kind}`,
            data,
            (requestId) => save({ data: { ...data, requestId } }),
            (saved) => {
              const stored = {
                category: data.category,
                title: data.title,
                body: data.body,
                version: data.version,
                purpose,
                action,
                sortOrder,
              };
              setCategory(stored.category);
              setTitle(stored.title);
              setBody(stored.body);
              setVersion(stored.version);
              clear(JSON.stringify({ ...stored, audienceReason: "", audienceConfirmed: false }));
              onSaved(saved.documentId);
            },
          );
        }}
      >
        <fieldset disabled={busy || hasAudienceDraft} className="space-y-4">
          <label className="block">
            {kind === "policy" ? "정책 종류" : "문서 분류"}
            {kind === "policy" ? (
              <select
                data-testid="support-content-category"
                className={supportInput}
                value={category}
                disabled={!!document || mutation.pending}
                onChange={(e) => setCategory(e.target.value)}
              >
                {Object.entries(supportPolicyLabels).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            ) : (
              <input
                data-testid="support-content-category"
                className={supportInput}
                required
                maxLength={60}
                list={kind === "faq" ? "support-faq-categories" : undefined}
                value={category}
                disabled={!!document || mutation.pending}
                onChange={(e) => setCategory(e.target.value)}
              />
            )}
          </label>
          {kind === "faq" && (
            <datalist id="support-faq-categories">
              <option value={counselorScreeningCategory} />
            </datalist>
          )}
          <div className={kind === "faq" ? "grid gap-3 sm:grid-cols-3" : "grid gap-3"}>
            {kind === "faq" && (
              <>
                <label>
                  안내 목적
                  <select
                    className={supportInput}
                    value={purpose}
                    disabled={mutation.pending}
                    onChange={(event) => setPurpose(event.target.value as SupportPurpose)}
                  >
                    {Object.entries(supportPurposeLabels).map(([key, label]) => (
                      <option key={key} value={key}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  관련 메뉴
                  <select
                    className={supportInput}
                    value={action}
                    disabled={mutation.pending}
                    onChange={(event) => setAction(event.target.value as SupportAction)}
                  >
                    {Object.entries(supportActionLabels).map(([key, label]) => (
                      <option key={key} value={key}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
              </>
            )}
            <label>
              표시 순서
              <input
                className={supportInput}
                type="number"
                min={0}
                max={9999}
                step={1}
                required
                value={sortOrder}
                disabled={mutation.pending}
                onChange={(event) =>
                  setSortOrder(event.target.value === "" ? 0 : Number(event.target.value))
                }
              />
            </label>
          </div>
          <label className="block">
            문서 제목
            <input
              data-testid="support-content-title"
              className={supportInput}
              required
              maxLength={160}
              value={title}
              disabled={mutation.pending}
              onChange={(e) => setTitle(e.target.value)}
            />
          </label>
          <label className="block">
            버전명
            <input
              data-testid="support-content-version"
              className={supportInput}
              required
              maxLength={50}
              value={version}
              disabled={mutation.pending}
              onChange={(e) => setVersion(e.target.value)}
            />
          </label>
          <label className="block">
            문서 본문
            <textarea
              data-testid="support-content-body"
              className={supportInput}
              rows={10}
              required
              maxLength={20000}
              value={body}
              disabled={mutation.pending}
              onChange={(e) => setBody(e.target.value)}
            />
          </label>
          {kind === "notice" && (
            <Button
              type="button"
              variant="outline"
              disabled={
                mutation.pending ||
                bodyWithAudioLink.length > 20000 ||
                body.split("\n").some((line) => line.trim() === "/audio-notes")
              }
              onClick={() => setBody(bodyWithAudioLink)}
            >
              다시듣기 링크 넣기
            </Button>
          )}
          <Button
            type="submit"
            data-testid="support-content-save"
            disabled={
              mutation.pending ||
              !dirty ||
              !title.trim() ||
              !body.trim() ||
              !version.trim() ||
              !category.trim()
            }
          >
            {mutation.pending ? "처리 중…" : "초안 저장"}
          </Button>
        </fieldset>
      </form>
      {hasAudienceDraft && (
        <p className="text-sm">열람 대상 변경을 먼저 마치거나 입력을 지워 주세요.</p>
      )}
      <details className="rounded-md border p-3" data-testid="support-content-preview">
        <summary className="cursor-pointer font-medium">미리보기</summary>
        <h3 className="mt-3 break-words font-semibold">{title || "제목 없음"}</h3>
        <p className="whitespace-pre-wrap break-words">
          {kind === "notice" && body ? <NoticeBody body={body} /> : body || "본문 없음"}
        </p>
        <p className="text-sm">
          {kind === "faq" && <>{supportPurposeLabels[purpose]} · </>}
          순서 {sortOrder}
          {kind === "faq" && <> · {supportActionLabels[action]}</>}
        </p>
      </details>
      <SupportFeedback {...mutation} />
      {document && (
        <div className="space-y-3 border-t pt-4">
          <p data-testid="support-content-publication">
            저장본 {document.revision} ·{" "}
            {document.publishedRevision
              ? `현재 게시 저장본 ${document.publishedRevision} · ${supportDate(document.publishedAt)}`
              : "미게시"}
          </p>
          {dirty && <p>수정한 내용을 먼저 초안으로 저장한 뒤 게시해 주세요.</p>}
          {document.publishedRevision != null && document.kind !== "faq" && (
            <Link
              to={document.kind === "policy" ? "/policies" : "/notices"}
              search={{ open: document.id }}
              className="inline-block py-2 underline"
              target="_blank"
              rel="noopener noreferrer"
            >
              게시 문서 보기 (새 창)
            </Link>
          )}
          {kind === "policy" && (
            <label className="flex gap-2 items-start">
              <input
                type="checkbox"
                data-testid="support-policy-confirm"
                checked={confirmed}
                onChange={(e) => setConfirmed(e.target.checked)}
                disabled={mutation.pending || dirty}
              />
              <span>정책의 내용·버전·공개 범위를 검토했으며 이 저장본의 게시를 확인합니다.</span>
            </label>
          )}
          <div className="flex flex-wrap gap-3">
            <Button
              data-testid="support-content-publish"
              disabled={
                busy ||
                hasAudienceDraft ||
                dirty ||
                (kind === "policy" && !confirmed) ||
                !document.hasUnpublishedChanges
              }
              onClick={() => publishSaved(true)}
            >
              저장본 게시
            </Button>
            <Button
              data-testid="support-content-unpublish"
              variant="outline"
              disabled={busy || hasAudienceDraft || dirty || !document.publishedRevision}
              onClick={() => publishSaved(false)}
            >
              미게시로 전환
            </Button>
          </div>
        </div>
      )}
      {detail && (
        <details className="border-t pt-4">
          <summary className="cursor-pointer">보존된 버전 이력 ({detail.history.length})</summary>
          <div className="space-y-3 mt-3">
            {detail.history.map((old) => (
              <details key={old.revision} className="rounded-md border p-3">
                <summary>
                  저장본 {old.revision} · 버전 {old.version} · {supportDate(old.recordedAt)}
                </summary>
                <p className="font-semibold mt-2 break-words">{old.title}</p>
                <p className="whitespace-pre-wrap break-words mt-2">{old.body}</p>
              </details>
            ))}
          </div>
        </details>
      )}
      {document && kind === "faq" && (
        <SupportAudienceEditor
          key={`${document.id}:${document.publicationRevision}`}
          document={document}
          ownerId={ownerId}
          dirty={dirty || mutation.pending}
          onDraftStateChange={setAudienceDraft}
          onSaved={(id) => {
            clear(JSON.stringify({ ...fields, audienceReason: "", audienceConfirmed: false }));
            onSaved(id);
          }}
        />
      )}
    </section>
  );
}
export function SupportSettingsEditor({ ownerId }: { ownerId: string }) {
  const get = useServerFn(getSupportSettingsFn);
  const settings = useCommunityLoad(`support:admin:settings:${ownerId}`, true, () => get(), false);
  return (
    <section className={supportPanel}>
      <h2 className="text-lg font-semibold">운영 안내 설정</h2>
      <PublicSupportHours label="고객 화면의 운영시간 확인" />
      <SupportLoadState {...settings} />
      {settings.data && (
        <SettingsForm
          key={`${ownerId}:${settings.data.revision}`}
          ownerId={ownerId}
          settings={settings.data}
          onSaved={() => {
            settings.reload();
            announceCommunityChange();
          }}
        />
      )}
    </section>
  );
}
function SettingsForm({
  ownerId,
  settings,
  onSaved,
}: {
  ownerId: string;
  settings: SupportSettings;
  onSaved: () => void;
}) {
  const [hours, setHours] = useState(settings.hours ?? "");
  const [timezone, setTimezone] = useState(settings.timezone);
  const [introduction, setIntroduction] = useState(settings.introduction ?? "");
  const mutation = useSupportMutation(ownerId);
  const save = useServerFn(saveSupportSettingsFn);
  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        const data = {
          hours: hours.trim() || null,
          timezone: timezone.trim(),
          introduction: introduction.trim() || null,
          expectedRevision: settings.revision,
        };
        void mutation.run(
          "settings",
          data,
          (requestId) => save({ data: { ...data, requestId } }),
          onSaved,
        );
      }}
    >
      <label className="block">
        운영시간 안내
        <textarea
          data-testid="support-hours"
          className={supportInput}
          maxLength={2000}
          rows={3}
          value={hours}
          disabled={mutation.pending}
          onChange={(e) => setHours(e.target.value)}
        />
      </label>
      <p className="text-sm">
        비워 두면 운영시간 미설정으로 안내합니다. 실제 운영 가능한 시간만 입력해 주세요.
      </p>
      <label className="block">
        기준 시간대
        <input
          className={supportInput}
          required
          maxLength={100}
          value={timezone}
          disabled={mutation.pending}
          onChange={(e) => setTimezone(e.target.value)}
        />
      </label>
      <label className="block">
        고객센터 소개
        <textarea
          className={supportInput}
          maxLength={2000}
          rows={3}
          value={introduction}
          disabled={mutation.pending}
          onChange={(e) => setIntroduction(e.target.value)}
        />
      </label>
      <SupportFeedback {...mutation} />
      <Button
        type="submit"
        data-testid="support-hours-save"
        disabled={mutation.pending || !timezone.trim()}
      >
        운영 안내 저장
      </Button>
    </form>
  );
}
