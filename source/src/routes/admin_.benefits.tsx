import { createFileRoute } from "@tanstack/react-router";
import { BenefitAdminPage } from "@/components/benefits-center";
export const Route = createFileRoute("/admin_/benefits")({ component: BenefitAdminPage });
