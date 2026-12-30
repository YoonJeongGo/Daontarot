-- Only teacher-authored responses to three fixed, fictional prompts are published.
-- Neither the examples nor their comparison read consultation or inquiry messages.
BEGIN;

CREATE TABLE private.voice_samples (
  counselor uuid PRIMARY KEY REFERENCES public.tarotists(id) ON DELETE CASCADE,
  author uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  answers jsonb NOT NULL CHECK (jsonb_typeof(answers)='object'),
  revision integer NOT NULL CHECK (revision>0),
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE private.voice_matches (
  booking uuid PRIMARY KEY REFERENCES public.bookings(id) ON DELETE CASCADE,
  counselor uuid NOT NULL REFERENCES private.voice_samples(counselor) ON DELETE CASCADE,
  customer uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  revision integer NOT NULL,
  matches boolean NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX voice_responses ON private.voice_matches(counselor,revision,customer,recorded_at DESC);
ALTER TABLE private.voice_samples ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.voice_matches ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.voice_samples,private.voice_matches FROM PUBLIC,anon,authenticated,service_role;

-- One read for a profile or a comparison. Count only the latest answer per customer,
-- for the current revision. Avoid public individual feedback and small-group results.
CREATE FUNCTION public.list_voice_samples(_counselors uuid[]) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF _counselors IS NULL OR cardinality(_counselors) NOT BETWEEN 1 AND 3
     OR array_ndims(_counselors)<>1 OR array_position(_counselors,NULL) IS NOT NULL
  THEN RAISE EXCEPTION 'INVALID'; END IF;
  RETURN (
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'counselorId',v.counselor, 'answers',v.answers,
      'summary',(SELECT CASE WHEN count(*)>=5 THEN
         jsonb_build_object('total',count(*),'matched',count(*) FILTER (WHERE latest.matches))
       END FROM (
          SELECT DISTINCT ON (m.customer) m.matches
          FROM private.voice_matches m JOIN public.bookings b ON b.id=m.booking
          WHERE m.counselor=v.counselor AND m.revision=v.revision
            AND b.status='completed' AND b.payment_status='paid' AND b.refunded_at IS NULL
          ORDER BY m.customer,m.recorded_at DESC
       ) latest)
    )), '[]'::jsonb)
    FROM private.voice_samples v JOIN public.tarotists t ON t.id=v.counselor
    WHERE v.counselor=ANY(_counselors) AND t.is_active AND t.user_id=v.author AND v.answers<>'{}'
  );
END $$;

