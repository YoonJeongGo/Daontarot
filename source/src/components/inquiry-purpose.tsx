import { PurposeSelect, PurposeNotice } from "./inquiry-purpose-choice";
import { useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import {
  inquiryPurposeLabels,
  matchesInquiryPurpose,
  type InquiryPurposeKind,
  type InquiryPurpose,
} from "@/lib/inquiry-purpose";
import { openInquiryRoomWithPurposeFn, updateInquiryPurposeFn } from "@/lib/inquiry-chat.functions";
import { getCounselorProfileFn } from "@/lib/catalog.functions";
import type { InquiryInboxSearch } from "@/lib/inquiry-inbox-state";
import type { InquiryRoom } from "@/lib/inquiry-chat";
import { useCommunityLoad } from "@/lib/use-community-load";
import { useSupportMutation } from "@/lib/support-client";
import { Button } from "./ui/button";
import { CatalogFailure, catalogFieldClass } from "./catalog-ui";

type OpenResult = {
  actorId: string;
  room: InquiryRoom;
  purpose: InquiryPurpose | null;
  created: boolean;
};
export function InquiryPurposeStart({
  actorId,
  counselorId,
  bookingId,
  inboxSearch,
  onPurposeChange,
}: {
  actorId: string;
  counselorId: string;
  bookingId?: string;
  inboxSearch: InquiryInboxSearch;
  onPurposeChange: (purpose?: InquiryPurposeKind) => void;
}) {
  const get = useServerFn(getCounselorProfileFn),
    open = useServerFn(openInquiryRoomWithPurposeFn),
    update = useServerFn(updateInquiryPurposeFn);
  const navigate = useNavigate(),
    mutation = useSupportMutation(actorId);
  const [existing, setExisting] = useState<OpenResult | null>(null);
  const purpose = inboxSearch.purpose ?? "";
  const profile = useCommunityLoad(`inquiry-open:${actorId}:${counselorId}`, true, () =>
    get({ data: { counselorId } }),
  );
  const enter = (room: InquiryRoom) =>
    void navigate({ to: "/messages/$roomId", params: { roomId: room.id }, search: inboxSearch });
  const start = () => {
    if (!purpose) return;
    const payload = {
      expectedActorId: actorId,
      counselorId,
      purpose,
      bookingId: bookingId ?? null,
    };
    void mutation.run(
      `inquiry-open-purpose:${counselorId}`,
      payload,
      async (requestId) => {
        const result = await open({ data: { ...payload, requestId } });
        if (result.actorId !== actorId) throw new Error("계정이 변경되었습니다.");
        return result;
      },
      (result) => {
        // A replay must use the current server purpose, even if the original call created the room.
        const linkedBooking = bookingId ?? result.purpose?.bookingId ?? null;
        if (matchesInquiryPurpose(result.purpose, purpose, linkedBooking)) enter(result.room);
        else setExisting(result);
      },
    );
  };
  const apply = () => {
    if (!existing || !purpose) return;
    const payload = {
      roomId: existing.room.id,
      expectedActorId: actorId,
      purpose,
      bookingId: bookingId ?? existing.purpose?.bookingId ?? null,
      expectedRevision: existing.purpose?.revision ?? 0,
    };
    void mutation.run(
      `inquiry-purpose:${existing.room.id}`,
      payload,
      async (requestId) => {
        const result = await update({ data: { ...payload, requestId } });
        if (result.actorId !== actorId) throw new Error("계정이 변경되었습니다.");
        return result;
      },
      (result) => enter(result.room),
    );
  };
  return (
    <section aria-label="일반 문의 시작" className="space-y-3 rounded-xl border p-4">
      {profile.loading ? (
        <p>선생님 정보 확인 중</p>
      ) : profile.error ? (
        <CatalogFailure message={profile.error} retry={profile.reload} />
      ) : (
        profile.data && (
          <>
            <h2 className="font-medium">{profile.data.name} 선생님께 문의</h2>
            <PurposeSelect
              value={purpose}
              disabled={mutation.pending}
              onChange={(value) => {
                setExisting(null);
                mutation.clear();
                onPurposeChange(value || undefined);
              }}
            />
            <PurposeNotice kind={purpose} />
            {!purpose && (
              <p className="text-sm text-muted-foreground">
                문의 목적을 선택하면 대화를 열 수 있어요.
              </p>
            )}
            {inboxSearch.chat15Party && purpose === "booking_availability" && (
              <p>문의할 조건 · 채팅 상담 15분 · {inboxSearch.chat15Party}명</p>
            )}
            {bookingId && (
              <Link to="/booking/$bookingId" params={{ bookingId }} className="text-sm underline">
                선택한 예약 보기
              </Link>
            )}
            <Button
              variant="gold"
              data-testid="inquiry-open"
              disabled={mutation.pending || !purpose}
              onClick={start}
            >
              {mutation.pending ? "대화 확인 중" : existing ? "대화 다시 확인" : "문의하기"}
            </Button>
            {existing && (
              <div
                className="space-y-2 rounded-lg border p-3"
                data-testid="inquiry-purpose-existing"
              >
                <p>
                  현재 문의 목적:{" "}
                  {existing.purpose ? inquiryPurposeLabels[existing.purpose.kind] : "미선택"}
                </p>
                <p className="text-sm">선택한 목적으로 변경할까요?</p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    disabled={
                      mutation.pending || !existing.room.amCustomer || !existing.room.canSend
                    }
                    onClick={apply}
                  >
                    변경하고 대화 열기
                  </Button>
                  <Button
                    variant="outline"
                    disabled={mutation.pending}
                    onClick={() => enter(existing.room)}
                  >
                    기존 대화 열기
                  </Button>
                </div>
              </div>
            )}
          </>
        )
      )}
      {mutation.error && <CatalogFailure message={mutation.error} />}
    </section>
  );
}
export function InquiryPurposePanel({
  actorId,
  room,
  onChange,
}: {
  actorId: string;
  room: InquiryRoom;
  onChange: () => void;
}) {
  const update = useServerFn(updateInquiryPurposeFn),
    mutation = useSupportMutation(actorId);
  const [editing, setEditing] = useState(false),
    [purpose, setPurpose] = useState<InquiryPurposeKind | "">(""),
    [bookingId, setBookingId] = useState(""),
    [revision, setRevision] = useState(0);
  const current = room.purpose;
  const start = () => {
    setPurpose(current?.kind ?? "");
    setBookingId(current?.bookingId ?? "");
    setRevision(current?.revision ?? 0);
    setEditing(true);
    mutation.clear();
  };
  const submit = () => {
    if (!purpose) return;
    const payload = {
      roomId: room.id,
      expectedActorId: actorId,
      purpose,
      bookingId: bookingId || null,
      expectedRevision: revision,
    };
    void mutation.run(
      `inquiry-purpose:${room.id}`,
      payload,
      async (requestId) => {
        const result = await update({ data: { ...payload, requestId } });
        if (result.actorId !== actorId) throw new Error("계정이 변경되었습니다.");
        return result;
      },
      () => {
        setEditing(false);
        onChange();
      },
    );
  };
  return (
    <section
      className="space-y-2 border-b pb-3"
      aria-label="문의 목적"
      data-testid="inquiry-purpose-panel"
    >
      <p data-testid="inquiry-purpose-current">
        문의 목적: {current ? inquiryPurposeLabels[current.kind] : "미선택"}
      </p>
      <PurposeNotice kind={current?.kind} />
      {current?.bookingId && room.bookingIds.includes(current.bookingId) && (
        <Link
          to="/booking/$bookingId"
          params={{ bookingId: current.bookingId }}
          search={{ inquiryRoom: room.id }}
          className="text-sm underline"
        >
          관련 예약 보기
        </Link>
      )}
      {room.amCustomer &&
        room.canSend &&
        (!editing ? (
          <Button size="sm" variant="outline" onClick={start}>
            문의 목적 변경
          </Button>
        ) : (
          <div className="space-y-2">
            <PurposeSelect value={purpose} onChange={setPurpose} disabled={mutation.pending} />
            <PurposeNotice kind={purpose} />
            <label className="block space-y-1 text-sm">
              <span>관련 예약 (선택)</span>
              <select
                className={catalogFieldClass}
                value={bookingId}
                disabled={mutation.pending}
                onChange={(event) => setBookingId(event.target.value)}
              >
                <option value="">예약 선택 안 함</option>
                {room.bookingIds.map((id, i) => (
                  <option key={id} value={id}>
                    연결된 예약 {i + 1}
                  </option>
                ))}
              </select>
            </label>
            {bookingId && room.bookingIds.includes(bookingId) && (
              <Link
                to="/booking/$bookingId"
                params={{ bookingId }}
                search={{ inquiryRoom: room.id }}
                className="text-sm underline"
              >
                선택한 예약 보기
              </Link>
            )}
            <div className="flex flex-wrap gap-2">
              <Button disabled={mutation.pending || !purpose} onClick={submit}>
                문의 목적 저장
              </Button>
              <Button
                variant="outline"
                disabled={mutation.pending}
                onClick={() => setEditing(false)}
              >
                취소
              </Button>
            </div>
          </div>
        ))}
      {mutation.error && <CatalogFailure message={mutation.error} />}
    </section>
  );
}
