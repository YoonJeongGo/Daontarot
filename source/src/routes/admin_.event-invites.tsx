import { createFileRoute } from "@tanstack/react-router";
import { AdminEventInvitesPage } from "@/components/event-invites";
export const Route = createFileRoute("/admin_/event-invites")({ component: AdminEventInvitesPage });
