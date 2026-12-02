-- Opt-in, non-billing 15-minute chat appointments share the existing booking calendar.
BEGIN;
CREATE TABLE private.chat_trial_offers (
  counselor_id uuid PRIMARY KEY REFERENCES public.tarotists(id),
  price integer NOT NULL CHECK (price BETWEEN 1 AND 357913941),
  published boolean NOT NULL,
  revision integer NOT NULL CHECK (revision > 0)
);

-- One exclusion constraint arbitrates concurrent writes from both booking systems.
CREATE TABLE private.chat_trial_calendar (
  is_trial boolean NOT NULL,
  id uuid NOT NULL,
  counselor_id uuid NOT NULL REFERENCES public.tarotists(id),
  starts_at timestamp NOT NULL,
  duration integer NOT NULL CHECK (duration > 0),
  active boolean NOT NULL DEFAULT true,
  member_id uuid REFERENCES auth.users(id),
  original_start timestamp,
  party integer,
  total integer,
  revision integer NOT NULL DEFAULT 1,
  PRIMARY KEY (is_trial,id),
  CHECK (NOT is_trial OR (duration=15 AND member_id IS NOT NULL AND original_start IS NOT NULL
    AND party IS NOT NULL AND party BETWEEN 1 AND 6 AND total IS NOT NULL AND total>0)),
  EXCLUDE USING gist (counselor_id WITH =,
    tsrange(starts_at, starts_at+duration*interval '1 minute', '[)') WITH &&) WHERE (active)
);
CREATE INDEX chat_trial_member ON private.chat_trial_calendar(member_id,starts_at) WHERE is_trial;
CREATE INDEX chat_trial_counselor ON private.chat_trial_calendar(counselor_id,starts_at) WHERE is_trial;
ALTER TABLE private.chat_trial_calendar ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.chat_trial_offers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.chat_trial_offers,private.chat_trial_calendar FROM PUBLIC,anon,authenticated,service_role;

LOCK TABLE public.bookings IN SHARE ROW EXCLUSIVE MODE;
INSERT INTO private.chat_trial_calendar(is_trial,id,counselor_id,starts_at,duration)
SELECT false,id,tarotist_id,booking_date+booking_time,duration_min FROM public.bookings WHERE status<>'cancelled';

CREATE FUNCTION private.sync_regular_chat_calendar() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF TG_OP='DELETE' THEN
    DELETE FROM private.chat_trial_calendar WHERE NOT is_trial AND id=OLD.id;
    RETURN OLD;
  END IF;
  IF TG_OP='UPDATE' AND OLD.id IS DISTINCT FROM NEW.id THEN
    DELETE FROM private.chat_trial_calendar WHERE NOT is_trial AND id=OLD.id;
  END IF;
  IF NEW.status='cancelled' THEN
    DELETE FROM private.chat_trial_calendar WHERE NOT is_trial AND id=NEW.id;
  ELSE
    INSERT INTO private.chat_trial_calendar(is_trial,id,counselor_id,starts_at,duration)
    VALUES(false,NEW.id,NEW.tarotist_id,NEW.booking_date+NEW.booking_time,NEW.duration_min)
    ON CONFLICT (is_trial,id) DO UPDATE SET counselor_id=EXCLUDED.counselor_id,
      starts_at=EXCLUDED.starts_at,duration=EXCLUDED.duration;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER sync_regular_chat_calendar AFTER INSERT OR DELETE OR UPDATE OF
  id,tarotist_id,booking_date,booking_time,duration_min,status ON public.bookings
  FOR EACH ROW EXECUTE FUNCTION private.sync_regular_chat_calendar();
