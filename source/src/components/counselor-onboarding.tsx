import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useAuth } from "@/lib/auth";
import { useAdminAccess } from "@/hooks/use-admin-access";
import { useCommunityLoad } from "@/lib/use-community-load";
import { useSupportMutation } from "@/lib/support-client";
import { useUnsavedChanges } from "@/lib/use-unsaved-changes";
import { Button } from "@/components/ui/button";
import { SiteHeader } from "@/components/site-header";
import { SiteFooter } from "@/components/site-footer";
import { OnboardingConsents } from "./onboarding-consents";
import {
  SupportFeedback,
  AuthConnectionRetry,
  AdminVerificationRetry,
  SupportLoadState,
  SupportPager,
  supportInput,
  supportPanel,
} from "@/components/support-ui";
import { supportDate } from "@/lib/support-format";
import {
  onboardingAddressFields,
  onboardingAddressLimit,
  onboardingAddressSchema,
} from "@/lib/onboarding.validation";
import {
  getOnboardingFn,
  saveOnboardingFn,
  submitOnboardingFn,
  withdrawOnboardingFn,
  listOnboardingFn,
  reviewOnboardingFn,
  approveOnboardingFn,
} from "@/lib/onboarding.functions";
import {
  emptyOnboardingDraft,
  onboardingLabels,
  type OnboardingDraft,
  type OnboardingDetail,
  type OnboardingStatus,
} from "@/lib/onboarding.types";

