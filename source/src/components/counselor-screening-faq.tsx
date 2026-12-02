import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { listCounselorScreeningFn } from "@/lib/support.functions";
import { counselorScreeningCategory } from "@/lib/support-types";
import { useCommunityLoad } from "@/lib/use-community-load";
import { SupportLoadState, SupportPager, supportPanel } from "./support-ui";

export function CounselorScreeningFaq() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    function openLinkedSection() {
      if (window.location.hash === "#counselor-screening") setOpen(true);
    }
    openLinkedSection();
    window.addEventListener("hashchange", openLinkedSection);
    return () => window.removeEventListener("hashchange", openLinkedSection);
  }, []);
  return (
    <section id="counselor-screening" className={supportPanel}>
      <h2>
        <button
          type="button"
          className="min-h-11 font-semibold underline"
          aria-expanded={open}
          aria-controls="screening-articles"
          onClick={() => setOpen(!open)}
        >
          {counselorScreeningCategory}
        </button>
      </h2>
      <div id="screening-articles" hidden={!open}>
        {open && <PublishedCriteria />}
      </div>
    </section>
  );
}

function PublishedCriteria() {
  const [page, setPage] = useState(1);
  const read = useServerFn(listCounselorScreeningFn);
  const result = useCommunityLoad(`screening:public:${page}`, true, () => read({ data: { page } }));
  return (
    <div className="space-y-3">
      <SupportLoadState {...result} />
      {result.data && (
        <>
          {!result.data.total && <p>현재 공개된 상담사 심사 기준이 없습니다.</p>}
          {result.data.items.map((article) => (
            <article key={article.id}>
              <h3 className="font-semibold">{article.title}</h3>
              <p className="whitespace-pre-wrap break-words">{article.body}</p>
            </article>
          ))}
          {result.data.total > result.data.size || page > 1 ? (
            <SupportPager
              page={page}
              total={result.data.total}
              size={result.data.size}
              onPage={setPage}
            />
          ) : null}
        </>
      )}
      <Link className="underline" to="/counselor-apply">
        입점 신청과 내 심사 상태 보기
      </Link>
    </div>
  );
}
