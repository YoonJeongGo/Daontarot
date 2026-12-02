import { createFileRoute, type SearchSchemaInput } from "@tanstack/react-router";
import { AudioNotes } from "@/components/audio-notes";
import { audioNoteSearch } from "@/lib/audio-notes";
export const Route = createFileRoute("/audio-notes")({
  validateSearch: (input: Record<string, unknown> & SearchSchemaInput) => audioNoteSearch(input),
  head: () => ({
    meta: [{ title: "음성 노트 — 다온신타로" }, { name: "robots", content: "noindex" }],
  }),
  component: Page,
});
function Page() {
  const { bookingId } = Route.useSearch();
  return <AudioNotes bookingId={bookingId} />;
}