function OnboardingFrame({ title, children }: { title: string; children: ReactNode }) {
  return (
    <>
      <SiteHeader />
      <main className="container mx-auto max-w-4xl px-4 py-8 space-y-6">
        <h1 className="text-2xl font-bold">{title}</h1>
        <nav className="flex flex-wrap gap-4 underline" aria-label="입점 안내 메뉴">
          <Link to="/mypage">마이페이지</Link>
          <Link to="/support" search={{ topic: "onboarding" }}>
            입점 문의
          </Link>
          <Link to="/help" search={{ purpose: "onboarding" }}>
            입점 자주 묻는 질문
          </Link>
        </nav>
        {children}
      </main>
      <SiteFooter />
    </>
  );
}
function OnboardingBoundary() {
  return (
    <details className="rounded-md border p-3 space-y-2 text-sm" data-testid="onboarding-boundary">
      <summary className="cursor-pointer font-medium">입점 신청 절차와 입력 안내</summary>
      <ol className="list-decimal space-y-2 pl-6">
        <li>
          로그인 후 공개 소개와 심사용 연락처를 작성하고 임시저장합니다. 임시저장한 신청은 다시 열어
          수정할 수 있습니다.
        </li>
        <li>
          저장한 내용을 확인하고 신청서를 제출합니다. 이 화면에서 접수 상태와 심사 이력을 확인할 수
          있습니다.
        </li>
        <li>보완 요청을 받으면 심사 메모를 확인한 뒤 신청서를 고쳐서 저장하고 다시 제출합니다.</li>
        <li>
          승인되면 비공개 상담사 프로필이 계정에 연결됩니다. 공개 처리가 끝나면 예약 접수를 준비할
          수 있습니다.
        </li>
      </ol>
      <p>
        연락처와 주소, 경력은 심사에만 사용해요. 공개 소개에는 연락처·주소·신분증·계좌·비밀번호를
        넣지 마세요.
      </p>
    </details>
  );
}
export function CounselorApplyPage() {
  const { user, loading, error } = useAuth();
  return (
    <OnboardingFrame title="상담사 입점 신청">
      <OnboardingBoundary />
      {loading ? (
        <p role="status">로그인 확인 중입니다.</p>
      ) : error ? (
        <AuthConnectionRetry message={error} />
      ) : user ? (
        <ApplicantWorkspace key={user.id} ownerId={user.id} />
      ) : (
        <div className={supportPanel}>
          <p>신청서를 저장하거나 내 심사 상태를 확인하려면 로그인해 주세요.</p>
          <OnboardingConsents />
          <Button asChild>
            <Link to="/login" search={{ redirectTo: "/counselor-apply" }}>
              로그인
            </Link>
          </Button>
        </div>
      )}
    </OnboardingFrame>
  );
}
function ApplicantWorkspace({ ownerId }: { ownerId: string }) {
  const get = useServerFn(getOnboardingFn);
  const [notice, setNotice] = useState<string | null>(null);
  const state = useCommunityLoad(
    `onboarding:mine:${ownerId}`,
    true,
    () => get({ data: { expectedActorId: ownerId } }),
    false,
  );
  const refreshLatest = () => {
    if (window.confirm("저장하지 않은 입력을 버리고 최신 신청 상태를 불러올까요?")) {
      setNotice(null);
      state.reload();
    }
  };
  return (
    <>
      {notice && (state.loading || state.error) && <p role="status">{notice}</p>}
      <SupportLoadState {...state} loginReturn="/counselor-apply" reauthenticate />
      {state.data && (
        <>
          {state.data.existingCounselors.length > 0 && (
            <div className={supportPanel}>
              <p>현재 계정에 연결된 상담사 프로필이 있습니다.</p>
              <ul>
                {state.data.existingCounselors.map((item) => (
                  <li key={item.id}>
                    {item.name} · {item.active ? "공개 중" : "공개 대기"}
                  </li>
                ))}
              </ul>
              <Button asChild variant="outline">
                <Link to="/counselor-profile">소개 관리</Link>
              </Button>
            </div>
          )}
          {state.data.application && <ApplicationStatus detail={state.data} />}
          <OnboardingConsents
            applicant={
              state.data.application
                ? { applicationId: state.data.application.id, expectedActorId: ownerId }
                : undefined
            }
          />
          {state.data.existingCounselors.length === 0 ? (
            <ApplicationEditor
              key={`${ownerId}:${state.data.application?.id ?? "new"}:${state.data.application?.revision ?? 0}`}
              ownerId={ownerId}
              detail={state.data}
              reload={(message) => {
                setNotice(message);
                state.reload();
              }}
              refreshLatest={refreshLatest}
            />
          ) : (
            <Button variant="outline" onClick={refreshLatest}>
              최신 내용 불러오기
            </Button>
          )}
        </>
      )}
    </>
  );
}
export function ApplicationStatus({ detail }: { detail: OnboardingDetail }) {
  const application = detail.application;
  if (!application) return null;
  return (
    <section className={supportPanel} aria-label="입점 신청 상태">
      <h2 className="text-lg font-semibold">현재 신청 상태</h2>
      <p data-testid="onboarding-status" className="font-semibold">
        {application.status === "approved" && application.profileActive
          ? "승인 · 프로필 공개 중"
          : onboardingLabels[application.status]}
      </p>
      <p>마지막 변경 {supportDate(application.updatedAt)}</p>
      {application.counselorId && (
        <p data-testid="onboarding-approved-profile">
          신청 계정에 상담사 프로필을 연결했습니다.{" "}
          {application.profileActive
            ? "프로필이 공개되어 있습니다."
            : "아직 공개하지 않았으며 예약을 받지 않습니다."}
        </p>
      )}
      <ol aria-label="입점 심사 이력" className="space-y-3">
        {detail.events.map((event) => (
          <li key={event.id} className="rounded-md border p-3" data-testid="onboarding-event">
            <p>
              {event.actorRole === "admin" ? "관리자" : "신청자"} ·{" "}
              {onboardingLabels[event.nextStatus]} · {supportDate(event.createdAt)}
            </p>
            {event.note && <p className="whitespace-pre-wrap break-words">{event.note}</p>}
          </li>
        ))}
      </ol>
    </section>
  );
}
const fieldLabels = {
  publicName: "공개 활동명",
  publicTitle: "공개 소개 제목",
  publicIntroduction: "공개 소개 본문",
  contactName: "심사용 담당자 이름",
  contactEmail: "심사용 이메일",
  contactPhone: "심사용 전화번호",
  experience: "심사용 경력·경험 설명",
  address: "주소",
  addressDetail: "상세주소",
} as const;
const fieldLimits = {
  publicName: 80,
  publicTitle: 120,
  publicIntroduction: 6000,
  contactName: 80,
  contactEmail: 254,
  contactPhone: 30,
  experience: 4000,
};
function missingSubmissionFields(draft: OnboardingDraft) {
  const required: { key: keyof typeof fieldLimits; label: string }[] = (
    ["publicName", "publicTitle", "publicIntroduction", "contactName"] as const
  )
    .filter((key) => !draft[key].trim())
    .map((key) => ({ key, label: fieldLabels[key] }));
  if (!draft.contactEmail.trim() && !draft.contactPhone.trim())
    required.push({ key: "contactEmail", label: "심사용 이메일 또는 전화번호" });
  return required;
}
export function ApplicationEditor({
  ownerId,
  detail,
  reload,
  refreshLatest,
}: {
  ownerId: string;
  detail: OnboardingDetail;
  reload: (message: string) => void;
  refreshLatest?: () => void;
}) {
  const save = useServerFn(saveOnboardingFn);
  const submit = useServerFn(submitOnboardingFn);
  const withdraw = useServerFn(withdrawOnboardingFn);
  const mutation = useSupportMutation(ownerId);
  const application = detail.application;
  const original = application?.draft ?? emptyOnboardingDraft;
  const [draft, setDraft] = useState<OnboardingDraft>(original);
  const [confirmed, setConfirmed] = useState(false);
  const [addressError, setAddressError] = useState<(typeof onboardingAddressFields)[number] | null>(
    null,
  );
  const editable =
    !application ||
    ["draft", "needs_information", "rejected", "withdrawn"].includes(application.status);
  const missing = missingSubmissionFields(draft);
  // Old drafts may omit the office answer. A cleared answer and an absent
  // answer both mean unanswered; false is a different, explicit answer.
  const dirty =
    (original.hasConsultationOffice ?? null) !== (draft.hasConsultationOffice ?? null) ||
    (Object.keys(fieldLabels) as (keyof typeof fieldLabels)[]).some(
      (key) => (original[key] ?? "") !== (draft[key] ?? ""),
    );
  useUnsavedChanges(ownerId, { dirty, pending: mutation.pending, clearOnDiscard: false });
  const field = (key: keyof typeof fieldLimits, multiline = false) => (
    <label key={key} className="block space-y-2">
      <span>{fieldLabels[key]}</span>
      {multiline ? (
        <textarea
          id={`onboarding-${key}`}
          data-testid={`onboarding-${key}`}
          className={supportInput}
          rows={4}
          maxLength={fieldLimits[key]}
          value={draft[key]}
          onChange={(event) => setDraft({ ...draft, [key]: event.target.value })}
        />
      ) : (
        <input
          id={`onboarding-${key}`}
          data-testid={`onboarding-${key}`}
          className={supportInput}
          type={key === "contactEmail" ? "email" : key === "contactPhone" ? "tel" : "text"}
          maxLength={fieldLimits[key]}
          value={draft[key]}
          onChange={(event) => setDraft({ ...draft, [key]: event.target.value })}
        />
      )}
    </label>
  );
  return (
    <section className="space-y-4" aria-label="입점 신청서">
      <form
        className={supportPanel}
        onSubmit={(event) => {
          event.preventDefault();
          if (!editable || mutation.pending) return;
          const invalidAddress = onboardingAddressFields.find(
            (key) => !onboardingAddressSchema.safeParse(draft[key]).success,
          );
          if (invalidAddress) {
            setAddressError(invalidAddress);
            const input = event.currentTarget.elements.namedItem(invalidAddress);
            if (input instanceof HTMLTextAreaElement) input.focus();
            return;
          }
          setAddressError(null);
          const payload = { draft, expectedRevision: application?.revision ?? 0 };
          void mutation.run(
            "onboarding-draft",
            payload,
            (requestId) => save({ data: { ...payload, requestId, expectedActorId: ownerId } }),
            () => reload("임시저장했습니다."),
          );
        }}
      >
        <h2 className="text-lg font-semibold">신청서 작성</h2>
        <p>분야: 타로 · 제공 방식: 예약 상담</p>
        <fieldset className="space-y-4" disabled={!editable || mutation.pending}>
          <legend className="font-semibold mb-3">공개 프로필에 사용할 정보</legend>
          {field("publicName")}
          {field("publicTitle")}
          {field("publicIntroduction", true)}
        </fieldset>
        <fieldset className="space-y-4" disabled={!editable || mutation.pending}>
          <legend className="font-semibold mb-3">심사용 비공개 정보</legend>
          <p className="text-sm text-muted-foreground">
            연락처는 이메일 또는 전화번호 중 하나 이상 입력합니다. 본인이 공개 소개에 연락처를
            넣으면 공개 정보가 되므로 포함하지 마세요.
          </p>
          {field("contactName")}
          {field("contactEmail")}
          {field("contactPhone")}
          {onboardingAddressFields.map((key) => (
            <label key={key} className="block min-w-0 space-y-2">
              <span>{fieldLabels[key]}</span>
              <textarea
                name={key}
                data-testid={`onboarding-${key}`}
                rows={2}
                className={supportInput}
                value={draft[key] ?? ""}
                aria-invalid={addressError === key || undefined}
                aria-describedby={addressError === key ? "onboarding-address-error" : undefined}
                onChange={(event) => {
                  setDraft({ ...draft, [key]: event.target.value || null });
                  if (addressError === key) setAddressError(null);
                }}
              />
              {addressError === key && (
                <span
                  id="onboarding-address-error"
                  role="alert"
                  className="block text-sm text-destructive"
                >
                  {fieldLabels[key]}는 제어 문자 없이 한 줄, {onboardingAddressLimit}자 이내로
                  입력해 주세요.
                </span>
              )}
            </label>
          ))}
          {field("experience", true)}
          <fieldset className="min-w-0 space-y-2">
            <legend className="font-medium">방문 상담 사무실</legend>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              {([true, false] as const).map((answer) => (
                <label key={String(answer)} className="inline-flex min-h-11 items-center gap-2">
                  <input
                    type="radio"
                    name="consultation-office"
                    checked={draft.hasConsultationOffice === answer}
                    onChange={() =>
                      setDraft((current) => ({ ...current, hasConsultationOffice: answer }))
                    }
                  />
                  {answer ? "있음" : "없음"}
                </label>
              ))}
              {draft.hasConsultationOffice == null ? (
                <span className="text-sm text-muted-foreground">미응답</span>
              ) : (
                <button
                  type="button"
                  className="min-h-11 text-sm underline"
                  onClick={() =>
                    setDraft((current) => ({ ...current, hasConsultationOffice: null }))
                  }
                >
                  선택 해제
                </button>
              )}
            </div>
          </fieldset>
        </fieldset>
        <SupportFeedback {...mutation} />
        {editable ? (
          <Button data-testid="onboarding-save" disabled={mutation.pending}>
            임시저장
          </Button>
        ) : (
          <p>
            {application?.status === "approved"
              ? "승인된 제출본입니다."
              : "심사 중인 제출본입니다. 보완 요청이나 신청 철회 후 다시 작성할 수 있습니다."}
          </p>
        )}
      </form>
      {application?.status === "draft" && (
        <div className={supportPanel}>
          <p>저장한 내용으로 심사를 신청해요. 제출 전에 연락처와 소개를 확인해 주세요.</p>
          {missing.length > 0 && (
            <div className="space-y-1">
              <h3 className="font-semibold">제출 전 입력할 항목</h3>
              <ul className="flex flex-wrap gap-x-4 gap-y-1">
                {missing.map(({ key, label }) => (
                  <li key={key}>
                    <button
                      type="button"
                      className="min-h-10 underline"
                      onClick={() => document.getElementById("onboarding-" + key)?.focus()}
                    >
                      {label} 입력
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <label className="flex items-start gap-2">
            <input
              data-testid="onboarding-submit-confirm"
              type="checkbox"
              className="mt-1"
              checked={confirmed}
              disabled={mutation.pending}
              onChange={(event) => setConfirmed(event.target.checked)}
            />
            <span>
              연락처는 심사용 비공개 정보이며, 공개 프로필과 구분하여 제출함을 확인했습니다.
            </span>
          </label>
          <Button
            data-testid="onboarding-submit"
            disabled={dirty || !confirmed || mutation.pending || missing.length > 0}
            onClick={() => {
              const payload = {
                applicationId: application.id,
                expectedRevision: application.revision,
                confirmed: true as const,
              };
              void mutation.run(
                "onboarding-submit",
                payload,
                (requestId) =>
                  submit({ data: { ...payload, requestId, expectedActorId: ownerId } }),
                () => reload("신청서를 제출했습니다."),
              );
            }}
          >
            신청서 제출
          </Button>
          {dirty && (
            <p className="text-sm">
              아직 저장하지 않은 변경이 있습니다. 임시저장 후 제출해 주세요.
            </p>
          )}
        </div>
      )}
      {application && !["approved", "withdrawn"].includes(application.status) && (
        <Button
          data-testid="onboarding-withdraw"
          variant="outline"
          disabled={mutation.pending}
          onClick={() => {
            if (!window.confirm("입점 신청을 철회할까요? 이전 심사 이력과 저장본은 보존됩니다."))
              return;
            const payload = {
              applicationId: application.id,
              expectedRevision: application.revision,
            };
            void mutation.run(
              "onboarding-withdraw",
              payload,
              (requestId) =>
                withdraw({ data: { ...payload, requestId, expectedActorId: ownerId } }),
              () => reload("신청을 철회했습니다."),
            );
          }}
        >
          입점 신청 철회
        </Button>
      )}
      {refreshLatest && (
        <Button variant="outline" disabled={mutation.pending} onClick={refreshLatest}>
          최신 내용 불러오기
        </Button>
      )}
    </section>
  );
}
export function AdminOnboardingPage() {
  const access = useAdminAccess();
  const verifiedOwner = useRef<string | null>(null);
  if (verifiedOwner.current !== access.userId || (!access.loading && !access.isAdmin))
    verifiedOwner.current = null;
  if (!access.loading && access.isAdmin) verifiedOwner.current = access.userId;
  return (
    <OnboardingFrame title="상담사 입점 심사">
      <OnboardingBoundary />
      {access.loading && <p role="status">권한 확인 중입니다.</p>}
      {!access.loading &&
        !access.isAdmin &&
        (access.connectionError ? (
          <AuthConnectionRetry message={access.connectionError} />
        ) : access.verificationFailed ? (
          <AdminVerificationRetry onRetry={access.reload} />
        ) : (
          <p role="alert">관리자만 입점 신청을 심사할 수 있습니다.</p>
        ))}
      {access.userId && verifiedOwner.current === access.userId && (
        <div
          hidden={access.loading}
          inert={access.loading}
          style={access.loading ? { display: "none" } : undefined}
        >
          <fieldset disabled={access.loading} className="min-w-0 space-y-4">
            <a className="text-sm underline" href="/admin/publication">
              공개 관리
            </a>
            <AdminOnboardingWorkspace key={access.userId} ownerId={access.userId} />
          </fieldset>
        </div>
      )}
    </OnboardingFrame>
  );
}
function AdminOnboardingWorkspace({ ownerId }: { ownerId: string }) {
  const list = useServerFn(listOnboardingFn);
  const [status, setStatus] = useState<OnboardingStatus | "all">("all");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string | null>(null);
  const mayLeave = useRef<(() => boolean) | null>(null);
  const openedFrom = useRef<HTMLButtonElement>(null);
  const listTitle = useRef<HTMLHeadingElement>(null);
  const state = useCommunityLoad(
    `onboarding:admin:${ownerId}:${status}:${query}:${page}`,
    true,
    () => list({ data: { status, query, page } }),
    false,
  );
  return (
    <>
      <section className={supportPanel}>
        <h2 ref={listTitle} tabIndex={-1} className="text-lg font-semibold">
          제출된 신청 목록
        </h2>
        <p className="text-sm text-muted-foreground">
          한 번도 제출하지 않은 초안은 심사 목록에 나타나지 않습니다.
        </p>
        <div className="grid sm:grid-cols-2 gap-3">
          <label>
            신청 상태
            <select
              data-testid="onboarding-admin-filter"
              className={supportInput}
              value={status}
              onChange={(event) => {
                setStatus(event.target.value as typeof status);
                setPage(1);
              }}
            >
              <option value="all">전체</option>
              {Object.entries(onboardingLabels).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label>
            제출된 공개 활동명 검색
            <input
              data-testid="onboarding-admin-query"
              className={supportInput}
              maxLength={80}
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setPage(1);
              }}
            />
          </label>
        </div>
        <Button variant="outline" onClick={state.reload}>
          신청 목록 새로고침
        </Button>
        <SupportLoadState {...state} />
        {state.data && (
          <>
            <ul className="space-y-3">
              {state.data.items.map((application) => (
                <li
                  key={application.id}
                  className="rounded-md border p-3 space-y-2"
                  data-testid="onboarding-admin-row"
                >
                  <p id={"review-name-" + application.id} className="font-semibold">
                    {application.publicName || "활동명 미입력"}
                  </p>
                  <p>
                    {onboardingLabels[application.status]} · {supportDate(application.updatedAt)}
                  </p>
                  <Button
                    data-testid="onboarding-admin-open"
                    variant="outline"
                    aria-expanded={selected === application.id}
                    aria-controls={
                      selected === application.id ? "onboarding-review-detail" : undefined
                    }
                    aria-describedby={"review-name-" + application.id}
                    onClick={(event) => {
                      if (application.id !== selected && mayLeave.current?.() !== false) {
                        openedFrom.current = event.currentTarget;
                        setSelected(application.id);
                      }
                    }}
                  >
                    심사 상세 열기
                  </Button>
                </li>
              ))}
            </ul>
            {state.data.total === 0 && <p>이 조건에 해당하는 제출된 신청이 없습니다.</p>}
            <SupportPager
              page={page}
              total={state.data.total}
              size={state.data.size}
              onPage={setPage}
            />
          </>
        )}
      </section>
      {selected && (
        <AdminApplicationDetail
          key={`${ownerId}:${selected}`}
          ownerId={ownerId}
          id={selected}
          onChanged={state.reload}
          mayLeave={mayLeave}
          onClose={() => {
            if (mayLeave.current?.() === false) return;
            setSelected(null);
            (openedFrom.current?.isConnected ? openedFrom.current : listTitle.current)?.focus();
          }}
        />
      )}
    </>
  );
}
function AdminApplicationDetail({
  ownerId,
  id,
  onChanged,
  mayLeave,
  onClose,
}: {
  ownerId: string;
  id: string;
  onChanged: () => void;
  onClose: () => void;
  mayLeave: RefObject<(() => boolean) | null>;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    heading.current?.focus();
  }, []);
  const get = useServerFn(getOnboardingFn);
  const state = useCommunityLoad(
    `onboarding:review:${ownerId}:${id}`,
    true,
    () => get({ data: { applicationId: id, expectedActorId: ownerId } }),
    false,
  );
  return (
    <section
      id="onboarding-review-detail"
      className="space-y-4"
      aria-label="입점 심사 상세"
      data-testid="onboarding-admin-detail"
    >
      <h2 className="text-lg font-semibold" tabIndex={-1} ref={heading}>
        입점 심사 상세
      </h2>
      <Button variant="outline" onClick={onClose}>
        목록으로 돌아가기
      </Button>
      <SupportLoadState {...state} />
      <Button
        variant="outline"
        onClick={() => {
          if (mayLeave.current?.() !== false) state.reload();
        }}
      >
        심사 상세 새로고침
      </Button>
      {state.data?.application && (
        <>
          <ApplicationStatus detail={state.data} />
          <div className={supportPanel}>
            <h3 className="text-lg font-semibold">마지막 제출본</h3>
            <p className="text-sm text-muted-foreground">
              신청자가 수정 중인 미제출 초안은 표시하지 않습니다. 심사는 아래 제출본을 기준으로
              합니다.
            </p>
            <dl className="space-y-3">
              {Object.entries(fieldLabels).map(([key, label]) => (
                <div key={key}>
                  <dt className="font-semibold">{label}</dt>
                  <dd
                    className="whitespace-pre-wrap break-words"
                    data-testid={`onboarding-submitted-${key}`}
                  >
                    {state.data?.application?.submittedSnapshot?.[
                      key as keyof typeof fieldLabels
                    ] || "미입력"}
                  </dd>
                </div>
              ))}
              <div>
                <dt className="font-semibold">방문 상담 사무실</dt>
                <dd data-testid="onboarding-submitted-hasConsultationOffice">
                  {state.data.application.submittedSnapshot?.hasConsultationOffice === true
                    ? "있음"
                    : state.data.application.submittedSnapshot?.hasConsultationOffice === false
                      ? "없음"
                      : "미응답"}
                </dd>
              </div>
            </dl>
          </div>
          <AdminApplicationActions
            mayLeave={mayLeave}
            key={`${id}:${state.data.application.revision}`}
            ownerId={ownerId}
            detail={state.data}
            done={() => {
              state.reload();
              onChanged();
            }}
          />
        </>
      )}
    </section>
  );
}
function AdminApplicationActions({
  ownerId,
  detail,
  done,
  mayLeave,
}: {
  ownerId: string;
  detail: OnboardingDetail;
  done: () => void;
  mayLeave: RefObject<(() => boolean) | null>;
}) {
  const review = useServerFn(reviewOnboardingFn);
  const approve = useServerFn(approveOnboardingFn);
  const mutation = useSupportMutation(ownerId);
  const [status, setStatus] = useState<"under_review" | "needs_information" | "rejected">(
    "under_review",
  );
  const [note, setNote] = useState("");
  const [price, setPrice] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const application = detail.application;
  const lastInput = useRef<HTMLElement | null>(null);
  const guard = useUnsavedChanges(JSON.stringify([status, note, price, confirmed]), {
    pending: mutation.pending,
    clearOnDiscard: false,
    onBlocked: () => lastInput.current?.focus(),
  });
  const { confirmDiscard } = guard;
  useLayoutEffect(() => {
    mayLeave.current = () => {
      if (confirmDiscard()) return true;
      lastInput.current?.focus();
      return false;
    };
    return () => {
      mayLeave.current = null;
    };
  }, [mayLeave, confirmDiscard]);
  const saved = () => {
    guard.clear();
    done();
  };
  if (
    !application ||
    !["submitted", "under_review", "needs_information"].includes(application.status)
  )
    return null;
  const canApprove = ["submitted", "under_review"].includes(application.status);
  return (
    <section
      className={supportPanel}
      aria-label="입점 심사 처리"
      onFocusCapture={(event) => {
        if (event.target.matches("textarea,input,select")) lastInput.current = event.target;
      }}
    >
      <h3 className="text-lg font-semibold">심사 결과 기록</h3>
      <label className="block">
        신청자에게 공개할 검토 안내
        <textarea
          data-testid="onboarding-review-note"
          className={supportInput}
          rows={3}
          maxLength={2000}
          value={note}
          disabled={mutation.pending}
          onChange={(event) => setNote(event.target.value)}
        />
      </label>
      <label className="block">
        검토 상태
        <select
          data-testid="onboarding-review-status"
          className={supportInput}
          value={status}
          disabled={mutation.pending}
          onChange={(event) => setStatus(event.target.value as typeof status)}
        >
          {(["under_review", "needs_information", "rejected"] as const).map((item) => (
            <option key={item} value={item}>
              {onboardingLabels[item]}
            </option>
          ))}
        </select>
      </label>
      <Button
        data-testid="onboarding-review-save"
        variant="outline"
        disabled={mutation.pending || !note.trim()}
        onClick={() => {
          const payload = {
            applicationId: application.id,
            expectedRevision: application.revision,
            status,
            note: note.trim(),
          };
          void mutation.run(
            "onboarding-review",
            payload,
            (requestId) => review({ data: { ...payload, requestId, expectedActorId: ownerId } }),
            saved,
          );
        }}
      >
        검토 상태 저장
      </Button>
      {canApprove && (
        <div className="border-t pt-4 space-y-4">
          <h4 className="font-semibold">입점 승인</h4>
          <p className="text-sm">
            신청자 계정에 새 프로필을 연결해요. 승인 후에도 프로필은 공개되지 않아요.
          </p>
          <label className="block">
            새 프로필의 30분 표시 금액 (원)
            <input
              data-testid="onboarding-approve-price"
              className={supportInput}
              inputMode="numeric"
              type="number"
              min={1}
              max={100000000}
              step={1}
              value={price}
              disabled={mutation.pending}
              onChange={(event) => setPrice(event.target.value)}
            />
          </label>
          <label className="flex items-start gap-2">
            <input
              data-testid="onboarding-approve-confirm"
              type="checkbox"
              className="mt-1"
              checked={confirmed}
              disabled={mutation.pending}
              onChange={(event) => setConfirmed(event.target.checked)}
            />
            <span>
              공개 활동명·제목·소개와 금액을 검토했으며, 이 신청 계정에 비공개 프로필을 연결함을
              확인했습니다.
            </span>
          </label>
          <Button
            data-testid="onboarding-approve"
            disabled={
              mutation.pending ||
              !confirmed ||
              !note.trim() ||
              !/^\d+$/.test(price) ||
              Number(price) < 1 ||
              Number(price) > 100000000
            }
            onClick={() => {
              const payload = {
                applicationId: application.id,
                expectedRevision: application.revision,
                price30min: Number(price),
                confirmedProfile: true as const,
                note: note.trim(),
              };
              void mutation.run(
                "onboarding-approve",
                payload,
                (requestId) =>
                  approve({ data: { ...payload, requestId, expectedActorId: ownerId } }),
                saved,
              );
            }}
          >
            입점 승인
          </Button>
        </div>
      )}
      <SupportFeedback {...mutation} />
    </section>
  );
}
