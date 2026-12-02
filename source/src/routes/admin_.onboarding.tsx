import { createFileRoute } from "@tanstack/react-router";
import { AdminOnboardingPage } from "@/components/counselor-onboarding";
export const Route = createFileRoute("/admin_/onboarding")({ component: AdminOnboardingPage });