-- A null payload reads the management view. An empty object withdraws the examples.
-- A moderator may withdraw problematic examples but cannot write as another teacher.
CREATE FUNCTION public.manage_voice_samples(_actor uuid,_counselor uuid,
  _revision integer DEFAULT NULL,_answers jsonb DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  owner_id uuid; rev integer; saved jsonb; entry record;
BEGIN
  IF _actor IS NULL OR auth.uid() IS DISTINCT FROM _actor THEN RAISE EXCEPTION 'AUTH'; END IF;
  SELECT user_id INTO owner_id FROM public.tarotists
    WHERE id=_counselor AND (user_id=_actor OR private.has_role(_actor,'admin')) FOR UPDATE;
  IF NOT FOUND OR owner_id IS NULL THEN RAISE EXCEPTION 'AUTH'; END IF;
  SELECT revision,CASE WHEN author=owner_id THEN answers END INTO rev,saved
    FROM private.voice_samples WHERE counselor=_counselor;
  rev:=coalesce(rev,0);
  saved:=coalesce(saved,'{}'::jsonb);
  IF _answers IS NOT NULL THEN
    IF _actor<>owner_id AND _answers<>'{}' THEN RAISE EXCEPTION 'AUTH'; END IF;
    IF _revision IS NULL OR _revision<0 OR jsonb_typeof(_answers)<>'object'
      OR pg_column_size(_answers)>4096 THEN RAISE EXCEPTION 'INVALID'; END IF;
    FOR entry IN SELECT * FROM jsonb_each(_answers) LOOP
      IF entry.key NOT IN ('love','career','friend')
        OR jsonb_typeof(entry.value)<>'string'
        OR char_length(btrim(entry.value#>>'{}')) NOT BETWEEN 10 AND 160
        OR (entry.value#>>'{}') !~ '[^[:space:]]'
        OR (entry.value#>>'{}') ~* '([<>@]|[[:cntrl:]]|https?://|www[.]|([0-9][- .]*){8})'
      THEN RAISE EXCEPTION 'INVALID'; END IF;
    END LOOP;
    IF _revision<>rev THEN
      IF _revision<>rev-1 OR _answers<>saved THEN RAISE EXCEPTION 'CHANGED'; END IF;
    ELSIF _answers<>saved THEN
      rev:=rev+1;
      saved:=_answers;
      INSERT INTO private.voice_samples(counselor,author,answers,revision)
        VALUES(_counselor,owner_id,saved,rev)
      ON CONFLICT(counselor) DO UPDATE SET author=EXCLUDED.author,answers=EXCLUDED.answers,
        revision=EXCLUDED.revision,changed_at=clock_timestamp();
    END IF;
  END IF;
  RETURN jsonb_build_object('actorId',_actor,'counselorId',_counselor,
    'canWrite',_actor=owner_id,'revision',rev,'answers',saved);
END $$;

-- The customer alone may optionally answer once after a paid, attended consultation.
-- Only accept a revision that was published before the conversation started.
CREATE FUNCTION public.voice_match(_actor uuid,_booking uuid,
  _revision integer DEFAULT NULL,_matches boolean DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  result jsonb := jsonb_build_object('actorId',_actor,'bookingId',_booking);
  sample private.voice_samples;
BEGIN
  IF _actor IS NULL OR auth.uid() IS DISTINCT FROM _actor THEN RAISE EXCEPTION 'AUTH'; END IF;
  SELECT v.* INTO sample FROM public.bookings b
    JOIN private.consult_sessions s ON s.booking_id=b.id AND s.customer=b.user_id
    JOIN private.voice_samples v ON v.counselor=b.tarotist_id AND v.author=s.teacher
    JOIN public.tarotists t ON t.id=v.counselor AND v.author=t.user_id
    WHERE b.id=_booking AND b.user_id=_actor AND b.status='completed'
      AND b.payment_environment='live' AND b.payment_status='paid' AND b.paid_at IS NOT NULL
      AND b.refunded_at IS NULL AND coalesce(b.refund_amount,0)=0
      AND s.counselor=v.counselor AND s.teacher_joined AND s.guest_joined
      AND s.finished_at IS NOT NULL AND s.started_at>=v.changed_at AND v.answers<>'{}'
    FOR SHARE OF b,v;
  IF NOT FOUND THEN
    IF _matches IS NOT NULL THEN RAISE EXCEPTION 'CHANGED'; END IF;
    RETURN result||jsonb_build_object('state','unavailable');
  END IF;
  IF _matches IS NOT NULL THEN
    IF _revision IS DISTINCT FROM sample.revision THEN RAISE EXCEPTION 'CHANGED'; END IF;
    INSERT INTO private.voice_matches(booking,counselor,customer,revision,matches)
      VALUES(_booking,sample.counselor,_actor,sample.revision,_matches)
      ON CONFLICT(booking) DO NOTHING;
    IF NOT FOUND AND NOT EXISTS(SELECT FROM private.voice_matches
        WHERE booking=_booking AND customer=_actor AND revision=_revision AND matches=_matches)
    THEN RAISE EXCEPTION 'CHANGED'; END IF;
  END IF;
  RETURN result||jsonb_build_object('revision',sample.revision,'state',
    CASE WHEN EXISTS(SELECT FROM private.voice_matches WHERE booking=_booking)
      THEN 'done' ELSE 'ready' END);
END $$;

REVOKE ALL ON FUNCTION public.list_voice_samples(uuid[]),
 public.manage_voice_samples(uuid,uuid,integer,jsonb),
 public.voice_match(uuid,uuid,integer,boolean) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.list_voice_samples(uuid[]) TO anon,authenticated;
GRANT EXECUTE ON FUNCTION public.manage_voice_samples(uuid,uuid,integer,jsonb),
 public.voice_match(uuid,uuid,integer,boolean) TO authenticated;
COMMIT;
