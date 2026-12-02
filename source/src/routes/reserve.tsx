import { createFileRoute } from "@tanstack/react-router";
import { ReservePage } from "@/components/reserve/reserve-page";
import { parseReserveSearch } from "@/lib/consult-navigation";

export { ReservePage };

export const Route = createFileRoute("/reserve")({
  ssr: false,
  validateSearch: (raw: Record<string, unknown>) => parseReserveSearch(raw),
  component: ReserveRoute,
  head: () => ({
    meta: [
      { title: "타로 상담 예약하기 — 날짜·시간·인원 선택 | 다온신타로" },
      {
        name: "description",
        content:
          "상담일과 시간, 인원을 선택해 타로 상담을 예약하고 예약 완료·취소·미결제 내역을 한 화면에서 관리하세요.",
      },
      { property: "og:title", content: "타로 상담 예약하기 — 날짜·시간·인원 선택" },
      {
        property: "og:description",
        content:
          "상담일·시간·인원을 골라 예약하고, 예약 완료와 취소, 미결제 상태까지 직접 관리할 수 있습니다.",
      },
      { property: "og:type", content: "website" },
      { property: "og:url", content: "https://daon-tarot-guide.lovable.app/reserve" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
    links: [{ rel: "canonical", href: "https://daon-tarot-guide.lovable.app/reserve" }],
  }),
});

function ReserveRoute() {
  const selection = parseReserveSearch(Route.useSearch(), window.location.search);
  return <ReservePage selection={selection} />;
}
