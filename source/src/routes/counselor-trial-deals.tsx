import { createFileRoute } from "@tanstack/react-router";
import { TrialFlashManagementPage } from "@/components/trial-flash";
export const Route = createFileRoute("/counselor-trial-deals")({
  component: TrialFlashManagementPage,
});
