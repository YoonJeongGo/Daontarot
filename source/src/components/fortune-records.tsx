import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useAuth } from "@/lib/auth";
import { useCommunityLoad } from "@/lib/use-community-load";
import { safeReadError } from "@/lib/request-feedback";
import { useSupportMutation } from "@/lib/support-client";
import { useUnsavedChanges } from "@/lib/use-unsaved-changes";
import {
  fortuneInputSchema,
  fortuneNotice,
  isFortuneRejection,
  seoulToday,
  type FortuneInput,
  type FortuneKind,
  type FortunePerson,
  type FortuneRecord,
} from "@/lib/fortune";
import {
  fortuneListFn,
  fortuneGetFn,
  fortuneSaveFn,
  fortuneDeleteFn,
} from "@/lib/fortune.functions";
import { SiteHeader } from "./site-header";
import { SiteFooter } from "./site-footer";
import { Button } from "./ui/button";
import { resolveLoginRedirect } from "@/lib/login-redirect";
import { fortuneReturn, type FortuneSearch } from "@/lib/fortune-navigation";
import { CatalogFailure, catalogFieldClass } from "./catalog-ui";
import { AuthConnectionRetry } from "./support-ui";

const title = (kind: FortuneKind) => (kind === "daily" ? "운세 기록" : "궁합 기록");
const person = (): FortunePerson => ({ birthDate: "", birthTime: null, sex: "unspecified" });
const relationshipLabels = {
  romantic: "연인",
  friend: "친구",
  family: "가족",
  work: "동료",
  other: "기타",
} as const;
const dateTime = (value: string) =>
  new Date(value).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" });
