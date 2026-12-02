import { createFileRoute, type SearchSchemaInput } from "@tanstack/react-router";
import { CounselorBookingsPage } from "@/components/counselor-bookings";
import { readCounselorBookingSearch } from "@/lib/counselor-bookings";

export const Route = createFileRoute("/counselor-bookings")({
  ssr: false,
  validateSearch: (raw: Record<string, unknown> & SearchSchemaInput) =>
    readCounselorBookingSearch(raw),
  head: () => ({
    meta: [
      { title: "담당 예약 내역 — 다온신타로" },
      { name: "robots", content: "noindex,nofollow" },
    ],
  }),
  component: Page,
});
function Page() {
  const search = Route.useSearch(),
    navigate = Route.useNavigate();
  return (
    <CounselorBookingsPage
      search={search}
      change={(next, replace) => void navigate({ search: next, replace })}
    />
  );
}
