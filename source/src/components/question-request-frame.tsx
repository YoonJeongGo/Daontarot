import { type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { SiteHeader } from "./site-header";
import { SiteFooter } from "./site-footer";

export function QuestionRequestFrame({
  children,
  admin = false,
}: {
  children: ReactNode;
  admin?: boolean;
}) {
  return (
    <>
      <SiteHeader />
      <main className="container mx-auto max-w-4xl space-y-5 px-4 py-6 pb-36 break-words">
        <Link to={admin ? "/admin" : "/mypage"} className="underline">
          뒤로
        </Link>
        <h1 className="text-2xl font-bold">{admin ? "질문 의뢰 관리" : "질문 의뢰"}</h1>
        <p className="text-sm">시험 이용권 · 실제 결제와 연결되지 않아요.</p>
        {children}
      </main>
      <SiteFooter />
    </>
  );
}