const unavailableRecord = fortuneNotice("FORTUNE_NOT_FOUND");
export function FortunePage({
  kind,
  recordId,
  from,
  onSelect,
}: {
  kind: FortuneKind;
  recordId?: string;
  from?: FortuneSearch["from"];
  onSelect: (id?: string, showList?: boolean) => void;
}) {
  const { user, loading, error } = useAuth();
  const origin = kind === "daily" ? from : undefined;
  return (
    <>
      <SiteHeader />
      <main className="container mx-auto max-w-3xl space-y-5 px-4 py-6 pb-36">
        <Link
          to={origin === "home" ? "/" : origin === "mypage" ? "/mypage" : "/play"}
          className="inline-flex min-h-11 items-center text-sm underline"
        >
          {origin === "home"
            ? "홈으로 돌아가기"
            : origin === "mypage"
              ? "마이페이지로 돌아가기"
              : "← 놀이터"}
        </Link>
        <h1 className="font-display text-3xl font-semibold">{title(kind)}</h1>
        <p className="text-sm text-muted-foreground">
          해석 결과는 제공하지 않아요. 입력한 정보만 본인 기록으로 보관할 수 있어요.
        </p>
        {loading ? (
          <p role="status">계정 확인 중</p>
        ) : error ? (
          <AuthConnectionRetry message={error} />
        ) : (
          <FortuneSession
            key={`${user?.id ?? "anonymous"}:${kind}`}
            actorId={user?.id ?? null}
            kind={kind}
            recordId={recordId}
            from={origin}
            onSelect={onSelect}
          />
        )}
      </main>
      <SiteFooter />
    </>
  );
}
export function FortuneSession({
  actorId,
  kind,
  recordId,
  from,
  onSelect,
}: {
  actorId: string | null;
  kind: FortuneKind;
  recordId?: string;
  from?: FortuneSearch["from"];
  onSelect: (id?: string, showList?: boolean) => void;
}) {
  const listCall = useServerFn(fortuneListFn),
    getCall = useServerFn(fortuneGetFn);
  const [editingId, setEditingId] = useState<string>();
  useEffect(() => setEditingId(undefined), [recordId]);
  const list = useCommunityLoad(
    `fortune-list:${actorId}:${kind}`,
    Boolean(actorId),
    async () => {
      const result = await listCall({ data: { kind } });
      if (result.actorId !== actorId) throw new Error("계정이 변경됐어요.");
      return result;
    },
    false,
  );
  const detail = useCommunityLoad(
    `fortune-detail:${actorId}:${kind}:${recordId}`,
    Boolean(actorId && recordId),
    async () => {
      const result = await getCall({ data: { id: recordId! } });
      if (
        result.actorId !== actorId ||
        result.record.kind !== kind ||
        result.record.id !== recordId
      )
        throw new Error(unavailableRecord);
      return result;
    },
    false,
    false,
    (error) =>
      error instanceof Error && error.message === unavailableRecord
        ? unavailableRecord
        : safeReadError(error, "기록을 불러오지 못했어요. 다시 시도해주세요."),
  );
  const record = detail.data?.actorId === actorId ? detail.data.record : null;
  return (
    <div className="space-y-6">
      {recordId && (
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => onSelect()}>
            새 기록
          </Button>
          {actorId && kind === "daily" && (
            <Button variant="ghost" onClick={() => onSelect(undefined, true)}>
              운세 기록 목록으로
            </Button>
          )}
        </div>
      )}
      {recordId && actorId ? (
        detail.loading ? (
          <p role="status">기록 조회 중</p>
        ) : detail.error ? (
          <CatalogFailure
            message={detail.error}
            retry={detail.error === unavailableRecord ? undefined : detail.reload}
          />
        ) : record && editingId !== record.id ? (
          <FortuneDetails
            key={record.id}
            actorId={actorId}
            record={record}
            onEdit={() => setEditingId(record.id)}
            onDeleted={() => {
              onSelect();
              list.reload();
            }}
            onReload={detail.reload}
          />
        ) : (
          record && (
            <FortuneEditor
              key={`${actorId}:${record.id}:${record.revision}`}
              actorId={actorId}
              kind={kind}
              record={record}
              onCancel={() => setEditingId(undefined)}
              onSaved={() => {
                setEditingId(undefined);
                detail.reload();
                list.reload();
              }}
            />
          )
        )
      ) : (
        <FortuneEditor
          key={`${actorId}:${kind}:new`}
          actorId={actorId}
          kind={kind}
          loginReturn={
            resolveLoginRedirect(
              kind === "daily"
                ? fortuneReturn({ recordId, from })
                : `/compatibility${recordId ? `?recordId=${encodeURIComponent(recordId)}` : ""}`,
            ) ?? "/play"
          }
          onSaved={(saved) => {
            onSelect(saved.id);
            list.reload();
          }}
        />
      )}
      {actorId && (
        <section
          id="fortune-list"
          aria-label="내 입력 기록"
          tabIndex={-1}
          className="scroll-mt-20 space-y-3 border-t pt-5"
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-lg font-semibold">내 입력 기록</h2>
            <Button variant="ghost" onClick={list.reload}>
              새로고침
            </Button>
          </div>
          {list.loading ? (
            <p role="status">기록 목록 조회 중</p>
          ) : list.error ? (
            <CatalogFailure message={list.error} retry={list.reload} />
          ) : (
            list.data?.actorId === actorId &&
            (list.data.items.length ? (
              <ul className="space-y-2">
                {list.data.items.map((item) => (
                  <li key={item.id}>
                    <button
                      type="button"
                      onClick={() => onSelect(item.id)}
                      className="w-full rounded-xl border border-gold/20 p-4 text-left hover:bg-gold/5"
                      data-testid="fortune-record-row"
                    >
                      <span className="break-words font-medium">{item.label || title(kind)}</span>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {dateTime(item.updatedAt)} · 해석 없음
                      </p>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">저장한 기록이 없어요.</p>
            ))
          )}
        </section>
      )}
    </div>
  );
}
function PersonFields({
  value,
  onChange,
  label,
}: {
  value: FortunePerson;
  onChange: (value: FortunePerson) => void;
  label: string;
}) {
  return (
    <fieldset className="space-y-3 rounded-xl border border-gold/20 p-4">
      <legend className="px-2 font-medium">{label}</legend>
      <label className="block space-y-1 text-sm">
        {label} 생년월일 (양력)
        <input
          className={catalogFieldClass}
          type="date"
          min="0001-01-01"
          max={seoulToday()}
          required
          value={value.birthDate}
          onChange={(e) => onChange({ ...value, birthDate: e.target.value })}
        />
      </label>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={value.birthTime === null}
          onChange={(e) => onChange({ ...value, birthTime: e.target.checked ? null : "" })}
        />
        {label} 출생시각 모름
      </label>
      {value.birthTime !== null && (
        <label className="block space-y-1 text-sm">
          {label} 출생시각
          <input
            className={catalogFieldClass}
            type="time"
            required
            value={value.birthTime}
            onChange={(e) => onChange({ ...value, birthTime: e.target.value })}
          />
        </label>
      )}
      <label className="block space-y-1 text-sm">
        {label} 성별 (선택)
        <select
          className={catalogFieldClass}
          value={value.sex}
          onChange={(e) => onChange({ ...value, sex: e.target.value as FortunePerson["sex"] })}
        >
          <option value="unspecified">선택 안 함</option>
          <option value="female">여성</option>
          <option value="male">남성</option>
        </select>
      </label>
    </fieldset>
  );
}
function FortuneEditor({
  actorId,
  kind,
  record,
  onSaved,
  onCancel,
  loginReturn,
}: {
  actorId: string | null;
  kind: FortuneKind;
  record?: FortuneRecord;
  onSaved: (record: FortuneRecord) => void;
  onCancel?: () => void;
  loginReturn?: string;
}) {
  const [input, setInput] = useState<Omit<FortuneInput, "consent"> & { consent: boolean }>(
    () =>
      record?.input ?? {
        label: "",
        calendar: "solar",
        people: kind === "daily" ? [person()] : [person(), person()],
        relationship: kind === "daily" ? null : "other",
        consent: false,
      },
  );
  const [error, setError] = useState<string | null>(null);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const confirmed = useRef(false);
  const save = useServerFn(fortuneSaveFn),
    mutation = useSupportMutation(actorId ?? "anonymous");
  const unsaved = useUnsavedChanges(JSON.stringify(input), {
    pending: mutation.pending,
    blockPendingNavigation: () => !confirmed.current,
    clearOnDiscard: false,
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!actorId) {
      setError("기록을 저장하려면 로그인해주세요.");
      return;
    }
    const parsed = fortuneInputSchema.safeParse(input);
    if (!parsed.success) {
      setError(
        input.consent
          ? "양력 생년월일과 출생시각을 확인해주세요."
          : "입력 정보 저장에 동의해주세요.",
      );
      return;
    }
    setError(null);
    confirmed.current = false;
    const payload = {
      id: record?.id ?? null,
      kind,
      input: parsed.data,
      revision: record?.revision ?? 0,
    };
    void mutation.run(
      `fortune-save:${record?.id ?? kind}`,
      payload,
      async (requestId) => {
        try {
          const result = await save({ data: { ...payload, requestId, expectedActorId: actorId } });
          if (
            result.actorId !== actorId ||
            result.record.kind !== kind ||
            (record && result.record.id !== record.id)
          )
            throw new Error("저장 응답을 확인할 수 없어요.");
          return result;
        } catch (cause) {
          const unknown = !isFortuneRejection(cause);
          setUnconfirmed(unknown);
          if (unknown)
            throw new Error("저장 여부를 확인하지 못했어요. 같은 요청으로 다시 확인해주세요.");
          throw cause;
        }
      },
      (result) => {
        confirmed.current = true;
        unsaved.clear();
        onSaved(result.record);
      },
    );
  };
  return (
    <form onSubmit={submit} className="space-y-4" data-testid="fortune-form">
      {!actorId && (
        <Button asChild variant="outline">
          <Link
            to="/login"
            search={{
              redirectTo: loginReturn ?? (kind === "daily" ? "/fortune" : "/compatibility"),
            }}
          >
            로그인
          </Link>
        </Button>
      )}
      <fieldset disabled={mutation.pending || unconfirmed} className="min-w-0 space-y-4">
        <label className="block space-y-1 text-sm">
          기록 이름 (선택)
          <input
            className={catalogFieldClass}
            maxLength={40}
            value={input.label}
            onChange={(e) => setInput({ ...input, label: e.target.value })}
            placeholder="내가 알아볼 이름"
          />
        </label>
        <p className="text-xs text-muted-foreground">
          양력 날짜만 저장해요. 음력 날짜를 양력으로 바꾸거나 해석하지 않아요.
        </p>
        {input.people.map((p, i) => (
          <PersonFields
            key={i}
            label={i === 0 ? "본인" : "상대"}
            value={p}
            onChange={(next) =>
              setInput({ ...input, people: input.people.map((old, j) => (i === j ? next : old)) })
            }
          />
        ))}
        {kind === "compatibility" && (
          <label className="block space-y-1 text-sm">
            관계
            <select
              className={catalogFieldClass}
              value={input.relationship ?? "other"}
              onChange={(e) =>
                setInput({ ...input, relationship: e.target.value as FortuneInput["relationship"] })
              }
            >
              {Object.entries(relationshipLabels).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            checked={input.consent}
            onChange={(e) => setInput({ ...input, consent: e.target.checked })}
            className="mt-1"
          />
          {kind === "compatibility"
            ? "상대방의 동의를 받았으며 입력 정보를 내 기록으로 저장하는 데 동의해요."
            : "입력 정보를 내 기록으로 저장하는 데 동의해요."}
        </label>
      </fieldset>
      {(error || mutation.error) && <CatalogFailure message={error ?? mutation.error!} />}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="gold" disabled={mutation.pending}>
          {mutation.pending ? "저장 중" : unconfirmed ? "같은 요청 다시 확인" : "입력 저장"}
        </Button>
        {onCancel && (
          <Button
            type="button"
            variant="outline"
            disabled={mutation.pending}
            onClick={() => {
              if (unsaved.confirmDiscard()) onCancel();
            }}
          >
            취소
          </Button>
        )}
      </div>
    </form>
  );
}
function FortuneDetails({
  actorId,
  record,
  onEdit,
  onDeleted,
  onReload,
}: {
  actorId: string;
  record: FortuneRecord;
  onEdit: () => void;
  onDeleted: () => void;
  onReload: () => void;
}) {
  const remove = useServerFn(fortuneDeleteFn),
    mutation = useSupportMutation(actorId);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const erase = () => {
    if (
      !unconfirmed &&
      !window.confirm("입력한 생년월일과 출생시각을 삭제할까요? 삭제하면 복구할 수 없어요.")
    )
      return;
    void mutation.run(
      `fortune-delete:${record.id}`,
      { id: record.id, revision: record.revision },
      async (requestId) => {
        try {
          const result = await remove({
            data: { id: record.id, revision: record.revision, requestId, expectedActorId: actorId },
          });
          if (result.actorId !== actorId || result.id !== record.id || !result.deleted)
            throw new Error("삭제 응답을 확인할 수 없어요.");
          return result;
        } catch (cause) {
          const unknown = !isFortuneRejection(cause);
          setUnconfirmed(unknown);
          if (unknown)
            throw new Error("삭제 여부를 확인하지 못했어요. 같은 요청으로 다시 확인해주세요.");
          throw cause;
        }
      },
      onDeleted,
    );
  };
  return (
    <section
      className="space-y-4 rounded-xl border border-gold/20 p-4"
      aria-label="저장한 입력"
      data-testid="fortune-record-detail"
    >
      <h2 className="break-words text-xl font-semibold">
        {record.input.label || title(record.kind)}
      </h2>
      <p className="text-xs text-muted-foreground">{dateTime(record.updatedAt)} 저장</p>
      {record.input.people.map((p, i) => (
        <div key={i} className="space-y-1 border-t pt-3 text-sm">
          <h3 className="font-medium">{i === 0 ? "본인" : "상대"}</h3>
          <p>양력 {p.birthDate}</p>
          <p>출생시각 {p.birthTime ?? "모름"}</p>
          <p>
            성별 {p.sex === "unspecified" ? "선택 안 함" : p.sex === "female" ? "여성" : "남성"}
          </p>
        </div>
      ))}
      {record.input.relationship && (
        <p className="text-sm">관계: {relationshipLabels[record.input.relationship]}</p>
      )}
      <div className="rounded-lg bg-muted/30 p-3">
        <h3 className="font-medium">해석 없음</h3>
        <p className="mt-1 text-sm text-muted-foreground">
          입력 정보만 저장됐어요. 운세나 궁합 점수는 계산하지 않았어요.
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" disabled={mutation.pending || unconfirmed} onClick={onEdit}>
          입력 수정
        </Button>
        <Button variant="outline" disabled={mutation.pending} onClick={onReload}>
          다시 불러오기
        </Button>
        <Button variant="destructive" disabled={mutation.pending} onClick={erase}>
          {mutation.pending ? "삭제 중" : unconfirmed ? "같은 요청 다시 확인" : "기록 삭제"}
        </Button>
      </div>
      {mutation.error && <CatalogFailure message={mutation.error} />}
    </section>
  );
}
