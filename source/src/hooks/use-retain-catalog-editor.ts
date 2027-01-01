import { useRef } from "react";

/**
 * Keep an existing draft mounted only while rechecking its verified owner.
 * Callers supply the page's permission decision and keep the editor inert during
 * the recheck. Switching owners or completing a denial discards the draft.
 */
export function useRetainCatalogEditor(
  userId: string | null,
  loading: boolean,
  authorized: boolean,
) {
  const verifiedOwner = useRef<string | null>(null);
  if (verifiedOwner.current !== userId) verifiedOwner.current = null;
  if (!loading) verifiedOwner.current = authorized ? userId : null;
  return !!userId && verifiedOwner.current === userId;
}
