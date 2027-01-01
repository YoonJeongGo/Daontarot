import {
  Outlet,
  Link,
  createRootRouteWithContext,
  HeadContent,
  Scripts,
} from "@tanstack/react-router";
import type { QueryClient } from "@tanstack/react-query";
import { Toaster } from "sonner";
import { AuthProvider } from "@/lib/auth-provider";
import { useAuth } from "@/lib/auth";
import { AccountQueryProvider } from "@/lib/query-client";
import { TarotistPresenceTracker } from "@/components/tarotist-presence";
import { installToastDedupe } from "@/lib/toast-dedupe";
import { useBcPingResponder } from "@/lib/bc-debug";
import { installBookingAnalyticsAdapter } from "@/lib/booking-analytics-adapter";
import { initMotionPreference } from "@/lib/motion-preference";

import { useEffect } from "react";

import appCss from "../styles.css?url";

installToastDedupe();

function NotFoundComponent() {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <p className="text-5xl font-bold text-gold" aria-hidden="true">
          404
        </p>
        <h1 className="mt-4 text-xl font-semibold text-foreground">페이지를 찾을 수 없어요</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          주소를 확인하거나 홈에서 다시 찾아주세요.
        </p>
        <div className="mt-6">
          <Link
            to="/"
            className="inline-flex min-h-11 items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            홈으로 돌아가기
          </Link>
        </div>
      </div>
    </main>
  );
}

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1, viewport-fit=cover" },
      { name: "theme-color", content: "#06152b" },
      {
        name: "google-site-verification",
        content: "ZE3o6GDWHvUXih6oCswaCbA6ZAhL_JUJgjDK4WHe6Vg",
      },
      { title: "다온신타로 — 신비로운 타로 상담" },
      {
        name: "description",
        content:
          "전문 타로 선생님과 1:1 실시간·예약 상담. 다온신타로에서 운명의 카드를 만나보세요.",
      },
      { property: "og:title", content: "다온신타로 — 신비로운 타로 상담" },
      {
        property: "og:description",
        content: "전문 타로 선생님과 1:1 실시간·예약 상담 서비스",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
    links: [
      { rel: "manifest", href: "/manifest.webmanifest" },
      { rel: "apple-touch-icon", href: "/app-icon-192.png" },
      { rel: "stylesheet", href: appCss },
      { rel: "preconnect", href: "https://fonts.googleapis.com" },
      {
        rel: "preconnect",
        href: "https://fonts.gstatic.com",
        crossOrigin: "anonymous",
      },
      {
        rel: "stylesheet",
        href: "https://fonts.googleapis.com/css2?family=Cormorant+Garamond:wght@400;500;600;700&family=Noto+Sans+KR:wght@400;500;700&family=Noto+Serif+KR:wght@500;700&display=swap",
      },
    ],
  }),
  shellComponent: RootShell,
  component: RootComponent,
  notFoundComponent: NotFoundComponent,
});

function RootShell({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ko">
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}

function RootComponent() {
  useEffect(() => {
    if ("serviceWorker" in navigator && window.isSecureContext) {
      void navigator.serviceWorker.register("/offline-worker.js").catch(() => {
        // Private browsing or browser settings can disable offline navigation.
      });
    }
  }, []);
  useBcPingResponder("notifications-sync");
  useEffect(() => installBookingAnalyticsAdapter(), []);
  useEffect(() => initMotionPreference(), []);

  return (
    <AuthProvider>
      <AuthenticatedContent />
    </AuthProvider>
  );
}

function AuthenticatedContent() {
  const { user } = useAuth();
  const { queryClient } = Route.useRouteContext();
  return (
    <AccountQueryProvider requestClient={queryClient} userId={user?.id ?? null}>
      <TarotistPresenceTracker />
      <Outlet />
      <Toaster
        position="top-center"
        theme="dark"
        duration={3000}
        visibleToasts={1}
        toastOptions={{
          style: {
            background: "oklch(0.14 0.06 275)",
            border: "1px solid oklch(0.78 0.14 82 / 0.3)",
            color: "oklch(0.96 0.02 85)",
          },
        }}
      />
    </AccountQueryProvider>
  );
}
