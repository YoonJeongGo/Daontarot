import { createFileRoute, type SearchSchemaInput } from "@tanstack/react-router";
import { TeacherDashboard } from "@/components/teacher-dashboard";
import { availabilitySearch } from "@/lib/counselor-bookings";

export const Route = createFileRoute("/counselor-dashboard")({
  ssr: false,
  validateSearch: (raw: Record<string, unknown> & SearchSchemaInput) => {
    const { profile, date } = availabilitySearch(raw);
    return { profile, date };
  },
  head: () => ({
    meta: [
      { title: "선생님 상담실 | 다온신타로" },
      { name: "robots", content: "noindex,nofollow" },
    ],
  }),
  component: Page,
});

function Page() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return <TeacherDashboard search={search} change={(next) => void navigate({ search: next })} />;
}
