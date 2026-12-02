-- Entitlements for designated simulation bookings. No payment or booking fields are written.
BEGIN;
CREATE TABLE private.trial_consult_pass_uses (
  booking_id uuid PRIMARY KEY REFERENCES public.bookings(id),
  pass_id uuid NOT NULL REFERENCES private.trial_consult_pass_allocations(id),
  applied_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  returned_at timestamptz
);
CREATE UNIQUE INDEX trial_consult_pass_one_active_use ON private.trial_consult_pass_uses(pass_id)
  WHERE returned_at IS NULL;
ALTER TABLE private.trial_consult_pass_uses ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.trial_consult_pass_uses FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.trial_consult_pass_usage(_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid := private.benefit_actor(); pass private.trial_consult_pass_allocations;
BEGIN
  SELECT * INTO pass FROM private.trial_consult_pass_allocations
    WHERE id=_id AND owner_id=actor AND exchanged_at IS NOT NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'BENEFIT_UNAVAILABLE'; END IF;
  RETURN jsonb_build_object(
    'actorId',actor,'id',pass.id,
    'history',COALESCE((SELECT jsonb_agg(jsonb_build_object(
      'bookingId',b.id,'date',b.booking_date,'time',to_char(b.booking_time,'HH24:MI'),
      'appliedAt',u.applied_at,'returnedAt',u.returned_at) ORDER BY u.applied_at DESC,b.id)
      FROM private.trial_consult_pass_uses u JOIN public.bookings b ON b.id=u.booking_id
      WHERE u.pass_id=pass.id AND b.user_id=actor AND b.tarotist_id=pass.counselor_id), '[]'::jsonb),
    'eligible',COALESCE((SELECT jsonb_agg(jsonb_build_object(
      'bookingId',b.id,'date',b.booking_date,'time',to_char(b.booking_time,'HH24:MI'))
      ORDER BY b.booking_date,b.booking_time,b.id) FROM (
        SELECT b.id,b.booking_date,b.booking_time FROM public.bookings b
        JOIN private.trial_consult_pass_offers o ON o.counselor_id=b.tarotist_id AND o.published
        JOIN public.tarotists t ON t.id=b.tarotist_id AND t.is_active
        WHERE b.user_id=actor AND b.tarotist_id=pass.counselor_id AND b.payment_environment='simulation'
          AND b.status IN ('pending_payment','confirmed')
          AND NOT EXISTS (SELECT 1 FROM private.trial_consult_pass_uses u
            WHERE u.booking_id=b.id OR (u.pass_id=pass.id AND u.returned_at IS NULL))
        ORDER BY b.booking_date,b.booking_time,b.id LIMIT 50
      ) b), '[]'::jsonb)
  );
END $$;

CREATE FUNCTION public.apply_trial_consult_pass(_id uuid,_booking_id uuid,_request_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid := private.benefit_actor(); pass private.trial_consult_pass_allocations;
  payload jsonb := jsonb_build_object('id',_id,'bookingId',_booking_id); receipt jsonb;
BEGIN
  receipt:=private.support_cached_request(_request_id,'apply_trial_consult_pass',payload);
  IF receipt IS NOT NULL THEN RETURN receipt; END IF;
  SELECT * INTO pass FROM private.trial_consult_pass_allocations
    WHERE id=_id AND owner_id=actor AND exchanged_at IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'BENEFIT_UNAVAILABLE'; END IF;
  PERFORM 1 FROM public.bookings b
    JOIN private.trial_consult_pass_offers o ON o.counselor_id=b.tarotist_id AND o.published
    JOIN public.tarotists t ON t.id=b.tarotist_id AND t.is_active
    JOIN private.benefit_settings s ON s.singleton AND s.allow_test
    JOIN private.benefit_test_participants p ON p.user_id=actor
    WHERE b.id=_booking_id AND b.user_id=actor AND b.tarotist_id=pass.counselor_id
      AND b.payment_environment='simulation' AND b.status IN ('pending_payment','confirmed')
    FOR SHARE OF b,o,t,s,p;
  IF NOT FOUND THEN RAISE EXCEPTION 'BENEFIT_UNAVAILABLE'; END IF;
  INSERT INTO private.trial_consult_pass_uses(booking_id,pass_id) VALUES(_booking_id,_id)
    ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RAISE EXCEPTION 'BENEFIT_CONFLICT'; END IF;
  receipt:=payload || jsonb_build_object('actorId',actor);
  RETURN private.support_finish_request(_request_id,'apply_trial_consult_pass',payload,receipt);
END $$;

CREATE FUNCTION private.return_simulation_consult_pass() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  UPDATE private.trial_consult_pass_uses SET returned_at=clock_timestamp()
    WHERE booking_id=NEW.id AND returned_at IS NULL;
  RETURN NEW;
END $$;
CREATE TRIGGER return_simulation_consult_pass AFTER UPDATE OF status ON public.bookings
  FOR EACH ROW WHEN (NEW.payment_environment='simulation' AND NEW.status='cancelled'
    AND OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION private.return_simulation_consult_pass();

REVOKE ALL ON FUNCTION private.return_simulation_consult_pass(),public.trial_consult_pass_usage(uuid),
  public.apply_trial_consult_pass(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.trial_consult_pass_usage(uuid),public.apply_trial_consult_pass(uuid,uuid,uuid)
  TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
