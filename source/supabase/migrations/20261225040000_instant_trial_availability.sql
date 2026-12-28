-- Include active 15-minute trials throughout the payment and consultation window.
-- The common calendar exclusion constraint still protects concurrent inserts.
BEGIN;
CREATE OR REPLACE FUNCTION private.instant_free(_c uuid, _at timestamptz) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH times AS (SELECT _at AT TIME ZONE 'Asia/Seoul' a,
   date_trunc('minute',_at AT TIME ZONE 'Asia/Seoul')+interval '36 minutes' z)
 SELECT
 NOT EXISTS(SELECT 1 FROM public.bookings b WHERE b.tarotist_id=_c AND b.status<>'cancelled'
   AND tsrange(b.booking_date+b.booking_time,b.booking_date+b.booking_time+b.duration_min*interval '1 minute','[)') && tsrange(a,z,'[)'))
 AND NOT EXISTS(SELECT 1 FROM private.chat_trial_calendar c
   WHERE c.counselor_id=_c AND c.is_trial AND c.active
     AND tsrange(c.starts_at,c.starts_at+c.duration*interval '1 minute','[)') && tsrange(a,z,'[)'))
 AND NOT EXISTS(SELECT 1 FROM public.tarotist_schedule_exceptions e WHERE e.tarotist_id=_c AND e.is_active
   AND e.schedule_date BETWEEN a::date AND (z-interval '1 microsecond')::date AND (e.kind='closed' OR (e.kind='blocked' AND
     tsrange(e.schedule_date+e.start_time,e.schedule_date+e.end_time,'[)') && tsrange(a,z,'[)'))))
 AND NOT EXISTS(SELECT 1 FROM public.tarotist_schedule_exceptions e WHERE e.tarotist_id=_c AND e.is_active
    AND e.kind='override' AND e.schedule_date BETWEEN a::date AND (z-interval '1 microsecond')::date
    AND NOT EXISTS(SELECT 1 FROM public.tarotist_schedule_exceptions e2 WHERE e2.tarotist_id=_c AND e2.is_active
     AND e2.kind='override' AND e2.schedule_date=e.schedule_date
     AND e2.schedule_date+e2.start_time<=greatest(a,e.schedule_date::timestamp)
     AND e2.schedule_date+e2.end_time>=least(z,e.schedule_date+interval '1 day')))
 AND NOT EXISTS(SELECT 1 FROM private.counselor_alert_events v WHERE v.counselor_id=_c AND v.kind='return'
   AND v.published AND tstzrange(v.starts_at,v.ends_at,'[)') && tstzrange(_at,z AT TIME ZONE 'Asia/Seoul','[)'))
 AND NOT EXISTS(SELECT 1 FROM private.counselor_booking_options o WHERE o.counselor_id=_c AND (NOT o.published OR NOT (1=ANY(o.party_sizes))))
 FROM times
$$;
REVOKE ALL ON FUNCTION private.instant_free(uuid,timestamptz) FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
