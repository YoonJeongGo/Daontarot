import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ConsultationRole = "customer" | "tarotist";

export type ConsultationCard = {
  name: string;
  position?: string;
  meaning?: string;
};

export type ConsultationNote = {
  id: string;
  bookingId: string;
  authorRole: ConsultationRole;
  question: string;
  cards: ConsultationCard[];
  resultSummary: string;
  updatedAt: string;
};

export type ConsultationBooking = {
  id: string;
  status: string;
  bookingDate: string;
  bookingTime: string;
  instant?: boolean;
  durationMin: number;
  tarotist: { id: string; name: string; title: string } | null;
  customerName: string | null;
};

export type LoadConsultationResult = {
  viewerRole: ConsultationRole;
  canEdit: boolean;
  booking: ConsultationBooking;
  customerNote: ConsultationNote | null;
  tarotistNote: ConsultationNote | null;
};

function sanitizeCards(input: unknown): ConsultationCard[] {
  if (!Array.isArray(input)) return [];
  const out: ConsultationCard[] = [];
  for (const raw of input.slice(0, 30)) {
    const obj = (raw ?? {}) as Partial<ConsultationCard>;
    const name = typeof obj.name === "string" ? obj.name.trim().slice(0, 80) : "";
    if (!name) continue;
    const card: ConsultationCard = { name };
    if (typeof obj.position === "string" && obj.position.trim()) {
      card.position = obj.position.trim().slice(0, 80);
    }
    if (typeof obj.meaning === "string" && obj.meaning.trim()) {
      card.meaning = obj.meaning.trim().slice(0, 500);
    }
    out.push(card);
  }
  return out;
}

function mapNote(row: {
  id: string;
  booking_id: string;
  author_role: string;
  question: string;
  cards: unknown;
  result_summary: string;
  updated_at: string;
}): ConsultationNote {
  return {
    id: row.id,
    bookingId: row.booking_id,
    authorRole: row.author_role === "tarotist" ? "tarotist" : "customer",
    question: row.question ?? "",
    cards: sanitizeCards(row.cards),
    resultSummary: row.result_summary ?? "",
    updatedAt: row.updated_at,
  };
}

export const loadConsultationFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => {
    const obj = (raw ?? {}) as { bookingId?: unknown };
    const bookingId = typeof obj.bookingId === "string" ? obj.bookingId : "";
    if (!UUID_RE.test(bookingId)) {
      throw new Error("유효하지 않은 예약 정보예요");
    }
    return { bookingId };
  })
  .handler(async ({ data, context }): Promise<LoadConsultationResult> => {
    const { supabase, userId } = context;

    const { data: booking, error: bErr } = await supabase
      .from("bookings")
      .select(
        "id, user_id, tarotist_id, status, is_instant, booking_date, booking_time, duration_min, depositor_name, tarotists ( id, name, title, user_id )",
      )
      .eq("id", data.bookingId)
      .maybeSingle();

    if (bErr) throw new Error(`예약 조회 실패: ${bErr.message}`);
    if (!booking) throw new Error("예약을 찾을 수 없어요");

    const isCustomer = booking.user_id === userId;
    const isTarotist = booking.tarotists?.user_id === userId;
    if (!isCustomer && !isTarotist) {
      throw new Error("이 상담에 접근할 권한이 없어요");
    }
    if (booking.status !== "confirmed" && booking.status !== "completed") {
      throw new Error("결제가 확정된 후에 상담을 진행할 수 있어요");
    }

    const viewerRole: ConsultationRole = isCustomer ? "customer" : "tarotist";

    const { data: notes, error: nErr } = await supabase
      .from("consultation_notes")
      .select("id, booking_id, author_role, question, cards, result_summary, updated_at")
      .eq("booking_id", data.bookingId);
    if (nErr) throw new Error(`상담 노트 조회 실패: ${nErr.message}`);

    const customerNote = notes?.find((n) => n.author_role === "customer") ?? null;
    const tarotistNote = notes?.find((n) => n.author_role === "tarotist") ?? null;

    return {
      viewerRole,
      canEdit: booking.status === "confirmed",
      booking: {
        id: booking.id,
        status: booking.status,
        bookingDate: booking.booking_date,
        bookingTime: booking.booking_time,
        instant: booking.is_instant === true,
        durationMin: booking.duration_min,
        tarotist: booking.tarotists
          ? {
              id: booking.tarotists.id,
              name: booking.tarotists.name,
              title: booking.tarotists.title,
            }
          : null,
        customerName: booking.depositor_name,
      },
      customerNote: customerNote ? mapNote(customerNote) : null,
      tarotistNote: tarotistNote ? mapNote(tarotistNote) : null,
    };
  });

export const saveConsultationNoteFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => {
    const obj = (raw ?? {}) as {
      bookingId?: unknown;
      authorRole?: unknown;
      question?: unknown;
      cards?: unknown;
      resultSummary?: unknown;
    };
    const bookingId = typeof obj.bookingId === "string" ? obj.bookingId : "";
    if (!UUID_RE.test(bookingId)) {
      throw new Error("유효하지 않은 예약 정보예요");
    }
    const authorRole =
      obj.authorRole === "customer" || obj.authorRole === "tarotist"
        ? (obj.authorRole as ConsultationRole)
        : null;
    if (!authorRole) throw new Error("작성자 역할이 올바르지 않아요");

    const question = typeof obj.question === "string" ? obj.question.trim().slice(0, 5000) : "";
    const resultSummary =
      typeof obj.resultSummary === "string" ? obj.resultSummary.trim().slice(0, 10000) : "";
    const cards = sanitizeCards(obj.cards);

    return { bookingId, authorRole, question, cards, resultSummary };
  })
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;

    // Verify viewer matches the role they're saving for
    const { data: booking, error: bErr } = await supabase
      .from("bookings")
      .select("id, user_id, status, tarotists ( user_id, name )")
      .eq("id", data.bookingId)
      .maybeSingle();
    if (bErr) throw new Error(`예약 조회 실패: ${bErr.message}`);
    if (!booking) throw new Error("예약을 찾을 수 없어요");
    if (booking.status !== "confirmed") {
      throw new Error("결제 확정된 예약만 상담 노트를 저장할 수 있어요");
    }
    const isCustomer = booking.user_id === userId;
    const isTarotist = booking.tarotists?.user_id === userId;
    if (data.authorRole === "customer" && !isCustomer) {
      throw new Error("고객 노트는 예약자만 작성할 수 있어요");
    }
    if (data.authorRole === "tarotist" && !isTarotist) {
      throw new Error("상담사 노트는 담당 상담사만 작성할 수 있어요");
    }

    const { data: saved, error: upErr } = await supabase
      .from("consultation_notes")
      .upsert(
        {
          booking_id: data.bookingId,
          author_role: data.authorRole,
          question: data.question,
          cards: data.cards,
          result_summary: data.resultSummary,
        },
        { onConflict: "booking_id,author_role" },
      )
      .select("id, booking_id, author_role, question, cards, result_summary, updated_at")
      .single();

    if (upErr) throw new Error(`상담 노트 저장 실패: ${upErr.message}`);

    // The database trigger emits a generic, transactional notification only
    // when content changes. Never copy private note text into notifications or
    // use a service-role client to bypass the authenticated caller's policies.

    return { ok: true, note: mapNote(saved) };
  });
