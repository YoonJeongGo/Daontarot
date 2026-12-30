import { useEffect, useRef, useState, type FormEvent } from "react";
import { Trash2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import type { Tables } from "@/integrations/supabase/types";
import { generateSlots } from "@/lib/booking-slots";
import { safeActionError } from "@/lib/action-error";
import { WEEKDAY_LABELS } from "@/lib/format-booking-date";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "./ui/alert-dialog";
import { Button } from "./ui/button";
import { Input } from "./ui/input";

export type AvailabilityRow = Omit<Tables<"tarotist_availability">, "created_at" | "updated_at">;
type Draft = Omit<AvailabilityRow, "id" | "tarotist_id" | "is_active">;
const initial: Draft = {
  day_of_week: 1,
  start_time: "10:00",
  end_time: "18:00",
  slot_duration_min: 60,
};
const field =
  "mt-1 min-h-11 min-w-0 w-full rounded-md border border-gold/20 bg-background px-2 text-base";
const describe = (row: Draft) =>
  `${WEEKDAY_LABELS[row.day_of_week]}요일 ${row.start_time.slice(0, 5)}~${row.end_time.slice(0, 5)}`;

function WeeklyForm({
  row,
  busy,
  disabled = false,
  onCancel,
  onSave,
}: {
  row?: AvailabilityRow;
  busy: boolean;
  disabled?: boolean;
  onCancel?: () => void;
  onSave: (draft: Draft) => void;
}) {
  const [draft, setDraft] = useState<Draft>(() =>
    row
      ? {
          day_of_week: row.day_of_week,
          start_time: row.start_time.slice(0, 5),
          end_time: row.end_time.slice(0, 5),
          slot_duration_min: row.slot_duration_min,
        }
      : initial,
  );
  const start = useRef<HTMLInputElement>(null);
  const end = useRef<HTMLInputElement>(null);
  const invalid =
    !draft.start_time || !draft.end_time
      ? "시작과 종료 시각을 모두 입력해 주세요."
      : draft.end_time <= draft.start_time
        ? "종료 시각은 시작 시각보다 늦어야 해요."
        : !generateSlots(draft.start_time, draft.end_time, draft.slot_duration_min).length
          ? "30분 상담을 받을 수 있도록 운영시간을 30분 이상으로 설정해 주세요."
          : "";
  const errorId = "weekly-error-" + (row?.id ?? "new");
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (invalid) {
      (!draft.start_time ? start : end).current?.focus();
      return;
    }
    onSave(draft);
  }
  return (
    <form
      aria-label={row ? describe(row) + " 수정" : "주간 가용시간 추가"}
      onSubmit={submit}
      noValidate
    >
      <fieldset
        disabled={busy || disabled}
        className="grid min-w-0 grid-cols-2 gap-3 text-sm sm:grid-cols-4"
      >
        <label className="min-w-0">
          요일
          <select
            autoFocus={!!row}
            className={field}
            value={draft.day_of_week}
            onChange={(e) => setDraft({ ...draft, day_of_week: Number(e.target.value) })}
          >
            {WEEKDAY_LABELS.map((name, i) => (
              <option key={i} value={i}>
                {name}요일
              </option>
            ))}
          </select>
        </label>
        <label className="min-w-0">
          예약 시작 간격
          <select
            className={field}
            value={draft.slot_duration_min}
            onChange={(e) => setDraft({ ...draft, slot_duration_min: Number(e.target.value) })}
          >
            {[...new Set([30, 60, 90, row?.slot_duration_min ?? 60])].map((step) => (
              <option key={step} value={step}>
                {step}분
              </option>
            ))}
          </select>
        </label>
        <label className="min-w-0">
          시작 시각
          <Input
            ref={start}
            type="time"
            required
            className={field}
            value={draft.start_time}
            aria-invalid={!draft.start_time}
            aria-describedby={invalid ? errorId : undefined}
            onChange={(e) => setDraft({ ...draft, start_time: e.target.value })}
          />
        </label>
        <label className="min-w-0">
          종료 시각
          <Input
            ref={end}
            type="time"
            required
            className={field}
            value={draft.end_time}
            aria-invalid={!!draft.start_time && !!invalid}
            aria-describedby={invalid ? errorId : undefined}
            onChange={(e) => setDraft({ ...draft, end_time: e.target.value })}
          />
        </label>
        {invalid && (
          <p id={errorId} role="alert" className="col-span-full">
            {invalid}
          </p>
        )}
        <div className="col-span-full flex flex-wrap justify-end gap-2">
          {row && (
            <Button type="button" variant="outline" onClick={onCancel}>
              수정 취소
            </Button>
          )}
          <Button type="submit" variant="gold">
            {busy ? "저장 중…" : row ? "변경 저장" : "가용시간 추가"}
          </Button>
        </div>
      </fieldset>
    </form>
  );
}

