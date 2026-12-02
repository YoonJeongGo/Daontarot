import { createServerFn } from "@tanstack/react-start";
import { setResponseHeader } from "@tanstack/react-start/server";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  callCatalogManagement,
  catalogManagementNotices,
  parseCatalogManagementInput,
} from "./catalog-management-feedback";
import { venueChange, venueScope, venueState, type VenueScope } from "./counselor-venue";

function managedVenue(
  client: unknown,
  userId: string,
  scope: VenueScope,
  rpc: string,
  args: Record<string, unknown>,
) {
  setResponseHeader("Cache-Control", "private, no-store");
  setResponseHeader("Vary", "Authorization");
  if (userId !== scope.actorId) throw new Error(catalogManagementNotices.forbidden);
  return callCatalogManagement(
    client,
    rpc,
    { _counselor_id: scope.counselorId, ...args },
    (raw) => {
      const state = venueState.parse(raw);
      if (state.actorId !== userId || state.counselorId !== scope.counselorId)
        throw new Error("Venue response scope mismatch");
      return state;
    },
  );
}

export const getManagedVenueFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => parseCatalogManagementInput(venueScope, raw))
  .handler(({ data, context }) =>
    managedVenue(context.supabase, context.userId, data, "get_managed_counselor_venue", {}),
  );

export const changeManagedVenueFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => parseCatalogManagementInput(venueChange, raw))
  .handler(({ data, context }) =>
    managedVenue(context.supabase, context.userId, data, "change_counselor_venue", {
      _action: data.action,
      _revision: data.revision,
      _draft: data.action === "save" ? data.draft : null,
    }),
  );
