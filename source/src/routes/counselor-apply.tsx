import { createFileRoute } from "@tanstack/react-router";
import { CounselorApplyPage } from "@/components/counselor-onboarding";
export const Route = createFileRoute("/counselor-apply")({ component: CounselorApplyPage });
