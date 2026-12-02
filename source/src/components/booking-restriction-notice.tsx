import { getPublicLinks } from "@/lib/public-links";
export function BookingRestrictionNotice() {
  const contact = getPublicLinks().contact;
  return (
    <div role="alert" className="my-3 rounded-md border border-border bg-card p-3 text-sm">
      <p>
        이 상담사에게 신규 예약을 할 수 없습니다. 기존 예약과 완료 상담 후기 권리는 유지되며 다른
        상담사는 예약할 수 있습니다.
      </p>
      {contact ? (
        <a
          className="mt-1 inline-block underline text-gold"
          href={contact}
          target="_blank"
          rel="noopener noreferrer"
        >
          예약 제한 문의
        </a>
      ) : (
        <p className="mt-1 text-muted-foreground">
          문의 링크가 아직 등록되지 않았습니다. 기존에 안내받은 상담 창구로 문의해주세요.
        </p>
      )}
    </div>
  );
}
