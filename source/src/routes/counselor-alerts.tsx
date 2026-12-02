import { createFileRoute } from "@tanstack/react-router";
import { CounselorAlertsPage } from "@/components/counselor-subscriptions";
export const Route = createFileRoute("/counselor-alerts")({ component: CounselorAlertsPage });
