import { TimeProtectionReview } from "./time-protection-review";
import { useId, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, RefreshCw, Search, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { TarotistCustomerBlocks } from "@/components/tarotist-customer-blocks";
import { TarotistDateSchedule } from "@/components/tarotist-date-schedule";
import { blockReasons } from "@/lib/availability-management";
import { useCommunityLoad } from "@/lib/use-community-load";
import {
  reviewSummary,
  reviewList,
  decideMiss,
  directory,
  discipline,
  moderationMessage,
  type Action,
  type Decision,
  type DirectoryFilter,
  type MissReview,
  type ReviewFilter,
  type Subject,
  type CustomerRecord,
  type TeacherRecord,
} from "@/lib/consult-moderation";

const tile = "space-y-3 rounded-2xl border border-gold/20 bg-card/60 p-4 sm:p-5";
const hint = "text-sm leading-relaxed text-muted-foreground";
const statusLabels = {
  open: "검토 대기",
  refund_pending: "송금 대기",
  refunded: "환불 완료",
  closed: "검토 종료",
  all: "전체",
};
const kinds = {
  unanswered: "수락 대기 만료",
  teacher_absent: "선생님 미입장",
  both_absent: "두 사람 모두 미입장",
};
const decisions = {
  close: "검토 종료",
  approve_refund: "전액 환불 승인",
  record_refund: "송금 완료 기록",
};
const actions = { warn: "경고", suspend: "기간 정지", lift: "정지 해제" };
const filters = {
  teachers: "전체 선생님",
  blocked: "차단 내역 있음",
  restricted: "접수 정지 중",
  customers: "고객 차단·제재",
};
const dateFormat = new Intl.DateTimeFormat("ko-KR", {
  timeZone: "Asia/Seoul",
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});
const stamp = (s: string) => dateFormat.format(new Date(s));
const money = (n: number) => n.toLocaleString("ko-KR") + "원";
const suffix = (id: string) => "…" + id.slice(-6);

type Task =
  | { kind: "miss"; row: MissReview; action: Decision }
  | { kind: "discipline"; subject: Subject; state: TeacherRecord | CustomerRecord; action: Action };
type Ask = (task: Task) => void;

function ConfirmAction({
  actor,
  task,
  onCancel,
  onSaved,
  onRefresh,
  restoreFocus,
}: {
  actor: string;
  task: Task;
  onCancel: () => void;
  onSaved: (message: string) => void;
  onRefresh: () => void;
  restoreFocus: () => void;
}) {
  const [note, setNote] = useState(""),
    [days, setDays] = useState(""),
    [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false),
    [problem, setProblem] = useState("");
  const sending = useRef(false);
  const [nonce] = useState(() => crypto.randomUUID());
  const limit = task.kind === "miss" ? 500 : 300;
  const duration = task.action === "suspend";
  const daysHint = useId();
  const noteHint = useId();
  const count = Array.from(note.trim()).length;
  const noteValid = count >= 5 && count <= limit && Array.from(note.replace(/\s/g, "")).length >= 3;
  const daysValid = !duration || (/^\d+$/.test(days) && Number(days) >= 1 && Number(days) <= 30);
  const valid = agreed && noteValid && daysValid;
  let title: string, info: string, confirmation: string;
  if (task.kind === "miss") {
    const { row, action } = task;
    title = action === "close" && row.amount ? "환불 없이 종료" : decisions[action];
    info =
      row.counselorName +
      " 선생님 · " +
      row.customerName +
      " " +
      suffix(row.customerId) +
      " · " +
      stamp(row.occurredAt) +
      " · " +
      money(row.amount) +
      (row.bookingId ? " · 예약 " + suffix(row.bookingId) : "");
    confirmation =
      action === "approve_refund"
        ? "실제 입금 내역과 미진행 사유를 확인했습니다. 예약을 취소하고 전액을 송금 대기로 등록합니다. 돈은 자동으로 이체되지 않습니다."
        : action === "record_refund"
          ? "고객에게 전액을 이미 송금했고 이체 내역을 확인했습니다. 이 버튼은 완료 사실만 기록합니다."
          : row.amount
            ? "환불하지 않는 사유를 확인했습니다. 이 건은 검토 목록에서 종료됩니다."
            : "결제 전 대기가 만료된 건을 확인했습니다. 별도 제재는 적용되지 않습니다.";
  } else {
    const isTeacher = task.subject.kind === "teacher";
    title = actions[task.action];
    info = task.subject.label + (isTeacher ? " 선생님" : " 고객") + " " + suffix(task.subject.id);
    confirmation =
      task.action === "lift"
        ? "제한을 지금 해제합니다. 개별 차단은 유지됩니다."
        : task.action === "warn"
          ? "위반 사실을 직접 확인했습니다. 당사자에게 경고만 전달하며 이용은 제한하지 않습니다."
          : isTeacher
            ? "위반 사실을 확인했습니다. 실시간 접수를 닫고 대기 요청을 종료합니다. 수락한 상담과 기존 예약은 유지됩니다."
            : "위반 사실을 확인했습니다. 모든 선생님에게 새로 실시간 상담을 신청하는 기능만 제한합니다. 기존 신청과 예약은 유지됩니다.";
  }
  async function submit() {
    if (!valid || sending.current) return;
    sending.current = true;
    setBusy(true);
    setProblem("");
    try {
      if (task.kind === "miss") {
        await decideMiss(actor, task.row, task.action, note, agreed);
        onSaved(
          task.action === "approve_refund"
            ? "예약을 취소했어요. 입금·환불 대조에서 송금 담당을 지정해 주세요."
            : task.action === "record_refund"
              ? "환불 완료를 기록했어요."
              : "검토를 종료했어요.",
        );
      } else {
        await discipline(actor, task.subject, {
          action: task.action,
          reason: note,
          days: duration ? Number(days) : null,
          expected: task.state.revision,
          nonce,
        });
        onSaved(task.subject.label + " · " + title + " 조치를 기록했어요.");
      }
    } catch (error) {
      setAgreed(false);
      setProblem(moderationMessage(error));
      setBusy(false);
      sending.current = false;
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !sending.current) onCancel();
      }}
    >
      <DialogContent
        className="max-h-[90dvh] w-[calc(100%-2rem)] overflow-y-auto rounded-2xl p-5"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          restoreFocus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className="break-words">{info}</DialogDescription>
        </DialogHeader>
        <fieldset disabled={busy} className="min-w-0 space-y-4">
          {duration && (
            <label className="block text-sm">
              정지 일수 (1~30일)
              <Input
                type="number"
                inputMode="numeric"
                required
                aria-describedby={daysHint}
                aria-invalid={!daysValid && (days !== "" || agreed)}
                min={1}
                max={30}
                value={days}
                className="mt-1"
                onChange={(e) => {
                  setDays(e.target.value);
                  setAgreed(false);
                }}
              />
            </label>
          )}
          {duration && (
            <p
              id={daysHint}
              role="status"
              className={daysValid ? hint : "text-sm text-destructive"}
            >
              {daysValid
                ? `정지를 확정하면 오늘부터 ${Number(days)}일 동안 적용돼요.`
                : (days !== "" || agreed) && "정지 기간을 1~30 사이의 정수로 입력해 주세요."}
            </p>
          )}
          <label className="block text-sm">
            {task.kind === "miss" ? "관리자 전용 처리 사유" : "당사자에게 전달할 사유"} (5~{limit}
            자)
            <Textarea
              className="mt-1 min-h-24"
              required
              aria-describedby={noteHint}
              aria-invalid={!noteValid && (note !== "" || agreed)}
              maxLength={limit}
              value={note}
              onChange={(e) => {
                setNote(e.target.value);
                setAgreed(false);
              }}
            />
          </label>
          <div id={noteHint} className={hint}>
            <p>개인정보와 계좌번호는 적지 마세요.</p>
            <p className={!noteValid && (note || agreed) ? "text-destructive" : undefined}>
              {note.length}/{limit}자 · 앞뒤 공백을 뺀 5자 이상, 공백이 아닌 글자 3자 이상
            </p>
          </div>
          <label className="flex items-start gap-2 text-sm leading-relaxed">
            <input
              type="checkbox"
              required
              checked={agreed}
              className="mt-1 size-4 shrink-0 accent-amber-500"
              onChange={(e) => setAgreed(e.target.checked)}
            />
            {confirmation}
          </label>
        </fieldset>
        {problem && (
          <div className="space-y-2">
            <p role="alert" className="text-sm text-destructive">
              {problem}
            </p>
            <Button variant="outline" onClick={onRefresh} disabled={busy}>
              <RefreshCw /> 창 닫고 내역 새로고침
            </Button>
          </div>
        )}
        <DialogFooter className="gap-2">
          <Button variant="outline" disabled={busy} onClick={onCancel}>
            돌아가기
          </Button>
          <Button
            variant={
              duration || (task.kind === "miss" && task.action === "close" && !!task.row.amount)
                ? "destructive"
                : "gold"
            }
            disabled={busy || !valid}
            onClick={() => void submit()}
          >
            {busy ? "처리 중…" : title + " 확정"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function CaseCard({ row, ask, show }: { row: MissReview; ask: Ask; show: (s: Subject) => void }) {
  return (
    <article className={tile}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-medium text-gold">
          {kinds[row.kind]} · {statusLabels[row.status]}
        </span>
        <time className={hint} dateTime={row.occurredAt}>
          {stamp(row.occurredAt)}
        </time>
      </div>
      <h2 className="break-words font-semibold">
        {row.counselorName} 선생님 · {row.customerName}{" "}
        <span className={hint}>{suffix(row.customerId)}</span>
      </h2>
      {row.kind === "unanswered" ? (
        <p className={hint}>결제 없이 종료됐어요. 앞선 상담으로 대기가 길어졌을 수 있어요.</p>
      ) : (
        <div className="space-y-1 rounded-xl bg-background/60 p-3 text-sm">
          <p className="font-medium">
            {row.guestJoined ? "손님 입장" : "손님 미입장"} · 선생님 미입장 · {money(row.amount)}
          </p>
          <p className={hint}>
            {row.status === "open"
              ? (row.guestJoined
                  ? "손님만 입장한 채 상담 시간이 끝났어요."
                  : "양쪽 모두 입장 기록이 없어요. 양측 사정을 먼저 확인하세요.") +
                " 입금 보고와 실제 수취 내역을 대조하세요."
              : row.status === "refund_pending"
                ? "환불이 승인됐어요. 담당을 지정하고 은행 내역을 대조해 주세요."
                : statusLabels[row.status]}
          </p>
        </div>
      )}
      <details className={hint}>
        <summary className="cursor-pointer">신청·입금 정보와 처리 기록</summary>
        <div className="mt-2 space-y-1 break-all">
          <p>신청 · {stamp(row.requestedAt)}</p>
          {row.acceptedAt && <p>수락 · {stamp(row.acceptedAt)}</p>}
          {row.reportedAt && (
            <p>
              입금 보고 · {stamp(row.reportedAt)} · 입금자명 {row.depositor || "미입력"}
            </p>
          )}
          <p>신청 번호 {row.id}</p>
          {row.bookingId && <p>예약 번호 {row.bookingId}</p>}
          {row.history.map((h) => (
            <div className="mt-1 border-t pt-2" key={h.action}>
              <p>
                {decisions[h.action]} · {stamp(h.reviewedAt)} · 관리자 {suffix(h.reviewerId)}
              </p>
              <p>{h.reason}</p>
            </div>
          ))}
          {!row.history.length && <p>아직 처리 전이에요.</p>}
        </div>
      </details>
      <div className="flex flex-wrap gap-2">
        {row.status === "open" && row.kind !== "unanswered" && (
          <Button
            variant="gold"
            size="sm"
            onClick={() => ask({ kind: "miss", row, action: "approve_refund" })}
          >
            전액 환불 승인
          </Button>
        )}
        {row.status === "refund_pending" && row.bookingId && (
          <a
            className="inline-flex min-h-11 items-center rounded-lg bg-gold px-3 font-semibold text-background"
            href={"/admin#cash-" + row.bookingId}
          >
            송금 담당 지정 · 완료 기록
          </a>
        )}
        {row.status === "open" && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => ask({ kind: "miss", row, action: "close" })}
          >
            {row.amount ? "환불 없이 종료" : "검토 종료"}
          </Button>
        )}
        <Button
          variant="ghost"
          size="sm"
          onClick={() =>
            show({
              kind: "teacher",
              id: row.counselorId,
              label: row.counselorName,
              ownerId: row.ownerId,
            })
          }
        >
          선생님 이력·조치 <ChevronRight />
        </Button>
      </div>
    </article>
  );
}

