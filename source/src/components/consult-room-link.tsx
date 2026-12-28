import { Link } from "@tanstack/react-router";
import { MessageCircle } from "lucide-react";
import { Button } from "./ui/button";

export function ConsultRoomLink({
  bookingId,
  archived = false,
  label,
}: {
  bookingId: string;
  archived?: boolean;
  label?: string;
}) {
  return (
    <Button size="sm" variant={archived ? "outline" : "gold"} asChild>
      <Link to="/consult-room/$bookingId" params={{ bookingId }}>
        <MessageCircle aria-hidden="true" />
        {label ?? (archived ? "대화 내역 보기" : "상담 채팅방")}
      </Link>
    </Button>
  );
}
