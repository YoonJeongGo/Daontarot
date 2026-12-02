import { useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useAuth } from "@/lib/auth";
import { useAdminAccess } from "@/hooks/use-admin-access";
import { useCommunityLoad } from "@/lib/use-community-load";
import { useSupportMutation } from "@/lib/support-client";
import { Button } from "@/components/ui/button";
import { SiteHeader } from "@/components/site-header";
import { SiteFooter } from "@/components/site-footer";
import {
  AuthConnectionRetry,
  AdminVerificationRetry,
  SupportFeedback,
  SupportLoadState,
  SupportPager,
  supportInput,
  supportPanel,
} from "@/components/support-ui";
import { supportDate } from "@/lib/support-format";
import {
  withdrawalLabels,
  type MemberPreferences,
  type WithdrawalDetail,
  type WithdrawalStatus,
} from "@/lib/member-settings.types";
import {
  getMemberPreferencesFn,
  saveMemberPreferencesFn,
  listWithdrawalsFn,
  listAdminWithdrawalsFn,
  getWithdrawalFn,
  requestWithdrawalFn,
  updateWithdrawalFn,
  reviewWithdrawalFn,
  getSocialConnectionsFn,
} from "@/lib/member-settings.functions";

function AccountFrame({ title, children }: { title: string; children: ReactNode }) {
  return (
    <>
      <SiteHeader />
      <main className="container mx-auto max-w-4xl px-4 py-8 space-y-6">
        <h1 className="text-2xl font-bold">{title}</h1>
        <nav aria-label="계정 관리 메뉴" className="flex flex-wrap gap-4 underline">
          <Link to="/mypage">마이페이지</Link>
          <Link to="/support">고객센터</Link>
        </nav>
        {children}
      </main>
      <SiteFooter />
    </>
  );
}
function AccountSignIn() {
  return (
    <div className={supportPanel}>
      <p>내 계정을 관리하려면 로그인해 주세요.</p>
      <Button asChild>
        <Link to="/login" search={{ redirectTo: "/account-settings" }}>
          로그인
        </Link>
      </Button>
    </div>
  );
}
/** Reusable in the existing My Page. Private contents are keyed by authenticated
 * identity; an old save/load can never display in the next account. */