function TeacherSummary({ actor, id, owner }: { actor: string; id: string; owner: string }) {
  const load = useCommunityLoad(
    [actor, id, owner].join(":"),
    true,
    () => reviewSummary(actor, id, owner),
    false,
    false,
    moderationMessage,
  );
  const stats = load.data;
  if (!stats) return <LoadStatus result={load} />;
  return (
    <div className="rounded-xl bg-background/60 p-3 text-sm">
      <p className="mb-1 font-semibold">최근 30일 · 검토 종료 건 포함</p>
      <p>
        수락 대기 만료 {stats.unanswered}건 · 손님만 입장 {stats.teacherAbsent}건 · 양쪽 미입장{" "}
        {stats.bothAbsent}건
      </p>
    </div>
  );
}
function SubjectView({
  actor,
  subject,
  ask,
  show,
  revision,
}: {
  actor: string;
  subject: Subject;
  ask: Ask;
  show: (s: Subject) => void;
  revision: number;
}) {
  const info = useCommunityLoad(
    [actor, subject.kind, subject.id, revision].join(":"),
    true,
    () => discipline(actor, subject),
    false,
    false,
    moderationMessage,
  );
  const state = info.data;
  const [schedule, setSchedule] = useState(false);
  if (!state) return <LoadStatus result={info} />;
  const isTeacher = "counselorId" in state;
  const canAct = isTeacher
    ? !!state.ownerId && actor !== state.ownerId
    : actor !== state.customerId && (state.sources.length > 0 || !!state.activeUntil);
  const label = isTeacher ? subject.label : state.label;
  const owner = subject.kind === "teacher" ? subject : { ...subject, label };
  return (
    <div className="space-y-4">
      <section className={tile}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="break-words font-display text-xl">
            {label} {isTeacher ? "선생님" : "고객"}{" "}
            <span className={hint}>{suffix(subject.id)}</span>
          </h2>
          <Button variant="ghost" size="sm" onClick={info.reload}>
            <RefreshCw />
            새로고침
          </Button>
        </div>
        {state.activeUntil ? (
          <p className="text-sm text-gold">
            신규 실시간 {isTeacher ? "접수" : "신청"} 정지 · {stamp(state.activeUntil)}까지
          </p>
        ) : (
          <p className={hint}>현재 실시간 이용 정지 없음 · 조치 이력 {state.revision}건</p>
        )}
        {isTeacher && state.ownerId && (
          <TeacherSummary actor={actor} id={state.counselorId} owner={state.ownerId} />
        )}
        {!isTeacher && (
          <div className="space-y-2">
            <h3 className="font-medium">현재 차단 사유</h3>
            {state.sources.map((s) => (
              <div key={s.channel + s.counselorId} className="rounded-lg border p-3 text-sm">
                <p>
                  {s.name} 선생님 ·{" "}
                  {s.channel === "inquiry"
                    ? "문의 발신 제한"
                    : "예약 차단 · " +
                      (blockReasons[s.category as keyof typeof blockReasons] ?? "기타")}
                </p>
                <p className="mt-1 whitespace-pre-wrap break-words">{s.note}</p>
                <p className={hint}>{stamp(s.updatedAt)}</p>
              </div>
            ))}
            {!state.sources.length && (
              <p className={hint}>현재 차단 내역이 없어 추가 제재는 할 수 없어요.</p>
            )}
          </div>
        )}
        <p className={hint}>
          {isTeacher
            ? "미응답과 미입장 기록만으로 귀책을 단정할 수 없어요."
            : "개별 차단은 제재 사유로 자동 인정되지 않아요."}{" "}
          사실관계를 확인한 뒤 조치하세요. 정지는 신규 실시간 {isTeacher ? "접수" : "신청"}에만
          적용돼요.
        </p>
        {canAct ? (
          <div className="flex flex-wrap gap-2">
            {(state.activeUntil ? (["lift"] as const) : (["warn", "suspend"] as const)).map(
              (action) => (
                <Button
                  variant="outline"
                  key={action}
                  onClick={() => ask({ kind: "discipline", subject: owner, state, action })}
                >
                  {action === "warn"
                    ? "경고 보내기"
                    : action === "lift"
                      ? "정지 해제"
                      : "신규 실시간 " + (isTeacher ? "접수" : "신청") + " 정지"}
                </Button>
              ),
            )}
          </div>
        ) : isTeacher ? (
          <p className={hint}>본인 또는 계정이 연결되지 않은 프로필은 조치할 수 없어요.</p>
        ) : null}
        {!!state.events.length && (
          <ol className="divide-y border-t">
            {state.events.map((event) => (
              <li className="space-y-1 py-3 text-sm" key={event.id}>
                <p className="text-gold">
                  {actions[event.action]} · {stamp(event.createdAt)}
                  {event.until && " ~ " + stamp(event.until)}
                </p>
                <p className="whitespace-pre-wrap break-words">{event.reason}</p>
                {event.actorId && <p className={hint}>관리자 {suffix(event.actorId)}</p>}
              </li>
            ))}
          </ol>
        )}
        {state.revision > state.events.length && (
          <p className={hint}>최근 {state.events.length}건을 표시해요.</p>
        )}
      </section>
      {isTeacher && (
        <>
          <TarotistCustomerBlocks
            tarotistId={subject.id}
            adminReview
            onReviewCustomer={(id) => show({ kind: "customer", id, label: "고객" })}
          />
          <section className={tile}>
            <h2 className="font-semibold">
              선생님이 문의를 차단한 고객 · {state.inquiryBlockCount}명
            </h2>
            <p className={hint}>
              개인 안전을 위한 문의 발신 제한은 선생님이 직접 해제해요. 예약 차단과 별도로
              관리합니다.
            </p>
            {state.inquiryBlocks.map((row) => (
              <div key={row.customerId} className="space-y-2 border-t pt-3 text-sm">
                <p>
                  {row.label} · {stamp(row.updatedAt)}
                </p>
                <p className="break-words">{row.reason}</p>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => show({ kind: "customer", id: row.customerId, label: row.label })}
                >
                  고객 차단 사유·제재 검토
                </Button>
              </div>
            ))}
            {state.inquiryBlockCount > state.inquiryBlocks.length && (
              <p className={hint}>
                최근 100명만 표시해요. 전체 대상은 고객 차단·제재 목록에서 검색할 수 있어요.
              </p>
            )}
          </section>
          <Button variant="outline" aria-expanded={schedule} onClick={() => setSchedule(!schedule)}>
            선생님 일정 {schedule ? "닫기" : "보기"}
          </Button>
          {schedule && <TarotistDateSchedule tarotistId={subject.id} />}
        </>
      )}
    </div>
  );
}