REVOKE ALL ON FUNCTION private.sync_regular_chat_calendar() FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.manage_chat_trial_offer(_actor uuid,_counselor_id uuid,_price integer DEFAULT NULL,
  _published boolean DEFAULT NULL,_revision integer DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE offer private.chat_trial_offers; enabled boolean;
BEGIN
  IF _actor IS NULL OR auth.uid() IS DISTINCT FROM _actor THEN RAISE EXCEPTION '로그인을 확인해 주세요.'; END IF;
  PERFORM private.lock_tarotist_booking_policy(_counselor_id);
  SELECT is_active INTO enabled FROM public.tarotists WHERE id=_counselor_id AND user_id=_actor FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION '상담사 설정 권한이 없습니다.'; END IF;
  SELECT * INTO offer FROM private.chat_trial_offers WHERE counselor_id=_counselor_id;
  IF _price IS NOT NULL OR _published IS NOT NULL OR _revision IS NOT NULL THEN
    IF _price IS NULL OR _price NOT BETWEEN 1 AND 357913941 OR _published IS NULL OR
      _revision IS DISTINCT FROM coalesce(offer.revision,0) THEN RAISE EXCEPTION '금액 또는 설정 버전을 다시 확인해 주세요.'; END IF;
    IF _published AND NOT enabled THEN RAISE EXCEPTION '활동 중인 상담사만 접수할 수 있습니다.'; END IF;
    IF NOT _published AND offer.counselor_id IS NULL THEN RAISE EXCEPTION '아직 공개한 체험 예약이 없습니다.'; END IF;
    IF (offer.price,offer.published) IS DISTINCT FROM (_price,_published) THEN
      INSERT INTO private.chat_trial_offers VALUES (_counselor_id,_price,_published,coalesce(offer.revision,0)+1)
      ON CONFLICT(counselor_id) DO UPDATE SET price=EXCLUDED.price,published=EXCLUDED.published,
        revision=EXCLUDED.revision RETURNING * INTO offer;
    END IF;
  END IF;
  RETURN jsonb_build_object('price',offer.price,'published',coalesce(offer.published,false),'revision',coalesce(offer.revision,0));
END $$;

CREATE FUNCTION public.chat_trial_price(public.tarotists) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT o.price FROM private.chat_trial_offers o JOIN public.tarotists t ON t.id=o.counselor_id
  WHERE o.counselor_id=$1.id AND o.published AND t.is_active
$$;


-- Preserve all schedule rules, including holidays, time alignment and vacation windows.
CREATE OR REPLACE FUNCTION private.booking_window_is_open(_tarotist_id uuid,_date date,_time time,_duration integer)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT (_duration=15 OR (_duration BETWEEN 30 AND 240 AND _duration % 30=0))
 AND EXISTS(SELECT 1 FROM public.tarotists t WHERE t.id=_tarotist_id AND t.is_active)
 AND NOT EXISTS(SELECT 1 FROM public.tarotist_schedule_exceptions e WHERE e.tarotist_id=_tarotist_id
   AND e.schedule_date=_date AND e.is_active AND e.kind='closed')
 AND CASE WHEN EXISTS(SELECT 1 FROM public.tarotist_schedule_exceptions e WHERE e.tarotist_id=_tarotist_id
   AND e.schedule_date=_date AND e.is_active AND e.kind='override') THEN
   EXISTS(SELECT 1 FROM public.tarotist_schedule_exceptions e WHERE e.tarotist_id=_tarotist_id
     AND e.schedule_date=_date AND e.is_active AND e.kind='override' AND _time>=e.start_time
     AND _date+_time+_duration*interval '1 minute'<=_date+e.end_time
     AND mod(extract(epoch FROM (_time-e.start_time))::integer,e.slot_duration_min*60)=0)
 ELSE EXISTS(SELECT 1 FROM public.tarotist_availability a WHERE a.tarotist_id=_tarotist_id
   AND a.is_active AND a.day_of_week=extract(dow FROM _date) AND _time>=a.start_time
   AND _date+_time+_duration*interval '1 minute'<=_date+a.end_time
   AND mod(extract(epoch FROM (_time-a.start_time))::integer,a.slot_duration_min*60)=0) END
 AND NOT EXISTS(SELECT 1 FROM public.tarotist_schedule_exceptions e WHERE e.tarotist_id=_tarotist_id
   AND e.schedule_date=_date AND e.is_active AND e.kind='blocked'
   AND tsrange(_date+e.start_time,_date+e.end_time,'[)') &&
       tsrange(_date+_time,_date+_time+_duration*interval '1 minute','[)'))
 AND NOT EXISTS(SELECT 1 FROM private.counselor_alert_events v WHERE v.counselor_id=_tarotist_id
   AND v.kind='return' AND v.published AND tstzrange(v.starts_at,v.ends_at,'[)') &&
       tstzrange((_date+_time) AT TIME ZONE 'Asia/Seoul',(_date+_time+_duration*interval '1 minute') AT TIME ZONE 'Asia/Seoul','[)'))
$$;

CREATE OR REPLACE FUNCTION public.get_available_booking_slots(_tarotist_id uuid,_booking_date date,_duration_min integer DEFAULT 30)
RETURNS TABLE("time" time,available boolean,past boolean,booked boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF _booking_date IS NULL OR _duration_min IS NULL OR (_duration_min<>15 AND (_duration_min NOT BETWEEN 30 AND 240 OR _duration_min%30<>0)) THEN
   RAISE EXCEPTION 'Invalid booking date or duration'; END IF;
 IF _duration_min=15 AND NOT EXISTS(SELECT 1 FROM private.chat_trial_offers o WHERE o.counselor_id=_tarotist_id AND o.published) THEN RETURN; END IF;
 RETURN QUERY SELECT c.t,NOT c.is_past AND NOT c.is_booked,c.is_past,c.is_booked FROM (
   SELECT s::time t, s <= now() AT TIME ZONE 'Asia/Seoul' is_past,
   EXISTS(SELECT 1 FROM private.chat_trial_calendar b WHERE b.counselor_id=_tarotist_id AND b.active
     AND tsrange(b.starts_at,b.starts_at+b.duration*interval '1 minute','[)') && tsrange(s,s+_duration_min*interval '1 minute','[)')) is_booked
   FROM generate_series(_booking_date::timestamp,_booking_date::timestamp+interval '23 hours 59 minutes',interval '1 minute') s
   WHERE private.booking_window_is_open(_tarotist_id,_booking_date,s::time,_duration_min)
 ) c ORDER BY c.t;
END $$;

CREATE OR REPLACE FUNCTION private.get_booked_slots(_tarotist_id uuid,_booking_date date,
  _time_from time DEFAULT NULL,_time_to time DEFAULT NULL)
RETURNS TABLE(booking_time time) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public,pg_temp AS $$
  SELECT s::time FROM generate_series(_booking_date::timestamp,
    _booking_date::timestamp + interval '23 hours 59 minutes',interval '1 minute') s
  WHERE (_time_from IS NULL OR s::time >= _time_from) AND (_time_to IS NULL OR s::time <= _time_to)
  AND EXISTS (SELECT 1 FROM private.chat_trial_calendar b WHERE b.counselor_id=_tarotist_id AND b.active
    AND tsrange(b.starts_at,b.starts_at+b.duration*interval '1 minute','[)') && tsrange(s,s+interval '30 minutes','[)'));
$$;

CREATE FUNCTION private.validate_chat_trial_slot(_member uuid,_counselor_id uuid,_date date,_time time)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE unit_price integer;
BEGIN
  SELECT o.price INTO unit_price FROM private.chat_trial_offers o
    JOIN public.tarotists t ON t.id=o.counselor_id
    WHERE t.id=_counselor_id AND t.is_active AND o.published FOR SHARE OF t,o;
  IF NOT FOUND THEN RAISE EXCEPTION '이 상담사는 체험 예약을 접수하지 않습니다.'; END IF;
  IF _date IS NULL OR _time IS NULL OR extract(second FROM _time)<>0
     OR _date+_time <= now() AT TIME ZONE 'Asia/Seoul'
     OR NOT private.booking_window_is_open(_counselor_id,_date,_time,15) THEN
    RAISE EXCEPTION '선택한 시간에는 예약할 수 없습니다.';
  END IF;
  IF EXISTS(SELECT 1 FROM public.tarotist_customer_blocks WHERE tarotist_id=_counselor_id
     AND customer_id=_member AND is_active) THEN RAISE EXCEPTION '이 상담사에게 예약할 수 없습니다.'; END IF;
  RETURN unit_price;
END $$;

CREATE FUNCTION public.book_chat_trial(_actor uuid,_counselor_id uuid,_id uuid,
  _date date,_time time,_party integer,_quote integer) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE saved private.chat_trial_calendar; unit_price integer;
BEGIN
  IF _actor IS NULL OR _actor IS DISTINCT FROM auth.uid() OR _id IS NULL THEN
    RAISE EXCEPTION '로그인을 확인해 주세요.';
  END IF;
  PERFORM private.lock_tarotist_booking_policy(_counselor_id);
  SELECT * INTO saved FROM private.chat_trial_calendar WHERE is_trial AND id=_id;
  IF FOUND THEN
    IF (saved.member_id,saved.counselor_id,saved.original_start,saved.party,saved.total)
       IS DISTINCT FROM (_actor,_counselor_id,_date+_time,_party,_quote) THEN
      RAISE EXCEPTION '이미 사용한 접수 번호입니다.';
    END IF;
    RETURN saved.id;
  END IF;
  unit_price:=private.validate_chat_trial_slot(_actor,_counselor_id,_date,_time);
  IF _party IS NULL OR _party NOT BETWEEN 1 AND 6 OR _quote IS DISTINCT FROM unit_price::bigint*_party THEN
    RAISE EXCEPTION '체험 예약 인원과 금액을 다시 확인해 주세요.';
  END IF;
  INSERT INTO private.chat_trial_calendar(is_trial,id,counselor_id,starts_at,duration,member_id,original_start,party,total)
  VALUES(true,_id,_counselor_id,_date+_time,15,_actor,_date+_time,_party,_quote);
  RETURN _id;
EXCEPTION WHEN exclusion_violation THEN RAISE EXCEPTION '선택한 시간이 이미 예약되었습니다.';
END $$;

CREATE FUNCTION public.change_chat_trial(_actor uuid,_id uuid,_revision integer,_date date,_time time,_cancel boolean)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE trial private.chat_trial_calendar; counselor uuid;
BEGIN
  IF _actor IS NULL OR _actor IS DISTINCT FROM auth.uid() OR _cancel IS NULL THEN RAISE EXCEPTION '로그인을 확인해 주세요.'; END IF;
  SELECT counselor_id INTO counselor FROM private.chat_trial_calendar WHERE is_trial AND id=_id;
  PERFORM private.lock_tarotist_booking_policy(counselor);
  SELECT * INTO trial FROM private.chat_trial_calendar WHERE is_trial AND id=_id FOR UPDATE;
  IF NOT FOUND OR (trial.member_id<>_actor AND (NOT _cancel OR NOT EXISTS
    (SELECT 1 FROM public.tarotists t WHERE t.id=trial.counselor_id AND t.user_id=_actor))) THEN
    RAISE EXCEPTION '예약 변경 권한이 없습니다.';
  END IF;
  IF _cancel AND NOT trial.active THEN RETURN trial.id; END IF;
  IF NOT trial.active OR trial.revision IS DISTINCT FROM _revision THEN RAISE EXCEPTION '예약 상태를 다시 확인해 주세요.'; END IF;
  IF _cancel THEN
    UPDATE private.chat_trial_calendar SET active=false,revision=revision+1 WHERE is_trial AND id=_id;
  ELSE
    IF trial.starts_at<=now() AT TIME ZONE 'Asia/Seoul' THEN RAISE EXCEPTION '이미 시작한 예약입니다.'; END IF;
    PERFORM private.validate_chat_trial_slot(trial.member_id,trial.counselor_id,_date,_time);
    IF _date+_time<>trial.starts_at THEN
      UPDATE private.chat_trial_calendar SET starts_at=_date+_time,revision=revision+1 WHERE is_trial AND id=_id;
    END IF;
  END IF;
  RETURN trial.id;
EXCEPTION WHEN exclusion_violation THEN RAISE EXCEPTION '선택한 시간이 이미 예약되었습니다.';
END $$;

CREATE FUNCTION public.list_chat_trials(_actor uuid,_counselor_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF _actor IS NULL OR _actor IS DISTINCT FROM auth.uid() OR (_counselor_id IS NOT NULL AND NOT EXISTS(
    SELECT 1 FROM public.tarotists t WHERE t.id=_counselor_id AND t.user_id=_actor)) THEN
    RAISE EXCEPTION '예약을 조회할 권한이 없습니다.';
  END IF;
  RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('id',b.id,'counselorId',b.counselor_id,'counselorName',t.name,
    'date',to_char(b.starts_at,'YYYY-MM-DD'),'time',to_char(b.starts_at,'HH24:MI'),'party',b.party,'total',b.total,
    'revision',b.revision,'active',b.active,'canReschedule',
    _counselor_id IS NULL AND b.active AND b.starts_at>now() AT TIME ZONE 'Asia/Seoul' AND t.is_active
      AND EXISTS(SELECT 1 FROM private.chat_trial_offers o WHERE o.counselor_id=b.counselor_id AND o.published)
      AND NOT EXISTS(SELECT 1 FROM public.tarotist_customer_blocks block WHERE block.tarotist_id=b.counselor_id
        AND block.customer_id=b.member_id AND block.is_active)) ORDER BY b.starts_at DESC,b.id)
    FROM private.chat_trial_calendar b JOIN public.tarotists t ON t.id=b.counselor_id
    WHERE b.is_trial AND CASE WHEN _counselor_id IS NULL THEN b.member_id=_actor ELSE b.counselor_id=_counselor_id END),'[]'::jsonb);
