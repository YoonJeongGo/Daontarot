import { createFileRoute } from "@tanstack/react-router";
import { GiftAdminPage } from "@/components/benefit-gifts-view";
export const Route = createFileRoute("/admin_/benefit-gifts")({ component: GiftAdminPage });
