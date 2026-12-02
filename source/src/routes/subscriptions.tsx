import { createFileRoute } from "@tanstack/react-router";
import { SubscriptionsPage } from "@/components/counselor-subscriptions";
export const Route = createFileRoute("/subscriptions")({ component: SubscriptionsPage });
