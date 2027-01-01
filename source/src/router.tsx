import { DefaultErrorComponent } from "./components/route-error";
import { createRouter } from "@tanstack/react-router";
import { routeTree } from "./routeTree.gen";
import { createAppQueryClient } from "./lib/query-cache";
import { parseBookingSearch } from "./lib/booking-search-parser";

export const getRouter = () => {
  const router = createRouter({
    routeTree,
    parseSearch: parseBookingSearch,
    context: { queryClient: createAppQueryClient() },
    scrollRestoration: true,
    defaultPreloadStaleTime: 0,
    defaultErrorComponent: DefaultErrorComponent,
  });

  return router;
};
