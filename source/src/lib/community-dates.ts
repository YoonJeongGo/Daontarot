// Forum publication and questions use Korean calendar dates. Request deadlines
// include the local clock time, as displayed in the existing request workflow.
export const forumDate = (value: string) =>
  new Intl.DateTimeFormat("ko-KR", {
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "Asia/Seoul",
  }).format(new Date(value));

export const questionDate = (s: string) =>
  new Date(s).toLocaleDateString("ko-KR", { timeZone: "Asia/Seoul" });

export const requestDate = (s: string) => new Date(s).toLocaleString("ko-KR");
