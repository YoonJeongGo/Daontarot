-- A read-only view of the caller's test points. The existing dashboard also
-- includes coupon status changes which have zero effect on the balance.
BEGIN;
CREATE FUNCTION public.benefit_point_history(_page integer DEFAULT 1)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  actor uuid := private.support_require_user();
  page_size constant integer := 20;
  result jsonb;
BEGIN
  IF _page IS NULL OR _page NOT BETWEEN 1 AND 10000 THEN
    RAISE EXCEPTION 'BENEFIT_INVALID';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM private.benefit_settings WHERE singleton AND allow_test)
     OR NOT EXISTS (SELECT 1 FROM private.benefit_test_participants WHERE user_id = actor) THEN
    RETURN jsonb_build_object('available', false);
  END IF;

  WITH changes AS (
    SELECT id, kind, points, balance_after, policy_id, created_at
    FROM private.benefit_events
    WHERE owner_id = actor AND points <> 0
  ), slice AS (
    SELECT c.*, p.version
    FROM (SELECT * FROM changes ORDER BY id DESC
          LIMIT page_size OFFSET (_page - 1) * page_size) c
    LEFT JOIN private.benefit_policies p ON p.id = c.policy_id
  )
  SELECT jsonb_build_object(
    'available', true,
    'balance', COALESCE((SELECT balance FROM private.benefit_wallets WHERE user_id = actor), 0),
    'total', (SELECT count(*) FROM changes),
    'page', _page,
    'size', page_size,
    'events', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', id, 'kind', kind, 'points', points, 'balanceAfter', balance_after,
        'policyVersion', version, 'createdAt', created_at
      ) ORDER BY id DESC) FROM slice
    ), '[]'::jsonb)
  ) INTO result;
  RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION public.benefit_point_history(integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.benefit_point_history(integer) TO authenticated;
COMMIT;