export function AccountPreferencesPanel() {
  const { user, loading, error } = useAuth();
  if (loading) return <p role="status">로그인 확인 중입니다.</p>;
  if (error) return <AuthConnectionRetry message={error} />;
  return user ? <PreferenceLoader key={user.id} ownerId={user.id} /> : <AccountSignIn />;
}
function PreferenceLoader({ ownerId }: { ownerId: string }) {
  const get = useServerFn(getMemberPreferencesFn);
  const state = useCommunityLoad(`member:preferences:${ownerId}`, true, () => get(), false);
  return (
    <section className={supportPanel} aria-label="메일 수신 설정">
      <h2 className="text-lg font-semibold">메일 수신 설정</h2>
      <p className="text-sm text-muted-foreground">
        받고 싶은 메일을 선택해 주세요. 푸시 알림 설정은 지원하지 않아요.
      </p>
      <SupportLoadState {...state} />
      {state.data && (
        <PreferenceEditor
          key={`${ownerId}:${state.data.revision}`}
          ownerId={ownerId}
          value={state.data}
          reload={state.reload}
        />
      )}
    </section>
  );
}
export function PreferenceEditor({
  ownerId,
  value,
  reload,
}: {
  ownerId: string;
  value: MemberPreferences;
  reload: () => void;
}) {
  const save = useServerFn(saveMemberPreferencesFn);
  const mutation = useSupportMutation(ownerId);
  const [bookingEmail, setBooking] = useState(value.bookingEmail);
  const [readingEmail, setReading] = useState(value.readingEmail);
  const [marketingEmail, setMarketing] = useState(value.marketingEmail);
  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        const payload = {
          bookingEmail,
          readingEmail,
          marketingEmail,
          expectedRevision: value.revision,
        };
        void mutation.run(
          "member-preferences",
          payload,
          (requestId) => save({ data: { ...payload, expectedActor: ownerId, requestId } }),
          reload,
        );
      }}
    >
      <fieldset disabled={mutation.pending} className="space-y-3">
        <label className="flex gap-3 items-start">
          <input
            data-testid="member-pref-booking"
            type="checkbox"
            className="mt-1"
            checked={bookingEmail}
            onChange={(event) => setBooking(event.target.checked)}
          />
          <span>
            예약 알림 메일{" "}
            <span className="block text-sm text-muted-foreground">
              예약 상태는 수신 선호와 관계없이 마이페이지에서 확인할 수 있습니다.
            </span>
          </span>
        </label>
        <label className="flex gap-3 items-start">
          <input
            data-testid="member-pref-reading"
            type="checkbox"
            className="mt-1"
            checked={readingEmail}
            onChange={(event) => setReading(event.target.checked)}
          />
          <span>타로 결과 메일</span>
        </label>
        <label className="flex gap-3 items-start">
          <input
            data-testid="member-pref-marketing"
            type="checkbox"
            className="mt-1"
            checked={marketingEmail}
            onChange={(event) => setMarketing(event.target.checked)}
          />
          <span>
            마케팅·소식 메일{" "}
            <span className="block text-sm text-muted-foreground">
              예약·타로 결과 선호와 별도로 선택합니다.
            </span>
          </span>
        </label>
      </fieldset>
      <a
        href="/policies?policy=marketing"
        target="_blank"
        rel="noopener noreferrer"
        className="inline-block py-2 underline"
      >
        마케팅 수신 정책 (새 창)
      </a>
      <SupportFeedback {...mutation} />
      <div className="flex flex-wrap gap-3">
        <Button data-testid="member-prefs-save" disabled={mutation.pending}>
          저장
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={mutation.pending}
          onClick={() => {
            if (window.confirm("저장하지 않은 선택을 버리고 최신 설정을 불러올까요?")) reload();
          }}
        >
          최신 내용 불러오기
        </Button>
      </div>
    </form>
  );
}
export function AccountSettingsPage() {
  const { user, loading, error } = useAuth();
  return (
    <AccountFrame title="계정 설정">
      {loading ? (
        <p role="status">로그인 확인 중입니다.</p>
      ) : error ? (
        <AuthConnectionRetry message={error} />
      ) : user ? (
        <AccountSettingsBody key={user.id} ownerId={user.id} />
      ) : (
        <AccountSignIn />
      )}
    </AccountFrame>
  );
}
function AccountSettingsBody({ ownerId }: { ownerId: string }) {
  return (
    <>
      <PreferenceLoader ownerId={ownerId} />
      <SocialConnections ownerId={ownerId} />
      <WithdrawalWorkspace ownerId={ownerId} admin={false} />
    </>
  );
}
function SocialConnections({ ownerId }: { ownerId: string }) {
  const get = useServerFn(getSocialConnectionsFn);
  const state = useCommunityLoad(`member:social:${ownerId}`, true, () => get());
  return (
    <section className={supportPanel} aria-label="소셜 계정 연결">
      <h2 className="text-lg font-semibold">소셜 계정 연결</h2>
      <SupportLoadState {...state} />
      {state.data?.map((provider) => (
        <div
          key={provider.provider}
          className="rounded-md border p-3 space-y-2"
          data-testid={`member-social-${provider.provider}`}
        >
          <h3 className="font-semibold">{provider.label}</h3>
          <p>{provider.linked ? "연결된 계정" : "연결된 계정 없음"}</p>
          <p className="text-sm text-muted-foreground">{provider.reason}</p>
          <Button disabled>추가 연결 미지원</Button>
        </div>
      ))}
    </section>
  );
}
const dispositionLabels = {
  profile: "프로필",
  transactions: "예약·결제 기록",
  readings: "타로 기록",
  messages: "문의 기록",
  authAccount: "인증 계정",
} as const;
function WithdrawalBoundary() {
  return (
    <div
      className="rounded-md border bg-muted/30 p-3 text-sm space-y-2"
      data-testid="member-withdrawal-boundary"
    >
      <p>현재 탈퇴 신청과 검토만 지원해요. 계정·자료 삭제와 로그인 차단은 지원하지 않아요.</p>
      <p>예약 문의나 취소가 필요하면 내 예약 또는 고객센터를 이용해 주세요.</p>
    </div>
  );
}
export function AdminAccountRequestsPage() {
  const access = useAdminAccess();
  return (
    <AccountFrame title="회원 탈퇴 신청 관리">
      {access.loading ? (
        <p role="status">권한 확인 중입니다.</p>
      ) : access.connectionError ? (
        <AuthConnectionRetry message={access.connectionError} />
      ) : access.verificationFailed ? (
        <AdminVerificationRetry onRetry={access.reload} />
      ) : access.isAdmin && access.userId ? (
        <WithdrawalWorkspace key={access.userId} ownerId={access.userId} admin />
      ) : (
        <p role="alert">관리자만 회원 탈퇴 신청을 검토할 수 있습니다.</p>
      )}
    </AccountFrame>
  );
}
function WithdrawalWorkspace({ ownerId, admin }: { ownerId: string; admin: boolean }) {
  const listOwn = useServerFn(listWithdrawalsFn);
  const listAdmin = useServerFn(listAdminWithdrawalsFn);
  const create = useServerFn(requestWithdrawalFn);
  const mutation = useSupportMutation(ownerId);
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [status, setStatus] = useState<WithdrawalStatus | "all">("all");
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string | null>(null);
  const state = useCommunityLoad(
    `member:withdrawals:${ownerId}:${admin}:${status}:${page}`,
    true,
    () => (admin ? listAdmin : listOwn)({ data: { status, page } }),
    false,
  );
  return (
    <section className="space-y-4" aria-label={admin ? "회원 탈퇴 신청 관리" : "내 탈퇴 신청"}>
      <h2 className="text-lg font-semibold">{admin ? "회원 탈퇴 신청" : "탈퇴 신청"}</h2>
      <WithdrawalBoundary />
      {!admin && (
        <form
          className={supportPanel}
          onSubmit={(event) => {
            event.preventDefault();
            if (!confirmed) return;
            const payload = { reason: reason.trim(), confirmed: true as const };
            void mutation.run(
              "member-withdrawal-create",
              payload,
              (requestId) => create({ data: { ...payload, requestId } }),
              (result) => {
                setReason("");
                setConfirmed(false);
                setSelected(result.id);
                state.reload();
              },
            );
          }}
        >
          <label className="block space-y-2">
            <span>탈퇴 신청 사유</span>
            <textarea
              data-testid="member-withdrawal-reason"
              className={supportInput}
              required
              maxLength={2000}
              rows={3}
              value={reason}
              disabled={mutation.pending}
              onChange={(event) => setReason(event.target.value)}
            />
          </label>
          <p className="text-sm text-muted-foreground">
            신분증·비밀번호·계좌 등 민감한 정보는 입력하지 마세요.
          </p>
          <label className="flex items-start gap-2">
            <input
              data-testid="member-withdrawal-confirm"
              type="checkbox"
              className="mt-1"
              checked={confirmed}
              disabled={mutation.pending}
              onChange={(event) => setConfirmed(event.target.checked)}
            />
            <span>신청이 즉시 계정 삭제를 뜻하지 않음을 확인했습니다.</span>
          </label>
          <SupportFeedback {...mutation} />
          <Button
            data-testid="member-withdrawal-submit"
            disabled={!confirmed || mutation.pending || !reason.trim()}
          >
            탈퇴 신청
          </Button>
        </form>
      )}
      <div className="flex flex-wrap gap-3 items-center">
        <label>
          상태{" "}
          <select
            data-testid="member-withdrawal-filter"
            className={supportInput}
            value={status}
            onChange={(event) => {
              setStatus(event.target.value as WithdrawalStatus | "all");
              setPage(1);
            }}
          >
            <option value="all">전체</option>
            {Object.entries(withdrawalLabels).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <Button variant="outline" onClick={state.reload}>
          신청 목록 새로고침
        </Button>
      </div>
      <SupportLoadState {...state} />
      {state.data && (
        <>
          <ul className="space-y-3">
            {state.data.items.map((request) => (
              <li key={request.id} className={supportPanel} data-testid="member-withdrawal-row">
                <p className="font-semibold">{withdrawalLabels[request.status]}</p>
                <p className="break-words whitespace-pre-wrap">{request.reason}</p>
                <p className="text-sm">{supportDate(request.createdAt)}</p>
                <Button
                  data-testid="member-withdrawal-open"
                  variant="outline"
                  onClick={() => setSelected(request.id)}
                >
                  신청 상세·이력
                </Button>
              </li>
            ))}
          </ul>
          {state.data.total === 0 && <p>이 조건에 해당하는 탈퇴 신청이 없습니다.</p>}
          <SupportPager
            page={page}
            total={state.data.total}
            size={state.data.size}
            onPage={setPage}
          />
        </>
      )}
      {selected && (
        <WithdrawalDetailPanel
          key={`${ownerId}:${selected}`}
          ownerId={ownerId}
          id={selected}
          admin={admin}
          onChanged={state.reload}
        />
      )}
    </section>
  );
}
function WithdrawalDetailPanel({
  ownerId,
  id,
  admin,
  onChanged,
}: {
  ownerId: string;
  id: string;
  admin: boolean;
  onChanged: () => void;
}) {
  const get = useServerFn(getWithdrawalFn);
  const state = useCommunityLoad(
    `member:withdrawal:${ownerId}:${id}`,
    true,
    () => get({ data: { withdrawalId: id } }),
    false,
  );
  return (
    <section
      className={supportPanel}
      aria-label="탈퇴 신청 상세"
      data-testid="member-withdrawal-detail"
    >
      <h3 className="text-lg font-semibold">신청 상세와 변경 이력</h3>
      <SupportLoadState {...state} />
      <Button variant="outline" onClick={state.reload}>
        상세 새로고침
      </Button>
      {state.data && (
        <>
          <p data-testid="member-withdrawal-status" className="font-semibold">
            {withdrawalLabels[state.data.request.status]}
          </p>
          <p className="break-words whitespace-pre-wrap">{state.data.request.reason}</p>
          <p>계정과 자료가 삭제되지 않았으며, 계속 로그인할 수 있어요.</p>
          <details className="text-sm">
            <summary className="cursor-pointer">자료 보관 상태</summary>
            <ul className="mt-2">
              {Object.keys(state.data.disposition).map((key) => (
                <li key={key}>
                  {dispositionLabels[key as keyof typeof dispositionLabels]}: 보관 중
                </li>
              ))}
            </ul>
          </details>
          <ol className="space-y-3" aria-label="탈퇴 신청 변경 이력">
            {state.data.events.map((event) => (
              <li
                key={event.id}
                className="rounded-md border p-3"
                data-testid="member-withdrawal-event"
              >
                <p>
                  {event.actorRole === "owner" ? "본인" : "관리자"} ·{" "}
                  {withdrawalLabels[event.nextStatus]} · {supportDate(event.createdAt)}
                </p>
                <p className="break-words whitespace-pre-wrap">{event.note}</p>
              </li>
            ))}
          </ol>
          <WithdrawalActions
            key={`${id}:${state.data.request.revision}`}
            ownerId={ownerId}
            detail={state.data}
            admin={admin}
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
function WithdrawalActions({
  ownerId,
  detail,
  admin,
  done,
}: {
  ownerId: string;
  detail: WithdrawalDetail;
  admin: boolean;
  done: () => void;
}) {
  const update = useServerFn(updateWithdrawalFn);
  const review = useServerFn(reviewWithdrawalFn);
  const mutation = useSupportMutation(ownerId);
  const [note, setNote] = useState("");
  const [nextStatus, setNextStatus] = useState<
    "reviewing" | "needs_information" | "policy_hold" | "rejected"
  >("reviewing");
  const active = !["withdrawn", "rejected"].includes(detail.request.status);
  if (!active || !(admin ? detail.canReview : detail.isOwner)) return null;
  const ownerAction = (action: "supplement" | "withdraw") => {
    if (
      !note.trim() ||
      (action === "withdraw" &&
        !window.confirm("탈퇴 신청을 철회할까요? 계정과 기존 기록은 유지됩니다."))
    )
      return;
    const payload = {
      withdrawalId: detail.request.id,
      action,
      note: note.trim(),
      expectedRevision: detail.request.revision,
    };
    void mutation.run(
      `member-withdrawal-${action}`,
      payload,
      (requestId) => update({ data: { ...payload, requestId } }),
      done,
    );
  };
  return (
    <div className="space-y-4">
      <h4 className="font-semibold">{admin ? "검토 결과 기록" : "신청 보완·철회"}</h4>
      {admin && (
        <label className="block">
          처리 상태
          <select
            data-testid="member-review-status"
            className={supportInput}
            disabled={mutation.pending}
            value={nextStatus}
            onChange={(event) => setNextStatus(event.target.value as typeof nextStatus)}
          >
            {(["reviewing", "needs_information", "policy_hold", "rejected"] as const).map(
              (status) => (
                <option key={status} value={status}>
                  {withdrawalLabels[status]}
                </option>
              ),
            )}
          </select>
        </label>
      )}
      <label className="block space-y-2">
        <span>{admin ? "본인에게 공개할 검토 안내" : "보완 내용 또는 철회 사유"}</span>
        <textarea
          data-testid="member-review-note"
          className={supportInput}
          maxLength={2000}
          rows={3}
          value={note}
          disabled={mutation.pending}
          onChange={(event) => setNote(event.target.value)}
        />
      </label>
      <SupportFeedback {...mutation} />
      <div className="flex flex-wrap gap-3">
        {admin ? (
          <Button
            data-testid="member-review-save"
            disabled={mutation.pending || !note.trim()}
            onClick={() => {
              const payload = {
                withdrawalId: detail.request.id,
                status: nextStatus,
                note: note.trim(),
                expectedRevision: detail.request.revision,
              };
              void mutation.run(
                "member-withdrawal-review",
                payload,
                (requestId) => review({ data: { ...payload, requestId } }),
                done,
              );
            }}
          >
            검토 상태 저장
          </Button>
        ) : (
          <>
            {detail.request.status === "needs_information" && (
              <Button
                data-testid="member-supplement"
                disabled={mutation.pending || !note.trim()}
                onClick={() => ownerAction("supplement")}
              >
                보완 내용 제출
              </Button>
            )}
            <Button
              data-testid="member-withdraw"
              variant="outline"
              disabled={mutation.pending || !note.trim()}
              onClick={() => ownerAction("withdraw")}
            >
              신청 철회
            </Button>
          </>
        )}
      </div>
      {admin && (
        <p className="text-sm text-muted-foreground">
          검토 결과만 기록합니다. 계정 삭제·자료 일괄 삭제·인증 차단은 이 화면에서 실행할 수
          없습니다.
        </p>
      )}
    </div>
  );
}
