import { createFileRoute } from "@tanstack/react-router";
import { AdminAccountRequestsPage } from "@/components/member-settings";
export const Route = createFileRoute("/admin_/account-requests")({
  component: AdminAccountRequestsPage,
});
