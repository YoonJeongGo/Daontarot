import { createFileRoute } from "@tanstack/react-router";
import { InquiryModeration } from "@/components/inquiry-moderation";
export const Route = createFileRoute("/admin_/inquiry-reports")({ component: InquiryModeration });
