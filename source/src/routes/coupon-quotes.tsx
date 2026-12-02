import { createFileRoute } from "@tanstack/react-router";
import { CouponQuotesPage } from "@/components/counselor-coupons";
export const Route = createFileRoute("/coupon-quotes")({ component: CouponQuotesPage });
