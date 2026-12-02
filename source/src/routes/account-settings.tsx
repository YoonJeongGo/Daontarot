import { createFileRoute } from "@tanstack/react-router";
import { AccountSettingsPage } from "@/components/member-settings";
export const Route = createFileRoute("/account-settings")({ component: AccountSettingsPage });
