BEGIN;
-- One supported service today: booking consultation, 30 minutes. The existing
-- per-counselor price remains authoritative. No profile is enrolled by migration.
CREATE TABLE private.counselor_booking_options (
  counselor_id uuid PRIMARY KEY REFERENCES public.tarotists(id) ON DELETE CASCADE,
  option_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  party_sizes integer[] NOT NULL,
  published boolean NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  CHECK (cardinality(party_sizes) BETWEEN 1 AND 6 AND
         array_position(party_sizes,NULL) IS NULL AND
         party_sizes <@ ARRAY[1,2,3,4,5,6])
);
ALTER TABLE private.counselor_booking_options ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.counselor_booking_options FROM PUBLIC,anon,authenticated,service_role;
ALTER TABLE public.bookings ADD COLUMN booking_option_id uuid;

-- A PostgREST computed field on the existing counselor selection. Recheck the
-- actual profile even when this function is invoked with a constructed row.
CREATE FUNCTION public.booking_offer(public.tarotists) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private AS $$
  SELECT CASE WHEN o.published THEN jsonb_build_object('id',o.option_id,'partySizes',o.party_sizes)
              ELSE jsonb_build_object('id',NULL,'partySizes','[]'::jsonb) END
    FROM private.counselor_booking_options o JOIN public.tarotists t ON t.id=o.counselor_id
   WHERE t.id=$1.id AND t.is_active
$$;
REVOKE ALL ON FUNCTION public.booking_offer(public.tarotists) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.booking_offer(public.tarotists) TO anon,authenticated;

CREATE FUNCTION public.get_counselor_booking_option(_counselor_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private AS $$
DECLARE o private.counselor_booking_options;
BEGIN
  IF auth.uid() IS NULL OR NOT private.can_manage_tarotist(_counselor_id)
     OR NOT EXISTS (SELECT 1 FROM public.tarotists WHERE id=_counselor_id) THEN
    RAISE EXCEPTION 'Booking option management denied' USING ERRCODE='42501';
  END IF;
  SELECT * INTO o FROM private.counselor_booking_options WHERE counselor_id=_counselor_id;
  RETURN jsonb_build_object('revision',coalesce(o.revision,0),
    'partySizes',coalesce(o.party_sizes,ARRAY[1,2,3,4,5,6]),'published',coalesce(o.published,true));
END $$;
CREATE FUNCTION public.save_counselor_booking_option(
  _counselor_id uuid,_expected_revision integer,_party_sizes integer[],_published boolean
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private AS $$
DECLARE o private.counselor_booking_options; sizes integer[];
BEGIN
  -- Lock the same parent as reservation creation; this also serializes the first option.
  PERFORM 1 FROM public.tarotists WHERE id=_counselor_id AND auth.uid() IS NOT NULL
      AND (user_id=auth.uid() OR private.has_role(auth.uid(),'admin')) FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Booking option management denied' USING ERRCODE='42501';
  END IF;
  IF _expected_revision IS NULL OR _expected_revision<0 OR _published IS NULL
     OR _party_sizes IS NULL OR cardinality(_party_sizes) NOT BETWEEN 1 AND 6
     OR array_ndims(_party_sizes)<>1 OR array_position(_party_sizes,NULL) IS NOT NULL
     OR NOT (_party_sizes <@ ARRAY[1,2,3,4,5,6]) THEN
    RAISE EXCEPTION 'Invalid booking options' USING ERRCODE='23514';
  END IF;
  SELECT array_agg(DISTINCT n ORDER BY n) INTO sizes FROM unnest(_party_sizes) n;
  IF cardinality(sizes)<>cardinality(_party_sizes) THEN
    RAISE EXCEPTION 'Invalid booking options' USING ERRCODE='23514';
  END IF;
  SELECT * INTO o FROM private.counselor_booking_options WHERE counselor_id=_counselor_id;
  IF coalesce(o.revision,0)<>_expected_revision THEN
    RAISE EXCEPTION 'Booking options updated' USING ERRCODE='40001';
  END IF;
  INSERT INTO private.counselor_booking_options(counselor_id,party_sizes,published,revision)
  VALUES(_counselor_id,sizes,_published,_expected_revision+1)
  ON CONFLICT(counselor_id) DO UPDATE SET party_sizes=EXCLUDED.party_sizes,
    published=EXCLUDED.published,revision=EXCLUDED.revision;
  RETURN public.get_counselor_booking_option(_counselor_id);
END $$;
REVOKE ALL ON FUNCTION public.get_counselor_booking_option(uuid),
  public.save_counselor_booking_option(uuid,integer,integer[],boolean) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.get_counselor_booking_option(uuid),
  public.save_counselor_booking_option(uuid,integer,integer[],boolean) TO authenticated;

CREATE OR REPLACE FUNCTION public.enforce_booking_price() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private AS $$
DECLARE base integer; o private.counselor_booking_options;
BEGIN
  IF TG_OP='UPDATE' THEN
    IF NEW.booking_option_id IS DISTINCT FROM OLD.booking_option_id THEN
      RAISE EXCEPTION 'Stored booking option cannot change' USING ERRCODE='23514';
    END IF;
    IF (NEW.tarotist_id,NEW.party_size,NEW.duration_min,NEW.price)
       IS NOT DISTINCT FROM (OLD.tarotist_id,OLD.party_size,OLD.duration_min,OLD.price) THEN
      RETURN NEW;
    END IF;
    -- Preserve the existing administrative adjustment privilege.
    IF private.has_role(auth.uid(),'admin') THEN RETURN NEW; END IF;
  END IF;
  SELECT price_30min INTO base FROM public.tarotists WHERE id=NEW.tarotist_id FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Unknown tarotist for booking'; END IF;
  SELECT * INTO o FROM private.counselor_booking_options WHERE counselor_id=NEW.tarotist_id;
  IF o.option_id IS NOT NULL THEN
    IF o.published IS NOT TRUE OR NEW.booking_option_id IS DISTINCT FROM o.option_id
       OR NEW.duration_min IS DISTINCT FROM 30 OR NOT (NEW.party_size=ANY(o.party_sizes)) THEN
      RAISE EXCEPTION 'Booking option unavailable' USING ERRCODE='23514';
    END IF;
  ELSIF NEW.booking_option_id IS NOT NULL THEN
    RAISE EXCEPTION 'Booking option unavailable' USING ERRCODE='23514';
  ELSIF TG_OP='INSERT' AND NEW.user_id IS DISTINCT FROM auth.uid() AND private.has_role(auth.uid(),'admin') THEN
    -- Historical back-office entry for a different owner on an unconfigured profile.
    RETURN NEW;
  END IF;
  IF TG_OP='INSERT' AND NEW.user_id=auth.uid() AND NEW.duration_min IS DISTINCT FROM 30 THEN
    RAISE EXCEPTION 'Booking option unavailable' USING ERRCODE='23514';
  END IF;
  IF base IS NULL OR base<=0 THEN
    RAISE EXCEPTION 'Invalid booking price' USING ERRCODE='23514';
  END IF;
  NEW.price := base * greatest(1,NEW.duration_min/30) * greatest(1,NEW.party_size);
  RETURN NEW;
END $$;
DROP TRIGGER enforce_booking_price_trg ON public.bookings;
CREATE TRIGGER enforce_booking_price_trg BEFORE INSERT OR UPDATE OF
    price,tarotist_id,duration_min,party_size,booking_option_id ON public.bookings
  FOR EACH ROW EXECUTE FUNCTION public.enforce_booking_price();
COMMIT;
