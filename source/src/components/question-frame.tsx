import { type ReactNode } from "react";
import { SiteHeader } from "./site-header";
import { SiteFooter } from "./site-footer";

export function QuestionFrame({
  title,
  children,
  showCreate = true,
  listReturnTo,
}: {
  title: string;
  children: ReactNode;
  showCreate?: boolean;
  listReturnTo?: string;
}) {
  return (
    <>
      <SiteHeader />
      <main className="container mx-auto max-w-4xl px-4 py-6 pb-24 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-2xl font-bold">{title}</h1>
          {showCreate && (
            <a
              className="rounded-lg bg-primary px-4 py-2 text-primary-foreground"
              href="/questions/write"
            >
              질문하기
            </a>
          )}
        </div>
        <nav aria-label="고민 상담 메뉴" className="flex flex-wrap gap-4 text-sm underline">
          {listReturnTo && (
            <a href={listReturnTo} data-testid="question-list-return">
              목록으로
            </a>
          )}
          <a href="/questions">모든 질문</a>
          <a href="/questions?scope=mine">내 질문</a>
          <a href="/questions?scope=inbox">받은 질문</a>
          <a href="/community">커뮤니티</a>
        </nav>
        {children}
      </main>
      <SiteFooter />
    </>
  );
}
