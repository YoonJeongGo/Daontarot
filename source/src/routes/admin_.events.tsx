import { createFileRoute } from "@tanstack/react-router";
import { AdminSiteEventsPage } from "@/components/site-events";
export const Route = createFileRoute("/admin_/events")({ component: AdminSiteEventsPage });
