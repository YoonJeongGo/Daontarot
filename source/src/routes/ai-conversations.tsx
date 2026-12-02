import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { AiConversationsPage } from "@/components/ai-conversations";
export const Route = createFileRoute("/ai-conversations")({
  validateSearch: (raw: Record<string, unknown>) => ({
    roomId: z.string().uuid().optional().catch(undefined).parse(raw.roomId),
  }),
  component: Page,
});
function Page() {
  const { roomId } = Route.useSearch(),
    navigate = Route.useNavigate();
  return (
    <AiConversationsPage
      roomId={roomId}
      onSelect={(roomId) => void navigate({ search: { roomId } })}
    />
  );
}