function LoadStatus({
  result,
}: {
  result: { loading: boolean; error: string | null; reload: () => void };
}) {
  if (result.loading)
    return (
      <p role="status" className={hint}>
        내역을 불러오고 있어요.
      </p>
    );
  if (result.error)
    return (
      <div role="alert" className={tile}>
        <p>{result.error}</p>
        <Button variant="outline" onClick={result.reload}>
          새로고침
        </Button>
      </div>
    );
  return null;
}

export function ConsultReview({ actor }: { actor: string }) {
  const [area, setArea] = useState<"cases" | "teachers" | "customers">("cases");
  const [filter, setFilter] = useState<ReviewFilter>("open"),
    [group, setGroup] = useState<DirectoryFilter>("teachers");
  const [search, setSearch] = useState(""),
    [draft, setDraft] = useState(""),
    [offset, setOffset] = useState(0);
  const [trail, setTrail] = useState<Subject[]>([]),
    [task, setTask] = useState<Task | null>(null);
  const [revision, refresh] = useState(0),
    [message, setMessage] = useState("");
  const current = trail.at(-1);
  const isCases = area === "cases";
  const query = area === "customers" ? "customers" : group;
  const reviews = useCommunityLoad(
    [actor, filter, offset, revision].join(":"),
    !current && isCases,
    () => reviewList(actor, filter, offset),
    false,
    false,
    moderationMessage,
  );
  const people = useCommunityLoad(
    [actor, query, search, offset, revision].join(":"),
    !current && !isCases,
    () => directory(actor, query, search, offset),
    false,
    false,
    moderationMessage,
  );
  const result = isCases ? reviews : people;
  const top = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  function ask(task: Task) {
    opener.current =
      document.activeElement instanceof HTMLButtonElement ? document.activeElement : null;
    setTask(task);
  }
  function focusTop() {
    top.current?.focus();
  }
  function show(s: Subject) {
    setTrail((t) => [...t, s]);
    setMessage("");
    focusTop();
  }
  function changeArea(a: typeof area) {
    if (a === area) return;
    setArea(a);
    setMessage("");
    setOffset(0);
    setDraft("");
    setSearch("");
    setGroup("teachers");
    setFilter("open");
  }
  function refreshAfterDialog(text = "") {
    opener.current = null;
    setMessage(text);
    setTask(null);
    refresh((n) => n + 1);
    if (text && !current) setOffset(0);
  }
  return (
    <div ref={top} tabIndex={-1} className="space-y-4 outline-none [overflow-wrap:anywhere]">
      {current ? (
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            setTrail((t) => t.slice(0, -1));
            setMessage("");
            focusTop();
          }}
        >
          <ChevronLeft />
          {trail.length > 1 ? "선생님 이력으로" : isCases ? "미응답·환불로" : "목록으로"} 돌아가기
        </Button>
      ) : (
        <div
          role="group"
          aria-label="실시간 상담 관리 항목"
          className="grid grid-cols-3 gap-1 rounded-xl border border-gold/15 bg-card p-1"
        >
          {(["cases", "teachers", "customers"] as const).map((a, i) => (
            <Button
              key={a}
              variant={a === area ? "gold" : "ghost"}
              aria-pressed={a === area}
              className="px-1"
              onClick={() => changeArea(a)}
            >
              {["미응답·환불", "선생님 관리", "고객 차단·제재"][i]}
            </Button>
          ))}
        </div>
      )}
      {!current && isCases && <TimeProtectionReview actorId={actor} />}
      {message && (
        <p
          className="flex items-start gap-2 rounded-lg bg-gold/10 p-3 text-sm text-gold"
          role="status"
        >
          <ShieldCheck className="size-5 shrink-0" />
          {message}
        </p>
      )}
      {current ? (
        <SubjectView
          key={current.kind + current.id}
          actor={actor}
          subject={current}
          revision={revision}
          ask={ask}
          show={show}
        />
      ) : (
        <>
          <p className={hint}>
            {isCases
              ? "수락 대기가 만료되거나 입금 보고 후 선생님이 입장하지 않은 채 종료된 상담을 확인해요. 환불과 제재는 각각 검토해 주세요."
              : area === "teachers"
                ? "선생님별로 고객을 차단한 사유와 일정을 확인하고 경고·접수 정지를 관리해요."
                : "선생님이 예약이나 문의를 차단한 고객과 이전에 조치한 고객을 확인해요."}
          </p>
          {!isCases && (
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                setOffset(0);
                setSearch(draft.trim());
                setMessage("");
              }}
            >
              <Input
                type="search"
                className="min-w-0"
                aria-label="이름 또는 식별 번호"
                placeholder="이름 또는 식별 번호"
                maxLength={80}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
              />
              <Button type="submit" variant="outline">
                <Search />
                검색
              </Button>
            </form>
          )}
          <div className="flex flex-wrap items-center gap-2">
            {area !== "customers" && (
              <select
                className="min-h-11 rounded-lg border border-gold/30 bg-background px-3 text-sm"
                aria-label={isCases ? "처리 상태" : "선생님 필터"}
                value={isCases ? filter : group}
                onChange={(e) => {
                  setOffset(0);
                  setMessage("");
                  if (isCases) setFilter(e.target.value as ReviewFilter);
                  else setGroup(e.target.value as DirectoryFilter);
                }}
              >
                {Object.entries(isCases ? statusLabels : filters)
                  .filter(([k]) => k !== "customers")
                  .map(([k, label]) => (
                    <option key={k} value={k}>
                      {label}
                    </option>
                  ))}
              </select>
            )}
            <span className={hint}>한국 시간</span>
            <Button
              size="sm"
              variant="ghost"
              className="ml-auto"
              onClick={() => {
                setMessage("");
                result.reload();
              }}
            >
              <RefreshCw />
              새로고침
            </Button>
          </div>
          <LoadStatus result={result} />
          {result.data && !result.data.items.length && (
            <p className={tile}>
              {isCases ? "해당 상태의 상담이 없어요." : "조건에 맞는 대상이 없어요."}
            </p>
          )}
          {reviews.data?.items.map((row) => (
            <CaseCard row={row} key={row.id} ask={ask} show={show} />
          ))}
          {people.data?.items.map((row) => (
            <button
              key={row.id}
              className="flex w-full items-center justify-between gap-3 rounded-xl border border-gold/20 bg-card p-4 text-left hover:border-gold/60"
              onClick={() =>
                show(
                  area === "teachers"
                    ? { kind: "teacher", id: row.id, ownerId: row.ownerId, label: row.label }
                    : { kind: "customer", id: row.id, label: row.label },
                )
              }
            >
              <span className="min-w-0 space-y-1">
                <span className="block font-semibold">
                  {row.label} <span className={hint}>{suffix(row.id)}</span>
                </span>
                <span className={"block " + hint}>
                  예약 차단 {row.bookingBlocks}건 · 문의 차단 {row.inquiryBlocks}건
                </span>
                {row.activeUntil && (
                  <span className="block text-sm text-gold">
                    실시간 정지 · {stamp(row.activeUntil)}까지
                  </span>
                )}
              </span>
              <ChevronRight className="size-5 shrink-0 text-gold" />
            </button>
          ))}
          {(offset > 0 || result.data?.hasMore) && (
            <div className="flex items-center justify-between">
              <Button
                variant="outline"
                disabled={!offset || result.loading}
                onClick={() => {
                  setOffset(offset - 30);
                  focusTop();
                }}
              >
                이전
              </Button>
              <span>{1 + offset / 30} 페이지</span>
              <Button
                variant="outline"
                disabled={!result.data?.hasMore}
                onClick={() => {
                  setOffset(offset + 30);
                  focusTop();
                }}
              >
                다음
              </Button>
            </div>
          )}
        </>
      )}
      {task && (
        <ConfirmAction
          actor={actor}
          task={task}
          onCancel={() => setTask(null)}
          onSaved={refreshAfterDialog}
          onRefresh={() => refreshAfterDialog()}
          restoreFocus={() => {
            if (opener.current?.isConnected) opener.current.focus();
            else focusTop();
          }}
        />
      )}
    </div>
  );
}
