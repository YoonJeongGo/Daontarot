import { useCallback, useEffect, useRef, useState } from "react";
import { safeActionError } from "@/lib/action-error";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { kstParts } from "@/lib/booking-slots";
import {
  listScheduleExceptions,
  saveScheduleException,
  removeScheduleException,
  type ScheduleException,
  type ExceptionKind,
  type ScheduleConflict,
  type AuditEntry,
} from "@/lib/availability-management";

const kindLabel = { closed: "전체 휴무", override: "운영시간 대체", blocked: "일부 시간 차단" };
export function TarotistDateSchedule({
  tarotistId,
  initialDate,
}: {
  tarotistId: string;
  initialDate?: string;
}) {
  const [date, setDate] = useState(() => initialDate ?? kstParts().dateKey);
  const [kind, setKind] = useState<ExceptionKind>("closed");
  const [start, setStart] = useState("10:00"),
    [end, setEnd] = useState("18:00");
  const [step, setStep] = useState(30),
    [reason, setReason] = useState("");
  const [rows, setRows] = useState<ScheduleException[]>([]),
    [history, setHistory] = useState<AuditEntry[]>([]);
  const [editing, setEditing] = useState<ScheduleException | null>(null);
  const [conflicts, setConflicts] = useState<ScheduleConflict[]>([]);
  const [loading, setLoading] = useState(true),
    [saving, setSaving] = useState(false);
  const [error, setError] = useState(""),
    [message, setMessage] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const generation = useRef(0),
    pendingId = useRef<string | null>(null);
  const invalidate = useCallback(() => {
    generation.current += 1;
  }, []);
  const reload = useCallback(async () => {
    const request = ++generation.current;
    setLoading(true);
    setError("");
    try {
      const data = await listScheduleExceptions(supabase, tarotistId, date, date);
      if (request === generation.current) {
        setRows(data.exceptions);
        setHistory(data.history);
      }
    } catch (cause) {
      if (request === generation.current)
        setError(safeActionError(cause, "일정을 불러오지 못했습니다."));
    } finally {
      if (request === generation.current) setLoading(false);
    }
  }, [tarotistId, date]);
  useEffect(() => {
    setRows([]);
    setHistory([]);
    setConflicts([]);
    setEditing(null);
    setMessage("");
    pendingId.current = null;
    void reload();
    return invalidate;
  }, [reload, invalidate]);
  const save = async () => {
    if (saving || !confirmed) return;
    setSaving(true);
    setError("");
    setMessage("");
    const request = generation.current;
    try {
      pendingId.current ??= crypto.randomUUID();
      const result = await saveScheduleException(supabase, {
        id: editing?.id ?? pendingId.current,
        tarotistId,
        date,
        kind,
        start,
        end,
        step,
        reason,
        expectedRevision: editing?.revision,
      });
      if (request !== generation.current) return;
      setConflicts(result.conflicts);
      setEditing(null);
      pendingId.current = null;
      setConfirmed(false);
      setMessage("일정을 저장했습니다. 기존 예약 상태는 변경하지 않았습니다.");
      window.dispatchEvent(new CustomEvent("daon:schedule-changed", { detail: { tarotistId } }));
      await reload();
    } catch (cause) {
      if (request === generation.current)
        setError(safeActionError(cause, "일정을 저장하지 못했습니다."));
    } finally {
      setSaving(false);
    }
  };
  const remove = async (row: ScheduleException) => {
    if (saving || !confirmed) return;
    setSaving(true);
    setError("");
    const request = generation.current;
    try {
      await removeScheduleException(supabase, row, reason);
      if (request !== generation.current) return;
      setMessage("날짜별 일정을 해제했습니다. 다른 날짜별 규칙과 기본 요일 일정은 유지됩니다.");
      window.dispatchEvent(new CustomEvent("daon:schedule-changed", { detail: { tarotistId } }));
      setConfirmed(false);
      await reload();
    } catch (cause) {
      if (request === generation.current)
        setError(safeActionError(cause, "일정 예외를 해제하지 못했습니다."));
    } finally {
      setSaving(false);
    }
  };
  return (
    <section
      aria-labelledby="date-schedule-title"
      className="space-y-4 rounded-xl border border-border bg-card p-5"
    >
      <h2 id="date-schedule-title" className="font-serif text-xl text-gold">
        날짜별 휴무·임시 운영시간
      </h2>
      <p className="text-sm text-muted-foreground">
        모든 시각은 한국 시간(Asia/Seoul)입니다. 전체 휴무가 우선하고, 대체 일정이 있으면 기본 요일
        일정을 대신합니다. 일부 시간 차단은 상담 전체 길이에 적용합니다.
      </p>
      <fieldset disabled={saving} className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1 text-sm">
          날짜
          <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
        <label className="space-y-1 text-sm">
          일정 종류
          <select
            className="h-10 w-full rounded-md border bg-background px-3"
            value={kind}
            onChange={(e) => setKind(e.target.value as ExceptionKind)}
          >
            {Object.entries(kindLabel).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {kind !== "closed" && (
          <>
            <label className="text-sm">
              시작 시각
              <Input type="time" value={start} onChange={(e) => setStart(e.target.value)} />
            </label>
            <label className="text-sm">
              종료 시각
              <Input type="time" value={end} onChange={(e) => setEnd(e.target.value)} />
            </label>
            <label className="text-sm">
              슬롯 시작 간격(분)
              <Input
                type="number"
                min={5}
                max={240}
                value={step}
                onChange={(e) => setStep(Number(e.target.value))}
              />
            </label>
          </>
        )}
        <label className="text-sm sm:col-span-2">
          등록·수정·해제 사유 (고객에게 비공개)
          <Input maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
        </label>
        <label className="flex items-start gap-2 text-sm sm:col-span-2">
          <input
            type="checkbox"
            checked={confirmed}
            onChange={(e) => setConfirmed(e.target.checked)}
            className="mt-1"
          />
          기존 예약을 자동 취소·환불하지 않으며, 표시되는 충돌 예약은 별도로 확인하겠습니다.
        </label>
        <Button type="button" onClick={() => void save()} disabled={!confirmed || loading}>
          {saving ? "저장 중…" : editing ? "선택 일정 수정" : "날짜별 일정 등록"}
        </Button>
        {editing && (
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              setEditing(null);
              pendingId.current = null;
            }}
          >
            수정 취소
          </Button>
        )}
      </fieldset>
      {error && (
        <div role="alert" className="text-sm text-destructive">
          {error}{" "}
          <Button variant="outline" size="sm" disabled={saving} onClick={() => void reload()}>
            다시 불러오기
          </Button>
        </div>
      )}
      {message && (
        <p role="status" className="text-sm">
          {message}
        </p>
      )}
      {conflicts.length > 0 && (
        <div role="status" className="rounded-md border border-amber-500/50 p-3 text-sm">
          <p className="font-semibold">
            새 일정과 충돌하는 기존 예약 {conflicts.length}건 — 예약은 유지됩니다.
          </p>
          <ul>
            {conflicts.map((row) => (
              <li key={row.booking_id}>
                {row.date} {row.time.slice(0, 5)} · {row.duration_min}분 · 예약 …
                {row.booking_id.slice(-6)}
              </li>
            ))}
          </ul>
        </div>
      )}
      {loading ? (
        <p role="status">일정을 불러오는 중…</p>
      ) : (
        <ul className="space-y-2">
          {rows.length === 0 && (
            <li className="text-sm text-muted-foreground">
              이 날짜에 등록한 예외 일정이 없습니다.
            </li>
          )}
          {rows.map((row) => (
            <li key={row.id} className="rounded border p-3 text-sm">
              <p>
                {kindLabel[row.kind]}{" "}
                {row.start_time && `${row.start_time.slice(0, 5)}–${row.end_time?.slice(0, 5)}`} ·{" "}
                {row.is_active ? "적용 중" : "해제됨"}
              </p>
              <p className="break-words text-muted-foreground">사유: {row.reason}</p>
              {row.is_active && (
                <div className="mt-2 flex gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={saving}
                    onClick={() => {
                      setEditing(row);
                      setKind(row.kind);
                      setStart(row.start_time?.slice(0, 5) ?? "10:00");
                      setEnd(row.end_time?.slice(0, 5) ?? "18:00");
                      setStep(row.slot_duration_min);
                      setReason(row.reason);
                      setConfirmed(false);
                    }}
                  >
                    수정
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={saving || !confirmed}
                    onClick={() => void remove(row)}
                  >
                    해제
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      <details className="text-sm">
        <summary>이 날짜의 변경 이력 ({history.length}, 최근 100건)</summary>
        <ul>
          {history.map((entry) => (
            <li key={entry.id}>
              {new Date(entry.occurred_at).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" })} ·{" "}
              {entry.action} · 수행자 …{entry.actor_id.slice(-6)}
            </li>
          ))}
        </ul>
      </details>
    </section>
  );
}
