import type { InquiryMessage } from "./inquiry-chat";

const timeZone = "Asia/Seoul";
const day = new Intl.DateTimeFormat("ko-KR", {
  timeZone,
  year: "numeric",
  month: "long",
  day: "numeric",
  weekday: "short",
});
const clock = new Intl.DateTimeFormat("ko-KR", {
  timeZone,
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});

// Keep the divider at its position on entry, even after the server updates readSeq.
export function inquiryRows(
  messages: InquiryMessage[],
  peerReadSeq: number,
  unreadAfter: number | null,
) {
  const divider =
    unreadAfter === null
      ? -1
      : messages.findIndex((message) => !message.mine && message.seq > unreadAfter);
  const hasRead = (message: InquiryMessage) => message.mine && message.seq <= peerReadSeq;
  const joins = (left: InquiryMessage, right: InquiryMessage, rightIndex: number) =>
    rightIndex !== divider &&
    left.mine === right.mine &&
    hasRead(left) === hasRead(right) &&
    Math.floor(Date.parse(left.createdAt) / 60000) ===
      Math.floor(Date.parse(right.createdAt) / 60000);

  let previousDay = "";
  return messages.map((message, i) => {
    const instant = Date.parse(message.createdAt);
    const date = Number.isFinite(instant) ? day.format(instant) : "날짜 확인 중";
    const showDay = previousDay !== date;
    previousDay = date;
    return {
      message,
      date: showDay ? date : null,
      time: Number.isFinite(instant) ? clock.format(instant) : "시간 확인 중",
      unreadBoundary: i === divider,
      first: !i || !joins(messages[i - 1], message, i),
      last: !messages[i + 1] || !joins(message, messages[i + 1], i + 1),
      read: hasRead(message),
    };
  });
}

export function inquiryConnectionLabel(state: string) {
  if (state === "connected") return "연결됨";
  if (state === "offline") return "인터넷 연결 끊김";
  if (state === "reconnecting") return "재연결 중";
  return "연결 확인 중";
}

// Enter from a phone keyboard or a Korean IME must never send a partial message.
export function inquiryShouldSend(
  key: Pick<
    KeyboardEvent,
    "key" | "shiftKey" | "ctrlKey" | "altKey" | "metaKey" | "isComposing" | "keyCode" | "repeat"
  >,
  touch: boolean,
) {
  return (
    key.key === "Enter" &&
    !key.isComposing &&
    key.keyCode !== 229 &&
    !key.repeat &&
    !key.shiftKey &&
    !key.altKey &&
    (!touch || key.ctrlKey || key.metaKey)
  );
}
