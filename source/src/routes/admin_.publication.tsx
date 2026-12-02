import { createFileRoute } from "@tanstack/react-router";
import { AdminPublicationPage } from "@/components/counselor-publication";
export const Route = createFileRoute("/admin_/publication")({ component: AdminPublicationPage });