export function TeacherWeeklyAvailability({
  tarotistId,
  rows,
  onChange,
}: {
  tarotistId: string;
  rows: AvailabilityRow[];
  onChange: (rows: AvailabilityRow[]) => void;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const lock = useRef(false);
  const active = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const restoreFocus = useRef<string | null>(null);
  useEffect(() => {
    if (editing || deleting || busy || !restoreFocus.current) return;
    const target = document.getElementById(restoreFocus.current);
    (target ?? heading.current)?.focus();
    restoreFocus.current = null;
  }, [busy, editing, deleting]);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  function clearFeedback() {
    setError("");
    setMessage("");
  }
  async function write(
    ...[row, patch]: [null, Draft] | [AvailabilityRow, Draft | { is_active: boolean } | null]
  ) {
    if (lock.current) return;
    lock.current = true;
    setBusy(row?.id ?? "new");
    clearFeedback();
    try {
      const table = supabase.from("tarotist_availability");
      if (row && !patch) {
        const { data, error } = await table
          .delete()
          .eq("id", row.id)
          .eq("tarotist_id", tarotistId)
          .select("id")
          .single();
        if (!active.current) return;
        if (error || data?.id !== row.id) throw error;
        onChange(rows.filter((item) => item.id !== row.id));
        setDeleting(null);
        setMessage(describe(row) + " 가용시간을 삭제했어요.");
        restoreFocus.current = "teacher-weekly-title";
      } else if (patch) {
        const query = row
          ? table.update(patch).eq("id", row.id).eq("tarotist_id", tarotistId)
          : table.insert({ ...patch, tarotist_id: tarotistId, is_active: true });
        const { data, error } = await query.select().single();
        if (!active.current) return;
        if (error || !data || data.tarotist_id !== tarotistId || (row && data.id !== row.id))
          throw error;
        onChange(
          [...rows.filter((item) => item.id !== data.id), data].sort(
            (a, b) => a.day_of_week - b.day_of_week || a.start_time.localeCompare(b.start_time),
          ),
        );
        setEditing(null);
        setMessage(describe(data) + (row ? " 가용시간을 변경했어요." : " 가용시간을 추가했어요."));
      }
    } catch (cause) {
      if (active.current)
        setError(
          safeActionError(
            cause,
            "변경 결과를 확인하지 못했어요. 일정을 새로고침한 뒤 확인해 주세요.",
          ),
        );
    } finally {
      lock.current = false;
      if (active.current) setBusy(null);
    }
  }
  return (
    <section
      id="teacher-weekly"
      tabIndex={-1}
      aria-labelledby="teacher-weekly-title"
      className="mb-6 scroll-mt-24 space-y-4 rounded-2xl border border-gold/20 bg-card/40 p-4 sm:p-5"
    >
      <h2
        ref={heading}
        id="teacher-weekly-title"
        tabIndex={-1}
        className="font-display text-lg font-semibold"
      >
        주간 가용시간
      </h2>
      <p className="text-sm text-muted-foreground">
        한국 시간 기준으로 매주 반복돼요. 오전 10시부터 60분 간격으로 열면 고객은 10시, 11시,
        12시처럼 한 시간 단위로 시작 시각을 선택할 수 있어요.
      </p>
      <WeeklyForm
        disabled={!!editing || (!!busy && busy !== "new")}
        busy={busy === "new"}
        onSave={(draft) => void write(null, draft)}
      />
      <h3 className="border-t pt-4 font-medium">등록된 가용시간 ({rows.length})</h3>
      {message && (
        <p role="status" className="text-sm text-gold">
          {message}
        </p>
      )}
      {error && !deleting && (
        <p role="alert" className="text-sm">
          {error}
        </p>
      )}
      {!rows.length && (
        <p className="text-sm text-muted-foreground">
          등록한 시간이 없어요. 위에서 요일과 시간을 선택해 주세요.
        </p>
      )}
      {rows.map((row) => {
        const name = describe(row);
        return (
          <div key={row.id} className="space-y-3 rounded-xl border p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm">
                <strong>{name}</strong> · {row.slot_duration_min}분 간격 ·{" "}
                {row.is_active ? "활성" : "비활성"}
              </p>
              {editing !== row.id && (
                <div className="flex flex-wrap gap-1">
                  <Button
                    type="button"
                    variant="outline"
                    id={"weekly-edit-" + row.id}
                    size="sm"
                    disabled={!!busy || !!editing}
                    aria-label={name + " 수정"}
                    onClick={() => {
                      clearFeedback();
                      restoreFocus.current = "weekly-edit-" + row.id;
                      setEditing(row.id);
                    }}
                  >
                    수정
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={!!busy || !!editing}
                    aria-label={name + (row.is_active ? " 비활성화" : " 활성화")}
                    onClick={() => void write(row, { is_active: !row.is_active })}
                  >
                    {busy === row.id && !deleting
                      ? "변경 중…"
                      : row.is_active
                        ? "비활성화"
                        : "활성화"}
                  </Button>
                  <AlertDialog
                    open={deleting === row.id}
                    onOpenChange={(open) => {
                      if (lock.current) return;
                      clearFeedback();
                      setDeleting(open ? row.id : null);
                    }}
                  >
                    <AlertDialogTrigger asChild>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        aria-label={name + " 삭제"}
                        disabled={!!busy || !!editing}
                      >
                        <Trash2 aria-hidden /> 삭제
                      </Button>
                    </AlertDialogTrigger>
                    <AlertDialogContent>
                      <AlertDialogHeader>
                        <AlertDialogTitle>주간 가용시간을 삭제할까요?</AlertDialogTitle>
                        <AlertDialogDescription>
                          매주 {name} 시간대를 삭제하면 되돌릴 수 없어요. 잠시 예약을 중단하려면
                          비활성화를 선택해 주세요.
                        </AlertDialogDescription>
                      </AlertDialogHeader>
                      {error && (
                        <p role="alert" className="text-sm">
                          {error}
                        </p>
                      )}
                      <AlertDialogFooter>
                        <AlertDialogCancel disabled={!!busy}>취소</AlertDialogCancel>
                        <Button
                          type="button"
                          variant="destructive"
                          disabled={!!busy}
                          onClick={() => void write(row, null)}
                        >
                          {busy ? "삭제 중…" : "가용시간 삭제"}
                        </Button>
                      </AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                </div>
              )}
            </div>
            {editing === row.id && (
              <WeeklyForm
                row={row}
                busy={busy === row.id}
                onCancel={() => {
                  clearFeedback();
                  setEditing(null);
                }}
                onSave={(draft) => void write(row, draft)}
              />
            )}
          </div>
        );
      })}
    </section>
  );
}
