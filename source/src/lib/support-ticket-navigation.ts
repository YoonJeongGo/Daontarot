import { supportTopicLabels, type SupportTopic } from "./support-types";

export type SupportTicketSearch = { topic?: SupportTopic };

// A navigation hint initializes a new form; private inquiry text never enters the URL.
export function parseSupportTicketSearch(raw: Record<string, unknown>): SupportTicketSearch {
  return typeof raw.topic === "string" && Object.hasOwn(supportTopicLabels, raw.topic)
    ? { topic: raw.topic as SupportTopic }
    : {};
}

export function supportTicketReturn(search: SupportTicketSearch): string {
  const safe = parseSupportTicketSearch(search);
  return safe.topic ? `/support?topic=${safe.topic}` : "/support";
}
