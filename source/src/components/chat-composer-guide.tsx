/** Keep the whole draft editable when pasting a long message. A native maxLength
 * would silently discard the end of the paste before the user can review it. */
export function ChatComposerGuide({
  id,
  length,
  limit,
}: {
  id: string;
  length: number;
  limit: number;
}) {
  const remaining = limit - length;
  const formattedLimit = limit.toLocaleString("ko-KR");
  return (
    <div
      id={id}
      className="mt-1 flex flex-wrap justify-between gap-x-2 text-xs text-muted-foreground"
    >
      <span className="sr-only sm:pointer-fine:not-sr-only">
        <span className="pointer-coarse:hidden">Enter로 전송 · Shift + Enter로 줄바꿈</span>
        <span className="hidden pointer-coarse:inline">Enter로 줄바꿈 · 보내기 버튼으로 전송</span>
      </span>
      <span className="sr-only">메시지 한 건에 최대 {formattedLimit}자</span>
      {length >= limit * 0.9 && (
        <span className="ml-auto tabular-nums">
          {length.toLocaleString("ko-KR")} / {formattedLimit}자
        </span>
      )}
      <span className="basis-full text-right font-medium text-gold">
        {remaining < 0 && <span>{(-remaining).toLocaleString("ko-KR")}자 초과 · </span>}
        {/* Keep changing numbers outside the live region while the draft is edited. */}
        <span role="status">
          {remaining < 0
            ? "내용을 줄이거나 나눠 보내 주세요."
            : remaining === 0
              ? "최대 글자 수에 도달했어요."
              : ""}
        </span>
      </span>
    </div>
  );
}
