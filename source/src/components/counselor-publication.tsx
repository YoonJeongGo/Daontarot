import { useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { SiteHeader } from "./site-header";
import { SiteFooter } from "./site-footer";
import { Button } from "./ui/button";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from "./ui/alert-dialog";
import { useAdminAccess } from "@/hooks/use-admin-access";
import { useCommunityLoad, announceCommunityChange } from "@/lib/use-community-load";
import { useSupportMutation } from "@/lib/support-client";
import { getPublicationFn, listPublicationFn, setPublicationFn } from "@/lib/publication.functions";
import type { PublicationDetail } from "@/lib/publication.types";
import { catalogFieldClass } from "./catalog-ui";

export function CounselorPublicationStatus({
  actorId,
  counselorId,
  manage = false,
}: {
  actorId: string;
  counselorId: string;
  manage?: boolean;
}) {
  const get = useServerFn(getPublicationFn);
  const state = useCommunityLoad(
    `publication:${actorId}:${counselorId}`,
    true,
    () => get({ data: { counselorId } }),
    !manage,
    true,
  );
  if (state.loading && !state.data) return <p role="status">공개 상태를 확인하고 있어요.</p>;
  if (state.error || !state.data || state.data.actorId !== actorId)
    return (
      <div role="alert" className="space-y-2">
        <p>{state.error ?? "공개 상태를 확인하지 못했습니다."}</p>
        <Button variant="outline" onClick={state.reload}>
          다시 시도
        </Button>
      </div>
    );
  return (
    <PublicationReview
      key={`${actorId}:${counselorId}`}
      detail={state.data}
      manage={manage}
      reload={state.reload}
    />
  );
}

export function PublicationReview({
  detail,
  manage,
  reload,
}: {
  detail: PublicationDetail;
  manage: boolean;
  reload: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const mutation = useSupportMutation(detail.actorId);
  const change = useServerFn(setPublicationFn);
  const submit = () => {
    const payload = {
      counselorId: detail.counselorId,
      active: !detail.active,
      expectedRevision: detail.revision,
      reviewToken: detail.reviewToken,
      reason: reason.trim(),
      confirmed: true as const,
    };
    void mutation.run(
      "publication",
      payload,
      (requestId) => change({ data: { ...payload, requestId } }),
      () => {
        setOpen(false);
        setReason("");
        announceCommunityChange();
        reload();
      },
    );
  };
  return (
    <section className="min-w-0 space-y-4 rounded-2xl border border-primary/25 bg-card p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-xl font-semibold">{detail.active ? "공개 중" : "비공개"}</h2>
        <Button
          variant="outline"
          disabled={mutation.pending}
          onClick={() => {
            setOpen(false);
            reload();
          }}
        >
          최신 내용 불러오기
        </Button>
      </div>
      <p className="text-sm text-muted-foreground">
        {detail.active
          ? "소개를 저장하면 고객 화면에 반영돼요."
          : "소개는 본인과 관리자만 확인해요. 관리자 공개 후 고객에게 보여요."}
      </p>
      <dl className="grid gap-3 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-muted-foreground">입점 상태</dt>
          <dd>
            {detail.approvalState === "approved"
              ? "승인"
              : detail.approvalState === "existing"
                ? "기존 상담사"
                : "승인 확인 필요"}
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">제공 방식</dt>
          <dd>타로 · 예약 상담</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">가격</dt>
          <dd>30분 {detail.profile.price30min.toLocaleString()}원</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">일정</dt>
          <dd>
            정기 일정 {detail.weekly.length}개 · 예정된 예외 {detail.exceptions.length}개
          </dd>
        </div>
      </dl>
      {detail.weekly.length === 0 && (
        <p className="text-sm text-muted-foreground">
          정기 일정이 없어요. 예약은 열려 있는 날짜와 시간에만 가능해요.
        </p>
      )}
      {detail.weekly.length > 0 && (
        <details>
          <summary className="cursor-pointer text-sm">일정 보기</summary>
          <ul className="mt-2 space-y-1 text-sm">
            {detail.weekly.map((item, index) => (
              <li key={`${item.day}:${item.start}:${index}`}>
                {"일월화수목금토"[item.day]}요일 {item.start.slice(0, 5)}–{item.end.slice(0, 5)} ·{" "}
                {item.duration}분
              </li>
            ))}
          </ul>
        </details>
      )}
      {detail.missing.length > 0 && (
        <div role="status" className="rounded-xl border border-gold/40 p-3">
          <h3 className="font-semibold">준비할 항목</h3>
          <ul className="mt-1 list-inside list-disc text-sm">
            {detail.missing.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </div>
      )}
      <details className="rounded-xl border p-4" open={manage}>
        <summary className="cursor-pointer font-semibold">공개 미리보기</summary>
        <div className="mt-4 space-y-3 break-words">
          {detail.profile.photoUrl && (
            <img
              className="h-20 w-20 rounded-full object-cover"
              src={detail.profile.photoUrl}
              alt={`${detail.profile.name} 프로필`}
            />
          )}
          <h3 className="text-xl font-semibold">{detail.profile.name}</h3>
          <p>{detail.profile.title}</p>
          <p className="whitespace-pre-wrap text-sm leading-relaxed">
            {detail.profile.introduction || "소개 본문이 없어요."}
          </p>
          {detail.profile.region && <p className="text-sm">지역 · {detail.profile.region}</p>}
          <p className="text-sm">
            {[...detail.profile.concernTags, ...detail.profile.styleTags].join(" · ")}
          </p>
          {detail.profile.cases.map((item, index) => (
            <div key={index} className="space-y-1 text-sm">
              <h4 className="font-semibold">{item.title}</h4>
              <p className="whitespace-pre-wrap">{item.body}</p>
            </div>
          ))}
          {detail.profile.blogLinks.map((item) => (
            <div key={item.id} className="min-w-0 text-sm [overflow-wrap:anywhere]">
              {item.hidden ? (
                <p>{item.label} · 비공개 링크</p>
              ) : (
                <a
                  className="block underline"
                  href={item.url}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {item.label}
                </a>
              )}
            </div>
          ))}
          <p className="border-t pt-3 text-sm text-muted-foreground">
            입점 신청의 연락처·경력·심사자료는 고객에게 공개되지 않아요.
          </p>
        </div>
      </details>
      <div className="flex flex-wrap gap-3 text-sm">
        <a className="underline" href={`/counselor-profile?counselorId=${detail.counselorId}`}>
          소개 관리
        </a>
        {!detail.isAdmin && (
          <a className="underline" href="/tarotist-availability">
            일정 관리
          </a>
        )}
        {detail.active && (
          <a className="underline" href={`/counselors/${detail.counselorId}`}>
            고객 화면 보기
          </a>
        )}
        {detail.isAdmin && !manage && (
          <a className="underline" href="/admin/publication">
            공개 관리
          </a>
        )}
      </div>
      {manage && detail.isAdmin && (
        <>
          <Button
            variant="gold"
            disabled={mutation.pending || (!detail.active && detail.missing.length > 0)}
            onClick={() => {
              mutation.clear();
              setOpen(true);
            }}
          >
            {detail.active ? "공개 중단" : "공개하기"}
          </Button>
          <AlertDialog
            open={open}
            onOpenChange={(value) => {
              if (!mutation.pending) setOpen(value);
            }}
          >
            <AlertDialogContent className="max-h-[90dvh] w-[calc(100%-2rem)] overflow-y-auto motion-reduce:animate-none">
              <AlertDialogTitle>
                {detail.active ? "공개를 중단할까요?" : "소개를 공개할까요?"}
              </AlertDialogTitle>
              <AlertDialogDescription>
                {detail.active
                  ? "검색과 새 예약이 중단됩니다. 기존 예약과 후기 기록은 유지됩니다."
                  : "확인한 소개와 가격을 고객에게 공개합니다. 예약은 열린 일정에서만 가능합니다."}
              </AlertDialogDescription>
              <label className="space-y-2 text-sm">
                변경 사유
                <textarea
                  className={catalogFieldClass}
                  maxLength={1000}
                  rows={3}
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                  disabled={mutation.pending}
                />
              </label>
              <p className="text-xs text-muted-foreground">
                5~1,000자 · 상담사도 사유를 확인할 수 있어요.
              </p>
              {mutation.error && (
                <p role="alert" className="text-sm text-destructive">
                  {mutation.error}
                </p>
              )}
              <AlertDialogFooter>
                <AlertDialogCancel disabled={mutation.pending}>취소</AlertDialogCancel>
                <Button
                  variant="gold"
                  disabled={mutation.pending || reason.trim().length < 5}
                  onClick={submit}
                >
                  {mutation.pending ? "처리 중" : detail.active ? "공개 중단" : "공개하기"}
                </Button>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </>
      )}
      {mutation.message && <p role="status">{mutation.message}</p>}
      {detail.history.length > 0 && (
        <details>
          <summary className="cursor-pointer text-sm">변경 기록</summary>
          <ol className="mt-3 space-y-3 text-sm">
            {detail.history.map((item) => (
              <li key={item.id} className="break-words rounded-lg border p-3">
                <p>
                  {item.previousActive ? "공개" : "비공개"} → {item.nextActive ? "공개" : "비공개"}{" "}
                  · {new Date(item.createdAt).toLocaleString("ko-KR")}
                </p>
                <p className="whitespace-pre-wrap">{item.reason}</p>
                <p className="text-xs text-muted-foreground">
                  관리자{detail.isAdmin && item.actorId ? ` · ${item.actorId}` : ""}
                </p>
              </li>
            ))}
          </ol>
        </details>
      )}
    </section>
  );
}

export function AdminPublicationPage() {
  const access = useAdminAccess();
  return (
    <div className="flex min-h-screen flex-col">
      <SiteHeader />
      <main className="container mx-auto max-w-4xl flex-1 space-y-6 px-4 py-10">
        <h1 className="font-display text-3xl font-semibold">상담사 공개 관리</h1>
        <a className="text-sm underline" href="/admin/onboarding">
          입점 심사
        </a>
        {access.loading ? (
          <p role="status">권한 확인 중입니다.</p>
        ) : access.isAdmin && access.userId ? (
          <PublicationWorkspace key={access.userId} actorId={access.userId} />
        ) : (
          <p role="alert">관리자만 공개 상태를 관리할 수 있습니다.</p>
        )}
      </main>
      <SiteFooter />
    </div>
  );
}
function PublicationWorkspace({ actorId }: { actorId: string }) {
  const list = useServerFn(listPublicationFn);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string | null>(null);
  const result = useCommunityLoad(`publication-list:${actorId}:${search}:${page}`, true, () =>
    list({ data: { query: search, page } }),
  );
  return (
    <div className="space-y-6">
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          setSearch(query.trim());
          setPage(1);
        }}
      >
        <label className="min-w-0 flex-1 space-y-1 text-sm">
          상담사 이름
          <input
            className={catalogFieldClass}
            maxLength={100}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <Button type="submit" variant="outline">
          검색
        </Button>
      </form>
      {result.loading ? (
        <p role="status">불러오는 중입니다.</p>
      ) : result.error ? (
        <div role="alert">
          <p>{result.error}</p>
          <Button onClick={result.reload}>다시 시도</Button>
        </div>
      ) : (
        <>
          <div className="grid gap-2 sm:grid-cols-2">
            {result.data?.items.map((item) => (
              <button
                type="button"
                className={`min-w-0 rounded-xl border p-4 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary ${selected === item.id ? "border-gold bg-primary/10" : ""}`}
                key={item.id}
                onClick={() => setSelected(item.id)}
                aria-pressed={selected === item.id}
              >
                <span className="block break-words font-semibold">{item.name}</span>
                <span className="text-sm text-muted-foreground">
                  {item.active ? "공개 중" : "비공개"} ·{" "}
                  {item.approved ? "입점 승인" : "기존 프로필"}
                </span>
              </button>
            ))}
          </div>
          {!result.data?.items.length && <p>상담사가 없어요.</p>}
          <div className="flex items-center gap-3">
            <Button variant="outline" disabled={page === 1} onClick={() => setPage(page - 1)}>
              이전
            </Button>
            <span className="text-sm">{page}페이지</span>
            <Button
              variant="outline"
              disabled={page * 20 >= (result.data?.total ?? 0)}
              onClick={() => setPage(page + 1)}
            >
              다음
            </Button>
          </div>
        </>
      )}
      {selected && (
        <CounselorPublicationStatus
          key={`${actorId}:${selected}`}
          actorId={actorId}
          counselorId={selected}
          manage
        />
      )}
    </div>
  );
}
