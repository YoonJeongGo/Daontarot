import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useMemo, type ReactNode } from "react";

export function createAppQueryClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

/** Each SSR router owns its client; each authenticated browser identity gets
 * another isolated client. Discard caches and in-flight work on identity exit. */
export function AccountQueryProvider({
  requestClient,
  userId,
  children,
}: {
  requestClient: QueryClient;
  userId: string | null;
  children: ReactNode;
}) {
  const client = useMemo(
    () => (userId ? createAppQueryClient() : requestClient),
    [requestClient, userId],
  );
  useEffect(() => () => client.clear(), [client]);
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
