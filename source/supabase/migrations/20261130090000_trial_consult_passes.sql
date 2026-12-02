-- Synthetic pass allocations are separate from discount coupons, points and bookings.
-- Offers and member allocations are empty until explicitly prepared in an isolated database.
BEGIN;
CREATE TABLE private.trial_consult_pass_offers (
  counselor_id uuid PRIMARY KEY REFERENCES public.tarotists(id),
  published boolean NOT NULL DEFAULT false
);
CREATE TABLE private.trial_consult_pass_allocations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES auth.users(id),
  counselor_id uuid NOT NULL REFERENCES private.trial_consult_pass_offers(counselor_id),
  exchanged_at timestamptz,
  UNIQUE (owner_id, counselor_id)
);
ALTER TABLE private.trial_consult_pass_offers ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.trial_consult_pass_allocations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.trial_consult_pass_offers,private.trial_consult_pass_allocations
  FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.list_trial_consult_pass_offers() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object('counselorId',t.id,'name',t.name) ORDER BY t.name,t.id),'[]')
  FROM private.trial_consult_pass_offers o JOIN public.tarotists t ON t.id=o.counselor_id
  WHERE o.published AND t.is_active AND EXISTS (SELECT 1 FROM private.benefit_settings WHERE singleton AND allow_test)
$$;

CREATE FUNCTION public.my_trial_consult_passes() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.support_require_user(); items jsonb;
BEGIN
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id',a.id,'counselorId',a.counselor_id,
    'name',CASE WHEN t.is_active THEN t.name ELSE NULL END,'exchangedAt',a.exchanged_at)
    ORDER BY a.exchanged_at DESC NULLS LAST,a.id),'[]') INTO items
  FROM private.trial_consult_pass_allocations a JOIN private.trial_consult_pass_offers o USING(counselor_id)
  JOIN public.tarotists t ON t.id=a.counselor_id
  WHERE a.owner_id=actor AND (a.exchanged_at IS NOT NULL OR (o.published AND t.is_active))
    AND EXISTS (SELECT 1 FROM private.benefit_settings WHERE singleton AND allow_test)
    AND EXISTS (SELECT 1 FROM private.benefit_test_participants p WHERE p.user_id=actor);
  RETURN jsonb_build_object('actorId',actor,'items',items);
END $$;

CREATE FUNCTION public.exchange_trial_consult_pass(_id uuid,_request_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.benefit_actor(); item private.trial_consult_pass_allocations;
  payload jsonb:=jsonb_build_object('id',_id); receipt jsonb;
BEGIN
  receipt:=private.support_cached_request(_request_id,'exchange_trial_consult_pass',payload);
  IF receipt IS NOT NULL THEN RETURN receipt; END IF;
  SELECT * INTO item FROM private.trial_consult_pass_allocations WHERE id=_id AND owner_id=actor FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'BENEFIT_UNAVAILABLE'; END IF;
  IF item.exchanged_at IS NOT NULL THEN RAISE EXCEPTION 'BENEFIT_CONFLICT'; END IF;
    PERFORM 1 FROM private.trial_consult_pass_offers o JOIN public.tarotists t ON t.id=o.counselor_id
      JOIN private.benefit_settings s ON s.singleton AND s.allow_test
      JOIN private.benefit_test_participants p ON p.user_id=actor
      WHERE o.counselor_id=item.counselor_id AND o.published AND t.is_active FOR SHARE OF o,t,s,p;
    IF NOT FOUND THEN RAISE EXCEPTION 'BENEFIT_UNAVAILABLE'; END IF;
    UPDATE private.trial_consult_pass_allocations SET exchanged_at=clock_timestamp()
      WHERE id=item.id RETURNING * INTO item;
  receipt:=jsonb_build_object('actorId',actor,'id',item.id,'exchangedAt',item.exchanged_at);
  RETURN private.support_finish_request(_request_id,'exchange_trial_consult_pass',payload,receipt);
END $$;
REVOKE ALL ON FUNCTION public.list_trial_consult_pass_offers(), public.my_trial_consult_passes(),
  public.exchange_trial_consult_pass(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.list_trial_consult_pass_offers() TO anon,authenticated;
GRANT EXECUTE ON FUNCTION public.my_trial_consult_passes(),public.exchange_trial_consult_pass(uuid,uuid) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