END $$;

-- A proposed regular reschedule does not occupy its target until accepted, but
-- reject a proposal when a trial already occupies the requested interval.
CREATE FUNCTION private.check_chat_trial_reschedule_proposal() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE proposed timestamp := NEW.pending_reschedule_date+NEW.pending_reschedule_time;
BEGIN
  IF NEW.status<>'cancelled' AND NEW.reschedule_status='pending' AND proposed IS NOT NULL
     AND ROW(NEW.pending_reschedule_date,NEW.pending_reschedule_time,NEW.reschedule_status)
         IS DISTINCT FROM ROW(OLD.pending_reschedule_date,OLD.pending_reschedule_time,OLD.reschedule_status)
     AND EXISTS (SELECT 1 FROM private.chat_trial_calendar b WHERE b.is_trial AND b.active AND b.counselor_id=NEW.tarotist_id
       AND tsrange(b.starts_at,b.starts_at+interval '15 minutes','[)') &&
           tsrange(proposed,proposed+NEW.duration_min*interval '1 minute','[)')) THEN
    RAISE EXCEPTION '선택한 시간이 이미 예약되었습니다.';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER check_chat_trial_reschedule_proposal AFTER UPDATE OF pending_reschedule_date,pending_reschedule_time,reschedule_status
  ON public.bookings FOR EACH ROW EXECUTE FUNCTION private.check_chat_trial_reschedule_proposal();

REVOKE ALL ON FUNCTION private.check_chat_trial_reschedule_proposal(),private.validate_chat_trial_slot(uuid,uuid,date,time),
  public.manage_chat_trial_offer(uuid,uuid,integer,boolean,integer),public.chat_trial_price(public.tarotists),
  public.book_chat_trial(uuid,uuid,uuid,date,time,integer,integer),public.change_chat_trial(uuid,uuid,integer,date,time,boolean),
  public.list_chat_trials(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.manage_chat_trial_offer(uuid,uuid,integer,boolean,integer),
  public.book_chat_trial(uuid,uuid,uuid,date,time,integer,integer),public.change_chat_trial(uuid,uuid,integer,date,time,boolean),
  public.list_chat_trials(uuid,uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.chat_trial_price(public.tarotists) TO anon,authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
