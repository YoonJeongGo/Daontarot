import { depositReview } from "@/lib/deposit-review";
import { useEffect } from "react";
import { Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useAuth } from "@/lib/auth";
import { useCommunityLoad } from "@/lib/use-community-load";
import {
  counselorBookingLabels,
  counselorBookingsHref,
  type CounselorBookingSearch,
} from "@/lib/counselor-bookings";
import { listCounselorBookingsFn } from "@/lib/counselor-bookings.functions";
import { CounselorQuoteRooms } from "./counselor-quote-rooms";
import { SiteHeader } from "./site-header";
import { SiteFooter } from "./site-footer";
import { SupportLoadState, SupportPager, supportInput } from "./support-ui";
import { Button } from "./ui/button";
import { TeacherBookingActions, TeacherBookingMode } from "./teacher-booking-actions";
import { useTeacherInbox } from "@/lib/use-teacher-inbox";

type Props = {
  search: CounselorBookingSearch;
  change: (s: CounselorBookingSearch, replace?: boolean) => void;
};
export function CounselorBookingsPage({ search, change }: Props) {
  const { user, loading } = useAuth();
  return (
    <>
      <SiteHeader teacherPage />
      <main className="container mx-auto max-w-3xl space-y-5 px-4 pt-8 pb-32">
        <h1 className="text-2xl font-bold">담당 예약 내역</h1>
        {loading ? (
          <p role="status">계정 확인 중</p>
        ) : !user ? (
          <Button asChild>
            <Link to="/login" search={{ redirectTo: counselorBookingsHref(search) }}>
              로그인
            </Link>
          </Button>
        ) : (
          <OwnedBookings key={user.id} actorId={user.id} search={search} change={change} />
        )}
      </main>
      <SiteFooter />
    </>
  );
}
function OwnedBookings({ actorId, search, change }: Props & { actorId: string }) {
  const list = useServerFn(listCounselorBookingsFn);
  const result = useCommunityLoad(counselorBookingsHref(search) + ":" + actorId, true, async () => {
    const data = await list({ data: search });
    if (data.actorId !== actorId) throw Error("계정이 변경되었습니다.");
    return data;
  });
  const data = result.data;
  useEffect(() => {
    if (data?.profile && data.page !== search.page) change({ ...search, page: data.page }, true);
  }, [data, search, change]);
  return (
    <>
      <SupportLoadState {...result} />
      {data && !data.profiles.length && <p>연결된 상담 프로필이 없어요.</p>}
      {data && data.profiles.length > 0 && (
        <>
          <label className="block space-y-1 text-sm">
            <span>상담 프로필</span>
            <select
              className={supportInput}
              value={data.profile?.id ?? ""}
              onChange={(e) => change({ ...search, profile: e.target.value || undefined, page: 1 })}
            >
              {!data.profile && <option value="">프로필 선택</option>}
              {data.profiles.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          {!data.profile ? (
            <p>
              {search.profile
                ? "요청한 프로필에 접근할 수 없어요. 내 프로필을 선택해 주세요."
                : "예약을 볼 프로필을 선택해 주세요."}
            </p>
          ) : (
            <>
              <CounselorQuoteRooms
                key={data.profile.id}
                actorId={actorId}
                counselorId={data.profile.id}
              />
              <label className="block space-y-1 text-sm">
                <span>예약 상태</span>
                <select
                  className={supportInput}
                  value={search.status}
                  onChange={(e) =>
                    change({
                      ...search,
                      profile: data.profile!.id,
                      status: e.target.value as CounselorBookingSearch["status"],
                      page: 1,
                    })
                  }
                >
                  {Object.entries(counselorBookingLabels).map(([id, label]) => (
                    <option key={id} value={id}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <p role="status" className="text-sm">
                예약 {data.total}건
              </p>
              {!data.items.length ? (
                <p>조건에 맞는 예약이 없어요.</p>
              ) : (
                <AssignedRows
                  key={data.profile.id}
                  actorId={actorId}
                  counselorId={data.profile.id}
                  items={data.items}
                  search={{ ...search, profile: data.profile.id, page: data.page }}
                />
              )}
              <SupportPager
                page={data.page}
                size={data.size}
                total={data.total}
                onPage={(page) => change({ ...search, profile: data.profile!.id, page })}
              />
            </>
          )}
        </>
      )}
      <Link className="underline" to="/mypage">
        마이페이지로
      </Link>
    </>
  );
}

function AssignedRows({
  actorId,
  counselorId,
  items,
  search,
}: {
  actorId: string;
  counselorId: string;
  items: Awaited<ReturnType<typeof listCounselorBookingsFn>>["items"];
  search: CounselorBookingSearch;
}) {
  const inbox = useTeacherInbox(
    actorId,
    counselorId,
    items.map((row) => row.id),
  );
  return (
    <>
      {inbox.error && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
          <span>연결된 고객 문의를 확인하지 못했어요.</span>
          <Button size="sm" variant="outline" onClick={inbox.reload}>
            다시 확인
          </Button>
          <Link className="underline" to="/messages">
            문의함 열기
          </Link>
        </div>
      )}
      <ul className="space-y-2" aria-label="담당 예약">
        {items.map((row) => (
          <li key={row.id} className="rounded-xl border bg-card/40">
            <Link
              to="/booking/$bookingId"
              params={{ bookingId: row.id }}
              search={{
                bookingListReturn: counselorBookingsHref(search),
              }}
              className="block space-y-1 rounded-lg px-4 py-3 break-words hover:bg-gold/5"
            >
              <strong>
                {row.booking_date} · {row.is_instant ? null : row.booking_time.slice(0, 5)}
              </strong>{" "}
              <TeacherBookingMode instant={row.is_instant} />
              <span className="block">
                {depositReview(row) ??
                  counselorBookingLabels[row.status as keyof typeof counselorBookingLabels] ??
                  row.status}
              </span>
              <span className="block text-sm">
                {row.party_size == null ? "인원 미확인" : row.party_size + "명"} ·{" "}
                {row.duration_min}분 ·{" "}
                {row.price == null ? "금액 미확인" : row.price.toLocaleString("ko-KR") + "원"}
              </span>
            </Link>
            <TeacherBookingActions
              schedule={row}
              actorId={actorId}
              canOpen={inbox.data?.startable?.includes(row.id)}
              bookingId={row.id}
              status={depositReview(row) ? "pending_payment" : row.status}
              roomId={inbox.links.get(row.id)}
            />
          </li>
        ))}
      </ul>
    </>
  );
}
