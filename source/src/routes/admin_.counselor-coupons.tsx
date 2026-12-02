import { createFileRoute } from "@tanstack/react-router";
import { AdminCounselorCouponsPage } from "@/components/counselor-coupons";
export const Route = createFileRoute("/admin_/counselor-coupons")({
  component: AdminCounselorCouponsPage,
});
