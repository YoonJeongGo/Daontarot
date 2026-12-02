import { createFileRoute, type SearchSchemaInput } from "@tanstack/react-router";
import { InquiryConversation } from "@/components/inquiry-chat";
import { readInquiryInboxSearch } from "@/lib/inquiry-inbox-state";
export const Route = createFileRoute("/messages/$roomId")({
  validateSearch: (input: Record<string, unknown> & SearchSchemaInput) =>
    input.quoteView === 1 || input.quoteView === "1" ? { quoteView: 1 as const } : {},
  head: () => ({ meta: [{ title: "일반 문의 대화 | 다온신타로" }] }),
  component: ConversationRoute,
});
function ConversationRoute() {
  const { roomId } = Route.useParams();
  const search = Route.useSearch();
  return (
    <InquiryConversation
      roomId={roomId}
      inboxSearch={readInquiryInboxSearch(search)}
      openCounselorQuotes={search.quoteView === 1}
    />
  );
}
