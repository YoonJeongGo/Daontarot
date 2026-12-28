import { createFileRoute } from "@tanstack/react-router";
import { ConsultRoom } from "@/components/consult-room";

export const Route = createFileRoute("/consult-room/$bookingId")({
  ssr: false,
  head: () => ({
    meta: [{ title: "상담 채팅방 | 다온신타로" }, { name: "robots", content: "noindex,nofollow" }],
  }),
  component: RoomPage,
});

function RoomPage() {
  const { bookingId } = Route.useParams();
  return <ConsultRoom bookingId={bookingId} />;
}
