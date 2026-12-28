import { useServerFn } from "@tanstack/react-start";
import { teacherInboxFn } from "@/lib/teacher-inbox.functions";
import { useCommunityLoad } from "@/lib/use-community-load";
import { useInquiryEvents } from "@/lib/use-inquiry-chat";
export function useTeacherInbox(actorId: string, counselorId: string, bookingIds: string[]) {
  const get = useServerFn(teacherInboxFn);
  const inbox = useCommunityLoad(
    `teacher-inbox:${actorId}:${counselorId}:${bookingIds.join(",")}`,
    true,
    async () => {
      const data = await get({ data: { actorId, counselorId, bookingIds } });
      if (data.actorId !== actorId || data.counselorId !== counselorId)
        throw Error("계정이 변경되었습니다.");
      return data;
    },
    false,
    true,
  );
  useInquiryEvents(actorId, null, inbox.reload);
  const links = new Map(
    inbox.data?.linked.map(({ bookingId, roomId }) => [bookingId, roomId] as const),
  );
  return { ...inbox, links };
}
