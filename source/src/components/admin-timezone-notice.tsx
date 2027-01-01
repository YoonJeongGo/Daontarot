import { useEffect, useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { useAdminTimezoneNotice } from "@/hooks/use-admin-timezone-notice";
function TimezoneNotice() {
  const [info, setInfo] = useState<{ tz: string; offset: string; example: string } | null>(null);

  useEffect(() => {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "(알 수 없음)";
    const offsetMin = -new Date().getTimezoneOffset();
    const sign = offsetMin >= 0 ? "+" : "-";
    const abs = Math.abs(offsetMin);
    const hh = String(Math.floor(abs / 60)).padStart(2, "0");
    const mm = String(abs % 60).padStart(2, "0");
    const offset = `UTC${sign}${hh}:${mm}`;

    // 예시: 로컬 자정에 해당하는 UTC 시각 (오늘 0시 → UTC)
    const localMidnight = new Date();
    localMidnight.setHours(0, 0, 0, 0);
    const utcStr = localMidnight.toISOString().replace(".000Z", "Z");
    const localStr = `${localMidnight.getFullYear()}-${String(localMidnight.getMonth() + 1).padStart(2, "0")}-${String(localMidnight.getDate()).padStart(2, "0")} 00:00`;
    const example = `예: 현지 ${localStr} (하루 시작) = UTC ${utcStr}`;

    setInfo({ tz, offset, example });
  }, []);

  if (!info) return null;
  return (
    <p className="text-xs text-muted-foreground">
      현재 브라우저 시간대: <span className="font-medium">{info.tz}</span> ({info.offset}) ·{" "}
      {info.example}
    </p>
  );
}

export function TimezoneNoticeToggle() {
  const {
    open,
    setOpen,
    saveAsDefault,
    resetDefault,
    savingDefault,
    isDefault,
    isAlreadyInitialDefault,
  } = useAdminTimezoneNotice();
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
          aria-expanded={open}
        >
          {open ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
          날짜 필터 시간대 안내 {open ? "숨기기" : "보기"}
        </button>
        {open && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={saveAsDefault}
              disabled={savingDefault || isDefault}
              className="text-xs text-gold hover:underline disabled:text-muted-foreground disabled:no-underline disabled:cursor-not-allowed"
              aria-label="현재 펼침 상태를 기본값으로 저장"
            >
              {isDefault
                ? `현재 기본값: ${open ? "펼침" : "접힘"}`
                : savingDefault
                  ? "저장 중…"
                  : `기본값을 "${open ? "펼침" : "접힘"}"으로 저장`}
            </button>
            <button
              type="button"
              onClick={resetDefault}
              disabled={savingDefault || isAlreadyInitialDefault}
              className="text-xs text-muted-foreground hover:text-foreground hover:underline disabled:opacity-50 disabled:no-underline disabled:cursor-not-allowed"
              aria-label="시간대 안내 기본값을 초기(접힘) 상태로 되돌리기"
            >
              기본값 초기화
            </button>
          </div>
        )}
      </div>
      {open && (
        <div className="space-y-1 pl-4 border-l border-gold/20">
          <p className="text-xs text-muted-foreground">
            ※ 날짜 필터는 보고 있는 기기의 로컬 시간대(현지 날짜) 기준으로 적용됩니다.
          </p>
          <TimezoneNotice />
        </div>
      )}
    </div>
  );
}
