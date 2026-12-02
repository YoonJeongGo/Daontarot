import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { listCounselorQuoteRoomsFn } from "@/lib/inquiry-quotes.functions";
import { useCommunityLoad } from "@/lib/use-community-load";
import { SupportLoadState, SupportPager } from "./support-ui";
import { Button } from "./ui/button";

export function CounselorQuoteRooms({
  actorId,
  counselorId,
}: {
  actorId: string;
  counselorId: string;
}) {
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(1);
  const get = useServerFn(listCounselorQuoteRoomsFn);
  const list = useCommunityLoad(`counselor-quotes:${actorId}:${counselorId}:${page}`, open, () =>
    get({ data: { actorId, counselorId, page } }),
  );
  return (
    <section className="space-y-3">
      <Button type="button" variant="outline" aria-expanded={open} onClick={() => setOpen(!open)}>
        내가 제시한 견적
      </Button>
      {open && (
        <>
          <SupportLoadState {...list} />
          {list.data &&
            (list.data.total ? (
              <>
                <ul aria-label="견적이 있는 문의방" className="space-y-2">
                  {list.data.items.map((row) => (
                    <li key={row.roomId}>
                      <Link
                        to="/messages/$roomId"
                        params={{ roomId: row.roomId }}
                        search={{ quoteView: 1 }}
                        className="break-words underline"
                      >
                        {row.title}
                      </Link>
                      <time
                        dateTime={row.createdAt}
                        className="block text-xs text-muted-foreground"
                      >
                        {new Date(row.createdAt).toLocaleString("ko-KR", {
                          timeZone: "Asia/Seoul",
                        })}
                      </time>
                    </li>
                  ))}
                </ul>
                {list.data.total > 10 && (
                  <SupportPager
                    page={list.data.page}
                    total={list.data.total}
                    size={10}
                    onPage={setPage}
                  />
                )}
              </>
            ) : (
              <p>제시한 견적이 없습니다.</p>
            ))}
        </>
      )}
    </section>
  );
}
