import { ConsultRoomLink } from "@/components/consult-room-link";
import { safeActionError } from "@/lib/action-error";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useUnsavedChanges } from "@/lib/use-unsaved-changes";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import {
  ArrowLeft,
  Calendar,
  Clock,
  Loader2,
  Plus,
  Save,
  Trash2,
  User as UserIcon,
  Sparkles,
} from "lucide-react";
import { SiteHeader } from "@/components/site-header";
import { SiteFooter } from "@/components/site-footer";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { toast } from "@/lib/toast-dedupe";
import { useAuth } from "@/lib/auth";
import {
  loadConsultationFn,
  saveConsultationNoteFn,
  type ConsultationCard,
  type ConsultationNote,
  type ConsultationRole,
  type LoadConsultationResult,
} from "@/lib/consultation.functions";

export const Route = createFileRoute("/consultation/$bookingId")({
  head: () => ({
    meta: [
      { title: "상담 기록 | 다온신타로" },
      { name: "description", content: "상담에서 나눈 이야기와 카드 해석을 확인하세요." },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: ConsultationPage,
});

function formatDate(iso: string) {
  const d = new Date(`${iso}T00:00:00`);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function emptyDraft(note: ConsultationNote | null) {
  return {
    question: note?.question ?? "",
    cards: note?.cards ?? [],
    resultSummary: note?.resultSummary ?? "",
  };
}

function sameDraft(left: ReturnType<typeof emptyDraft>, right: ReturnType<typeof emptyDraft>) {
  return (
    left.question === right.question &&
    left.resultSummary === right.resultSummary &&
    JSON.stringify(left.cards) === JSON.stringify(right.cards)
  );
}

function ConsultationPage() {
  const { bookingId } = Route.useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { user, loading: authLoading, error: authError, retryConnection } = useAuth();
  const queryKey = ["consultation", user?.id ?? null, bookingId];

  const load = useServerFn(loadConsultationFn);
  const save = useServerFn(saveConsultationNoteFn);

  const { data, isLoading, isFetching, error, refetch } = useQuery<LoadConsultationResult>({
    queryKey,
    queryFn: () => load({ data: { bookingId } }),
    retry: false,
    enabled: !authLoading && !authError && !!user,
  });

  if (authLoading || isLoading) {
    return (
      <div className="min-h-screen bg-background">
        <SiteHeader />
        <main className="max-w-3xl mx-auto px-4 py-16">
          <div role="status" className="flex items-center gap-3 text-muted-foreground">
            <Loader2 className="h-5 w-5 animate-spin text-gold" /> 상담 정보를 불러오는 중…
          </div>
        </main>
        <SiteFooter />
      </div>
    );
  }

  if (authError || !user || error || !data) {
    return (
      <div className="min-h-screen bg-background">
        <SiteHeader />
        <main className="max-w-3xl mx-auto px-4 py-16 space-y-4">
          <h1 className="font-display text-2xl">상담을 열 수 없어요</h1>
          <p role={authError || error ? "alert" : undefined} className="text-muted-foreground">
            {authError ||
              (!user
                ? "로그인 후 상담 기록을 확인해주세요."
                : safeActionError(error, "예약 정보를 확인해주세요."))}
          </p>
          {authError ? (
            <Button onClick={retryConnection}>연결 다시 시도</Button>
          ) : !user ? (
            <Button asChild>
              <Link
                to="/login"
                search={{ redirectTo: `/consultation/${encodeURIComponent(bookingId)}` }}
              >
                로그인
              </Link>
            </Button>
          ) : (
            <Button disabled={isFetching} onClick={() => void refetch()}>
              상담 기록 다시 불러오기
            </Button>
          )}
          <Button variant="outlineGold" asChild>
            <Link to="/mypage">마이페이지로 가기</Link>
          </Button>
        </main>
        <SiteFooter />
      </div>
    );
  }

  const myRole: ConsultationRole = data.viewerRole === "tarotist" ? "tarotist" : "customer";
  const myNote = myRole === "customer" ? data.customerNote : data.tarotistNote;
  const otherNote = myRole === "customer" ? data.tarotistNote : data.customerNote;
  const otherLabel = myRole === "customer" ? "상담사 기록" : "고객 기록";

  return (
    <div className="min-h-screen bg-background">
      <SiteHeader />
      <main className="max-w-3xl mx-auto px-4 py-10 space-y-8">
        <div className="space-y-3">
          <Button
            variant="ghost"
            size="sm"
            onClick={() =>
              navigate({ to: myRole === "tarotist" ? "/counselor-dashboard" : "/mypage" })
            }
          >
            <ArrowLeft className="h-4 w-4" />{" "}
            {myRole === "tarotist" ? "선생님 상담실" : "마이페이지"}
          </Button>
          <div className="flex items-start justify-between gap-4 flex-wrap">
            <div>
              <h1 className="font-display text-3xl font-semibold">상담 기록</h1>
              <p className="text-sm text-muted-foreground mt-1">
                {data.canEdit
                  ? "저장한 내용은 상대방도 볼 수 있어요. 상담이 끝나기 전에 저장해 주세요."
                  : "완료된 상담입니다. 기존 기록을 읽을 수 있으며 수정할 수 없습니다."}
              </p>
            </div>
            <Badge
              variant="secondary"
              className="bg-emerald-500/15 text-emerald-300 border-emerald-500/40"
            >
              {data.canEdit ? "결제 확정됨" : "상담 완료 · 읽기 전용"}
            </Badge>
          </div>
          <Card className="p-4 bg-card/60 border-border/60">
            <div className="flex flex-wrap items-center gap-4 text-sm">
              <span className="flex items-center gap-1.5 font-medium">
                <UserIcon className="h-4 w-4 text-gold" />
                {data.booking.tarotist
                  ? `${data.booking.tarotist.name} (${data.booking.tarotist.title})`
                  : "상담사"}
              </span>
              <span className="flex items-center gap-1.5 text-muted-foreground">
                <Calendar className="h-4 w-4 text-gold" /> {formatDate(data.booking.bookingDate)}
              </span>
              <span className="flex items-center gap-1.5 text-muted-foreground">
                <Clock className="h-4 w-4 text-gold" />{" "}
                {data.booking.instant ? "실시간 상담" : data.booking.bookingTime.slice(0, 5)} ·{" "}
                {data.booking.durationMin}분
              </span>
              <span className="text-muted-foreground">
                {myRole === "customer" ? "고객" : "선생님"} 화면
              </span>
            </div>
          </Card>
          <ConsultRoomLink bookingId={bookingId} archived={!data.canEdit} />
          {!data.canEdit && (
            <Button variant="outlineGold" asChild>
              <Link to="/audio-notes" search={{ bookingId }}>
                음성 노트
              </Link>
            </Button>
          )}
        </div>

        {data.canEdit ? (
          <NoteEditor
            key={`${user.id}:${bookingId}:${myRole}`}
            role={myRole}
            bookingId={bookingId}
            initial={myNote}
            onSaved={() => queryClient.invalidateQueries({ queryKey })}
            saveFn={save}
          />
        ) : (
          <section className="space-y-3">
            <h2 className="font-display text-xl">내 상담 기록</h2>
            {myNote ? (
              <ReadOnlyNote note={myNote} />
            ) : (
              <p className="text-sm text-muted-foreground">아직 작성된 내용이 없어요.</p>
            )}
          </section>
        )}

        <section className="space-y-3">
          <h2 className="font-display text-xl">{otherLabel}</h2>
          {otherNote ? (
            <ReadOnlyNote note={otherNote} />
          ) : (
            <p className="text-sm text-muted-foreground">아직 작성된 내용이 없어요.</p>
          )}
        </section>
      </main>
      <SiteFooter />
    </div>
  );
}

function NoteEditor({
  role,
  bookingId,
  initial,
  onSaved,
  saveFn,
}: {
  role: ConsultationRole;
  bookingId: string;
  initial: ConsultationNote | null;
  onSaved: () => void;
  saveFn: ReturnType<typeof useServerFn<typeof saveConsultationNoteFn>>;
}) {
  const [draft, setDraft] = useState(() => emptyDraft(initial));
  const previous = useRef(initial);
  useEffect(() => {
    const before = emptyDraft(previous.current);
    previous.current = initial;
    setDraft((current) => (sameDraft(current, before) ? emptyDraft(initial) : current));
  }, [initial]);
  const dirty = !sameDraft(draft, emptyDraft(initial));

  const mutation = useMutation({
    mutationFn: async (submitted: ReturnType<typeof emptyDraft>) =>
      saveFn({
        data: {
          bookingId,
          authorRole: role,
          question: submitted.question,
          resultSummary: submitted.resultSummary,
          cards: submitted.cards,
        },
      }),
    onSuccess: (result, submitted) => {
      if (result.note) {
        setDraft((current) => (sameDraft(current, submitted) ? emptyDraft(result.note) : current));
      }
      toast.success("상담 기록을 저장했어요");
      onSaved();
    },
    onError: (e) => {
      toast.error(e instanceof Error ? e.message : "저장에 실패했어요");
    },
  });

  useUnsavedChanges("", { dirty, pending: mutation.isPending });

  const addCard = () => setDraft((d) => ({ ...d, cards: [...d.cards, { name: "" }] }));

  const updateCard = (i: number, patch: Partial<ConsultationCard>) =>
    setDraft((d) => ({
      ...d,
      cards: d.cards.map((c, idx) => (idx === i ? { ...c, ...patch } : c)),
    }));

  const removeCard = (i: number) =>
    setDraft((d) => ({ ...d, cards: d.cards.filter((_, idx) => idx !== i) }));

  return (
    <section className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="font-display text-xl flex items-center gap-2">
          <Sparkles className="h-5 w-5 text-gold" />내 상담 기록 (
          {role === "customer" ? "고객" : "상담사"})
        </h2>
        {initial?.updatedAt && (
          <span className="text-xs text-muted-foreground">
            최근 저장: {new Date(initial.updatedAt).toLocaleString("ko-KR")}
          </span>
        )}
      </div>

      <div className="space-y-2">
        <Label htmlFor="question">질문 / 고민</Label>
        <Textarea
          id="question"
          rows={4}
          maxLength={5000}
          placeholder={
            role === "customer"
              ? "이번 상담에서 풀고 싶은 질문이나 고민을 적어주세요."
              : "고객이 가져온 질문이나 정리한 주제를 적어주세요."
          }
          value={draft.question}
          onChange={(e) => setDraft((d) => ({ ...d, question: e.target.value }))}
        />
      </div>

      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <Label>뽑은 카드 / 결과</Label>
          <Button type="button" size="sm" variant="outline" onClick={addCard}>
            <Plus className="h-3.5 w-3.5" /> 카드 추가
          </Button>
        </div>
        {draft.cards.length === 0 ? (
          <p className="text-sm text-muted-foreground">아직 추가된 카드가 없어요.</p>
        ) : (
          <div className="space-y-3">
            {draft.cards.map((card, i) => (
              <Card key={i} className="p-3 space-y-2 bg-card/40">
                <div className="grid sm:grid-cols-2 gap-2">
                  <Input
                    aria-label={`${i + 1}번째 카드 이름`}
                    placeholder="카드 이름 (예: The Sun)"
                    maxLength={80}
                    value={card.name}
                    onChange={(e) => updateCard(i, { name: e.target.value })}
                  />
                  <Input
                    aria-label={`${i + 1}번째 카드 위치`}
                    placeholder="포지션 (예: 현재 / 정방향)"
                    maxLength={80}
                    value={card.position ?? ""}
                    onChange={(e) => updateCard(i, { position: e.target.value })}
                  />
                </div>
                <Textarea
                  aria-label={`${i + 1}번째 카드 해석 메모`}
                  rows={2}
                  maxLength={500}
                  placeholder="해석 메모"
                  value={card.meaning ?? ""}
                  onChange={(e) => updateCard(i, { meaning: e.target.value })}
                />
                <div className="flex justify-end">
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="text-destructive"
                    onClick={() => removeCard(i)}
                    aria-label={`${i + 1}번째 카드 삭제`}
                  >
                    <Trash2 className="h-3.5 w-3.5" /> 삭제
                  </Button>
                </div>
              </Card>
            ))}
          </div>
        )}
      </div>

      <div className="space-y-2">
        <Label htmlFor="result">전체 요약 / 결론</Label>
        <Textarea
          id="result"
          rows={5}
          maxLength={10000}
          placeholder="이번 상담의 흐름과 결론을 정리해주세요."
          value={draft.resultSummary}
          onChange={(e) => setDraft((d) => ({ ...d, resultSummary: e.target.value }))}
        />
      </div>

      <div className="flex justify-end">
        <Button
          variant="gold"
          size="lg"
          onClick={() => mutation.mutate(draft)}
          disabled={!dirty || mutation.isPending}
        >
          {mutation.isPending ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" /> 저장 중…
            </>
          ) : (
            <>
              <Save className="h-4 w-4" /> 저장
            </>
          )}
        </Button>
      </div>
    </section>
  );
}

function ReadOnlyNote({ note }: { note: ConsultationNote }) {
  return (
    <Card className="p-4 space-y-4 bg-card/40">
      {note.question && (
        <div>
          <p className="text-xs uppercase text-muted-foreground mb-1">질문 / 고민</p>
          <p className="whitespace-pre-wrap text-sm">{note.question}</p>
        </div>
      )}
      {note.cards.length > 0 && (
        <div className="space-y-2">
          <p className="text-xs uppercase text-muted-foreground">카드</p>
          <ul className="space-y-2">
            {note.cards.map((c, i) => (
              <li key={i} className="text-sm border-l-2 border-gold/40 pl-3">
                <span className="font-medium">{c.name}</span>
                {c.position && <span className="text-muted-foreground"> · {c.position}</span>}
                {c.meaning && (
                  <p className="text-muted-foreground mt-0.5 whitespace-pre-wrap">{c.meaning}</p>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      {note.resultSummary && (
        <div>
          <p className="text-xs uppercase text-muted-foreground mb-1">요약</p>
          <p className="whitespace-pre-wrap text-sm">{note.resultSummary}</p>
        </div>
      )}
      {!note.question && note.cards.length === 0 && !note.resultSummary && (
        <p className="text-sm text-muted-foreground">작성된 내용이 없어요.</p>
      )}
      <p className="text-xs text-muted-foreground">
        업데이트: {new Date(note.updatedAt).toLocaleString("ko-KR")}
      </p>
    </Card>
  );
}
