import { Link } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { SiteHeader } from "@/components/site-header";
import { SiteFooter } from "@/components/site-footer";

export function BookingConnectionFailure({ retry }: { retry: () => void }) {
  return (
    <div className="flex min-h-screen flex-col">
      <SiteHeader />
      <main className="container mx-auto flex-1 space-y-4 px-4 py-16">
        <h1 className="text-2xl font-semibold">예약 연결을 사용할 수 없습니다</h1>
        <p role="alert">
          예약 정보를 불러오지 못했습니다. 연결 상태를 확인한 뒤 다시 시도해 주세요.
        </p>
        <div className="flex flex-wrap gap-3">
          <Button type="button" onClick={retry}>
            예약 연결 다시 시도
          </Button>
          <Button variant="outline" asChild>
            <Link to="/counselors">선생님 찾아보기</Link>
          </Button>
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}
