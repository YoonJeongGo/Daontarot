import { Link } from "@tanstack/react-router";
import { Moon, Instagram, MessageCircle } from "lucide-react";
import { getPublicLinks } from "@/lib/public-links";

export function SiteFooter() {
  const links = getPublicLinks();
  return (
    <footer className="border-t border-gold/15 bg-background/50 mt-12 pb-[calc(4rem+env(safe-area-inset-bottom,0px))] md:pb-0">
      <div className="container mx-auto px-4 py-6">
        <div className="flex flex-wrap gap-6">
          <div className="min-w-0 flex-[1_1_12rem]">
            <div className="flex items-center gap-2 mb-4">
              <Moon className="h-5 w-5 shrink-0 text-gold" />
              <span className="font-display text-lg font-semibold text-shimmer">다온신타로</span>
            </div>
            <p className="text-sm text-muted-foreground max-w-sm leading-relaxed">
              선생님과 1:1 실시간·예약 상담
            </p>
          </div>

          <div className="@container min-w-0 flex-[2_1_22rem]">
            <h2 className="font-display text-sm font-semibold text-gold mb-4">서비스</h2>
            <ul className="grid gap-x-4 text-sm text-muted-foreground @min-[18rem]:grid-cols-2 [&_a]:inline-flex [&_a]:min-h-11 [&_a]:items-center">
              <li>
                <Link to="/messages" className="hover:text-gold">
                  문의 채팅
                </Link>
              </li>
              <li>
                <Link to="/community" className="hover:text-gold">
                  커뮤니티
                </Link>
              </li>
              <li>
                <Link to="/questions" className="hover:text-gold">
                  고민 Q&A
                </Link>
              </li>
              <li>
                <Link to="/reviews" className="hover:text-gold">
                  후기
                </Link>
              </li>
              <li>
                <Link to="/news" className="hover:text-gold">
                  상담사 소식
                </Link>
              </li>
              <li>
                <Link to="/counselor-dashboard" className="hover:text-gold">
                  선생님 상담실
                </Link>
              </li>
              <li>
                <Link to="/counselor-bookings" className="hover:text-gold">
                  담당 예약
                </Link>
              </li>
              <li>
                <Link to="/counselor-apply" className="hover:text-gold">
                  상담사 입점 신청
                </Link>
              </li>
              <li>
                <Link to="/support" search={{ topic: "onboarding" }} className="hover:text-gold">
                  입점 문의
                </Link>
              </li>
              <li>
                <Link to="/counselors" className="hover:text-gold">
                  상담사 찾기
                </Link>
              </li>
              <li>
                <Link to="/mypage" className="hover:text-gold transition-colors">
                  내 예약 · 상담방
                </Link>
              </li>
              <li>
                <Link to="/support" className="hover:text-gold">
                  고객센터 · 내 문의
                </Link>
              </li>
              {links.supportPhone && (
                <li>
                  <a href={links.supportPhone} className="hover:text-gold">
                    고객센터 전화하기
                  </a>
                </li>
              )}
              <li>
                <Link to="/help" className="hover:text-gold">
                  자주 묻는 질문
                </Link>
              </li>
              <li>
                <Link to="/notices" className="hover:text-gold">
                  서비스 공지
                </Link>
              </li>
              <li>
                <Link to="/policies" className="hover:text-gold">
                  정책 문서
                </Link>
              </li>
              <li>
                <Link to="/consult" className="hover:text-gold transition-colors">
                  예약 상담
                </Link>
              </li>
              <li>
                <Link to="/pricing" className="hover:text-gold transition-colors">
                  상담 요금 안내
                </Link>
              </li>
            </ul>
          </div>

          {(links.instagram || links.contact || links.channels?.length > 0) && (
            <div className="min-w-0 flex-[1_1_12rem]">
              <h2 className="font-display text-sm font-semibold text-gold mb-4">공식 채널</h2>
              <div className="flex flex-wrap gap-3 break-keep">
                {links.instagram && (
                  <a
                    href={links.instagram}
                    className="grid size-11 place-items-center rounded-full border border-gold/30 text-muted-foreground hover:text-gold hover:border-gold transition-colors"
                    aria-label="Instagram"
                  >
                    <Instagram className="h-4 w-4" />
                  </a>
                )}
                {links.contact && (
                  <a
                    href={links.contact}
                    className="grid size-11 place-items-center rounded-full border border-gold/30 text-muted-foreground hover:text-gold hover:border-gold transition-colors"
                    aria-label="카카오톡"
                  >
                    <MessageCircle className="h-4 w-4" />
                  </a>
                )}
                {links.channels?.map(({ label, href }) => (
                  <a
                    key={label}
                    href={href}
                    className="inline-flex min-h-11 items-center text-sm underline"
                  >
                    {label}
                  </a>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="mt-10 pt-6 border-t border-border/30 text-xs text-muted-foreground flex flex-wrap justify-between gap-2">
          <p>© 2026 다온신타로. All rights reserved.</p>
          <div className="flex flex-wrap gap-3">
            <a className="inline-flex min-h-11 items-center" href={links.terms}>
              이용약관
            </a>
            <a className="inline-flex min-h-11 items-center" href={links.privacy}>
              개인정보처리방침
            </a>
          </div>
        </div>
      </div>
    </footer>
  );
}
