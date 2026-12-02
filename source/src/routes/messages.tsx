import { createFileRoute, Outlet, useMatch, type SearchSchemaInput } from "@tanstack/react-router";
import { readInquiryInboxSearch } from "@/lib/inquiry-inbox-state";
import { InquiryInbox } from "@/components/inquiry-chat";
export const Route = createFileRoute("/messages")({
  validateSearch: (input: Record<string, unknown> & SearchSchemaInput) =>
    readInquiryInboxSearch(input),
  head: () => ({ meta: [{ title: "상담사 문의 | 다온신타로" }] }),
  component: MessagesRoute,
});
function MessagesRoute() {
  const detail = useMatch({ from: "/messages/$roomId", shouldThrow: false });
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return detail ? (
    <Outlet />
  ) : (
    <InquiryInbox
      counselorId={search.counselorId}
      bookingId={search.bookingId}
      state={search}
      onStateChange={(next, replace = false) => {
        void navigate({ search: next, replace });
      }}
    />
  );
}
