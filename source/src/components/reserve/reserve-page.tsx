import { BookingConnectionFailure } from "@/components/reserve/booking-connection-failure";
import { useEffect, useState } from "react";
import { SiteHeader } from "@/components/site-header";
import { SiteFooter } from "@/components/site-footer";
import { useAuth } from "@/lib/auth";
import type { ReserveSearch } from "@/lib/consult-navigation";
import { useMyBookings } from "@/hooks/use-my-bookings";
import { ChatTrialHistory } from "./chat-trial-history";
import { MyBookingsPanel } from "./my-bookings";
import { ReservationForm } from "./reservation-form";

export function ReservePage({ selection = {} }: { selection?: ReserveSearch } = {}) {
  const { user, loading, error, retryConnection } = useAuth();
  if (loading) return <div role="status">예약 정보를 준비하고 있어요.</div>;
  if (error) return <BookingConnectionFailure retry={retryConnection} />;
  return (
    <ReserveContent
      key={JSON.stringify([user?.id, selection])}
      selection={selection}
      userId={user?.id}
    />
  );
}

function ReserveContent({ selection, userId }: { selection: ReserveSearch; userId?: string }) {
  const bookings = useMyBookings(userId);
  const [availabilityRevision, setAvailabilityRevision] = useState(0);

  useEffect(() => {
    const changed = () => setAvailabilityRevision((value) => value + 1);
    window.addEventListener("daon:chat-trials-changed", changed);
    return () => window.removeEventListener("daon:chat-trials-changed", changed);
  }, []);

  return (
    <div className="min-h-screen bg-background">
      <SiteHeader />
      <main className="container mx-auto max-w-4xl px-4 py-10" data-testid="reserve-page">
        <h1 className="text-3xl font-semibold">타로 상담 예약</h1>
        <p className="mt-2 text-muted-foreground">
          상담일과 시간, 인원을 고르면 금액이 자동으로 계산됩니다.
        </p>

        <ReservationForm
          selection={selection}
          userId={userId}
          availabilityRevision={availabilityRevision}
          onBooked={bookings.loadMine}
        />
        <MyBookingsPanel
          userId={userId}
          bookings={bookings}
          onCancelled={() => setAvailabilityRevision((value) => value + 1)}
        />
        {userId && <ChatTrialHistory userId={userId} />}
      </main>
      <SiteFooter />
    </div>
  );
}
