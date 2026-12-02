import { createFileRoute } from "@tanstack/react-router";
import { StaffLoginPage } from "@/components/staff-login";

export const Route = createFileRoute("/staff-login")({
  head: () => ({
    meta: [
      { title: "상담사·운영자 로그인 — 다온신타로" },
      { name: "description", content: "등록된 상담사·운영자 계정으로 로그인하세요." },
      { name: "robots", content: "noindex, nofollow" },
    ],
  }),
  component: StaffLoginPage,
});
