import { Link } from "@tanstack/react-router";
import { MessageCircle } from "lucide-react";
import { Button } from "./ui/button";

export function ConsultRoomLink({
  bookingId,
  archived = false,
}: {
  bookingId: string;
  archived?: boolean;
}) {
  return (
    <Button size="sm" variant={archived ? "outline" : "gold"} asChild>
      <Link to="/consult-room/$bookingId" params={{ bookingId }}>
        <MessageCircle aria-hidden="true" />
        {archived ? "대화 내역 보기" : "상담 채팅방"}
      </Link>
    </Button>
  );
}
