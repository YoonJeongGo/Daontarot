-- REVIEW REQUIRED. Apply to an isolated database after 20261026010000 first.
-- No holiday seed, existing booking cancellation, or historical-row deletion.
BEGIN;
CREATE TABLE public.tarotist_schedule_exceptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tarotist_id uuid NOT NULL REFERENCES public.tarotists(id),
  schedule_date date NOT NULL,
  kind text NOT NULL CHECK(kind IN ('closed','override','blocked')),
  start_time time, end_time time,
  slot_duration_min integer NOT NULL DEFAULT 30 CHECK(slot_duration_min BETWEEN 5 AND 240),
  reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 1 AND 500),
  is_active boolean NOT NULL DEFAULT true,
  revision integer NOT NULL DEFAULT 1,
  updated_by uuid NOT NULL REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK((kind='closed' AND start_time IS NULL AND end_time IS NULL)
    OR (kind<>'closed' AND start_time IS NOT NULL AND end_time IS NOT NULL AND start_time<end_time))
);
CREATE INDEX ON public.tarotist_schedule_exceptions(tarotist_id,schedule_date) WHERE is_active;
CREATE TABLE public.tarotist_schedule_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, exception_id uuid NOT NULL,
  tarotist_id uuid NOT NULL REFERENCES public.tarotists(id), actor_id uuid NOT NULL REFERENCES auth.users(id),
  action text NOT NULL CHECK(action IN ('created','updated','removed')),
  before_value jsonb, after_value jsonb NOT NULL, occurred_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.tarotist_customer_blocks (
  tarotist_id uuid NOT NULL REFERENCES public.tarotists(id), customer_id uuid NOT NULL REFERENCES auth.users(id),
  is_active boolean NOT NULL DEFAULT true,
  reason_code text NOT NULL CHECK(reason_code IN ('abuse','harassment','safety','repeated_no_show','other')),
  internal_note text NOT NULL CHECK(length(btrim(internal_note)) BETWEEN 1 AND 500),
  revision integer NOT NULL DEFAULT 1,
  updated_by uuid NOT NULL REFERENCES auth.users(id), created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(tarotist_id,customer_id)
);
CREATE TABLE public.tarotist_customer_block_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, tarotist_id uuid NOT NULL REFERENCES public.tarotists(id),
  customer_id uuid NOT NULL REFERENCES auth.users(id), actor_id uuid NOT NULL REFERENCES auth.users(id),
  action text NOT NULL CHECK(action IN ('blocked','updated','unblocked')),
  reason_code text NOT NULL, internal_note text NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now()
);

CREATE FUNCTION private.can_manage_tarotist(_tarotist_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT auth.uid() IS NOT NULL AND (private.has_role(auth.uid(),'admin') OR EXISTS
   (SELECT 1 FROM public.tarotists t WHERE t.id=_tarotist_id AND t.user_id=auth.uid()))
$$;
REVOKE ALL ON FUNCTION private.can_manage_tarotist(uuid) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION private.can_manage_tarotist(uuid) TO authenticated;

ALTER TABLE public.tarotist_schedule_exceptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tarotist_schedule_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tarotist_customer_blocks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tarotist_customer_block_audit ENABLE ROW LEVEL SECURITY;
CREATE POLICY manager_read ON public.tarotist_schedule_exceptions FOR SELECT TO authenticated USING(private.can_manage_tarotist(tarotist_id));
CREATE POLICY manager_read ON public.tarotist_schedule_audit FOR SELECT TO authenticated USING(private.can_manage_tarotist(tarotist_id));
CREATE POLICY manager_read ON public.tarotist_customer_blocks FOR SELECT TO authenticated USING(private.can_manage_tarotist(tarotist_id));
CREATE POLICY manager_read ON public.tarotist_customer_block_audit FOR SELECT TO authenticated USING(private.can_manage_tarotist(tarotist_id));
REVOKE ALL ON public.tarotist_schedule_exceptions,public.tarotist_schedule_audit,
 public.tarotist_customer_blocks,public.tarotist_customer_block_audit FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.tarotist_schedule_exceptions,public.tarotist_schedule_audit,
 public.tarotist_customer_blocks,public.tarotist_customer_block_audit TO authenticated;

-- A lock on the counselor identity exists even when there is no block/exception
-- row yet. All booking insertion and schedule/block mutations use this key.
CREATE FUNCTION private.lock_tarotist_booking_policy(_tarotist_id uuid) RETURNS void
LANGUAGE sql VOLATILE SET search_path=public,pg_temp AS $$
 SELECT pg_advisory_xact_lock(hashtextextended('daon:booking-policy:' || _tarotist_id::text,0))
$$;
REVOKE ALL ON FUNCTION private.lock_tarotist_booking_policy(uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.get_tarotist_date_availability(_tarotist_id uuid,_booking_date date)
RETURNS TABLE(kind text,start_time time,end_time time,slot_duration_min integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT e.kind,e.start_time,e.end_time,e.slot_duration_min FROM public.tarotist_schedule_exceptions e
 JOIN public.tarotists t ON t.id=e.tarotist_id AND t.is_active
 WHERE e.tarotist_id=_tarotist_id AND e.schedule_date=_booking_date AND e.is_active
 ORDER BY e.kind,e.start_time,e.id
$$;
REVOKE ALL ON FUNCTION public.get_tarotist_date_availability(uuid,date) FROM PUBLIC,service_role;
GRANT EXECUTE ON FUNCTION public.get_tarotist_date_availability(uuid,date) TO anon,authenticated;

CREATE FUNCTION public.get_tarotist_date_availability_range(_tarotist_id uuid,_from date,_to date)
RETURNS TABLE(schedule_date date,kind text,start_time time,end_time time,slot_duration_min integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF _from IS NULL OR _to IS NULL OR _to<_from OR _to-_from>31 THEN RAISE EXCEPTION 'Invalid date range'; END IF;
 RETURN QUERY SELECT e.schedule_date,e.kind,e.start_time,e.end_time,e.slot_duration_min
 FROM public.tarotist_schedule_exceptions e JOIN public.tarotists t ON t.id=e.tarotist_id AND t.is_active
 WHERE e.tarotist_id=_tarotist_id AND e.schedule_date BETWEEN _from AND _to AND e.is_active
 ORDER BY e.schedule_date,e.kind,e.start_time,e.id;
END $$;
REVOKE ALL ON FUNCTION public.get_tarotist_date_availability_range(uuid,date,date) FROM PUBLIC,service_role;
GRANT EXECUTE ON FUNCTION public.get_tarotist_date_availability_range(uuid,date,date) TO anon,authenticated;

-- Canonical open-window rule. Existing reservation overlap is checked separately.
CREATE FUNCTION private.booking_window_is_open(_tarotist_id uuid,_date date,_time time,_duration integer)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT _duration BETWEEN 30 AND 240 AND _duration % 30=0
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
$$;
REVOKE ALL ON FUNCTION private.booking_window_is_open(uuid,date,time,integer) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.get_available_booking_slots(_tarotist_id uuid,_booking_date date,_duration_min integer DEFAULT 30)
RETURNS TABLE("time" time,available boolean,past boolean,booked boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF _booking_date IS NULL OR _duration_min IS NULL OR _duration_min NOT BETWEEN 30 AND 240 OR _duration_min%30<>0 THEN
   RAISE EXCEPTION 'Invalid booking date or duration'; END IF;
 RETURN QUERY SELECT c.t,NOT c.is_past AND NOT c.is_booked,c.is_past,c.is_booked FROM (
   SELECT s::time t, s <= now() AT TIME ZONE 'Asia/Seoul' is_past,
   EXISTS(SELECT 1 FROM public.bookings b WHERE b.tarotist_id=_tarotist_id AND b.status<>'cancelled'
     AND tsrange(b.booking_date+b.booking_time,b.booking_date+b.booking_time+b.duration_min*interval '1 minute','[)')
      && tsrange(s,s+_duration_min*interval '1 minute','[)')) is_booked
   FROM generate_series(_booking_date::timestamp,_booking_date::timestamp+interval '23 hours 59 minutes',interval '1 minute') s
   WHERE private.booking_window_is_open(_tarotist_id,_booking_date,s::time,_duration_min)
 ) c ORDER BY c.t;
END $$;
REVOKE ALL ON FUNCTION public.get_available_booking_slots(uuid,date,integer) FROM PUBLIC,service_role;
GRANT EXECUTE ON FUNCTION public.get_available_booking_slots(uuid,date,integer) TO anon,authenticated;

CREATE OR REPLACE FUNCTION public.enforce_booking_slot()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE d date:=NEW.booking_date; t time:=NEW.booking_time; pending_changed boolean:=false;
BEGIN
 IF NEW.status='cancelled' THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' THEN
   pending_changed:=NEW.reschedule_status='pending' AND
     ROW(NEW.pending_reschedule_date,NEW.pending_reschedule_time,NEW.reschedule_status)
     IS DISTINCT FROM ROW(OLD.pending_reschedule_date,OLD.pending_reschedule_time,OLD.reschedule_status);
   IF NOT pending_changed AND ROW(NEW.tarotist_id,NEW.booking_date,NEW.booking_time,NEW.duration_min)
     IS NOT DISTINCT FROM ROW(OLD.tarotist_id,OLD.booking_date,OLD.booking_time,OLD.duration_min)
     AND OLD.status<>'cancelled' THEN RETURN NEW; END IF;
 END IF;
 PERFORM private.lock_tarotist_booking_policy(NEW.tarotist_id);
 IF TG_OP='INSERT' AND EXISTS(SELECT 1 FROM public.tarotist_customer_blocks b
   WHERE b.tarotist_id=NEW.tarotist_id AND b.customer_id=NEW.user_id AND b.is_active) THEN
   RAISE EXCEPTION '이 상담사에게 신규 예약을 할 수 없습니다. 문의 경로를 확인해주세요.' USING ERRCODE='42501';
 END IF;
 IF pending_changed THEN d:=NEW.pending_reschedule_date; t:=NEW.pending_reschedule_time; END IF;
 IF d IS NULL OR t IS NULL OR NEW.duration_min NOT BETWEEN 30 AND 240 OR NEW.duration_min%30<>0 THEN
   RAISE EXCEPTION 'Invalid booking date, time or duration'; END IF;
 IF d+t<=now() AT TIME ZONE 'Asia/Seoul' THEN RAISE EXCEPTION 'Cannot book a slot in the past'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.tarotists x WHERE x.id=NEW.tarotist_id AND x.is_active) THEN
   RAISE EXCEPTION 'This tarotist is not available'; END IF;
 IF NOT private.booking_window_is_open(NEW.tarotist_id,d,t,NEW.duration_min) THEN
   RAISE EXCEPTION 'Selected time is outside active availability'; END IF;
 IF EXISTS(SELECT 1 FROM public.bookings b WHERE b.tarotist_id=NEW.tarotist_id AND b.id<>NEW.id AND b.status<>'cancelled'
   AND tsrange(b.booking_date+b.booking_time,b.booking_date+b.booking_time+b.duration_min*interval '1 minute','[)')
    &&tsrange(d+t,d+t+NEW.duration_min*interval '1 minute','[)')) THEN
   RAISE EXCEPTION 'Selected time slot is no longer available'; END IF;
 RETURN NEW;
END $$;

-- Existing weekly editor remains usable, but participates in the same locks.
CREATE FUNCTION private.lock_weekly_availability_write() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF TG_OP='UPDATE' AND NEW.tarotist_id IS DISTINCT FROM OLD.tarotist_id THEN
   RAISE EXCEPTION 'Cannot transfer an availability row'; END IF;
 PERFORM private.lock_tarotist_booking_policy(CASE WHEN TG_OP='DELETE' THEN OLD.tarotist_id ELSE NEW.tarotist_id END);
 RETURN CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER lock_weekly_availability_write BEFORE INSERT OR UPDATE OR DELETE ON public.tarotist_availability
 FOR EACH ROW EXECUTE FUNCTION private.lock_weekly_availability_write();
REVOKE ALL ON FUNCTION private.lock_weekly_availability_write() FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.list_tarotist_schedule_exceptions(_tarotist_id uuid,_from date,_to date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF NOT private.can_manage_tarotist(_tarotist_id) THEN RAISE EXCEPTION '일정 관리 권한이 없습니다'; END IF;
 IF _from IS NULL OR _to IS NULL OR _to<_from OR _to-_from>366 THEN RAISE EXCEPTION '조회 기간은 366일 이내여야 합니다'; END IF;
 RETURN jsonb_build_object('exceptions',COALESCE((SELECT jsonb_agg(to_jsonb(e) ORDER BY e.schedule_date,e.start_time,e.id)
   FROM public.tarotist_schedule_exceptions e WHERE e.tarotist_id=_tarotist_id AND e.schedule_date BETWEEN _from AND _to),'[]'),
   'history',COALESCE((SELECT jsonb_agg(to_jsonb(a) ORDER BY a.occurred_at DESC,a.id DESC) FROM
     (SELECT a.* FROM public.tarotist_schedule_audit a JOIN public.tarotist_schedule_exceptions e ON e.id=a.exception_id
       WHERE a.tarotist_id=_tarotist_id AND e.schedule_date BETWEEN _from AND _to ORDER BY a.id DESC LIMIT 100) a),'[]'));
END $$;

CREATE FUNCTION public.save_tarotist_schedule_exception(_id uuid,_tarotist_id uuid,_date date,_kind text,
 _start time,_end time,_step integer,_reason text,_expected_revision integer DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE oldrow public.tarotist_schedule_exceptions; saved public.tarotist_schedule_exceptions; changed boolean:=true;
BEGIN
 IF NOT private.can_manage_tarotist(_tarotist_id) THEN RAISE EXCEPTION '일정 관리 권한이 없습니다'; END IF;
 IF _id IS NULL OR _date IS NULL OR _kind IS NULL OR _kind NOT IN ('closed','override','blocked')
   OR _reason IS NULL OR length(btrim(_reason)) NOT BETWEEN 1 AND 500 OR _step IS NULL OR _step NOT BETWEEN 5 AND 240
   OR (_kind='closed' AND (_start IS NOT NULL OR _end IS NOT NULL))
   OR (_kind<>'closed' AND (_start IS NULL OR _end IS NULL OR _start>=_end)) THEN RAISE EXCEPTION '유효하지 않은 날짜별 일정입니다'; END IF;
 PERFORM private.lock_tarotist_booking_policy(_tarotist_id);
 SELECT * INTO oldrow FROM public.tarotist_schedule_exceptions e WHERE e.id=_id FOR UPDATE;
 IF oldrow.id IS NOT NULL THEN
   IF oldrow.tarotist_id<>_tarotist_id THEN RAISE EXCEPTION '다른 상담사의 일정입니다'; END IF;
   IF ROW(oldrow.schedule_date,oldrow.kind,oldrow.start_time,oldrow.end_time,oldrow.slot_duration_min,oldrow.reason,oldrow.is_active)
      IS NOT DISTINCT FROM ROW(_date,_kind,_start,_end,_step,btrim(_reason),true) THEN saved:=oldrow; changed:=false;
   ELSE
     IF _expected_revision IS DISTINCT FROM oldrow.revision THEN RAISE EXCEPTION '일정이 변경됐습니다. 새로고침 후 다시 시도해주세요'; END IF;
     UPDATE public.tarotist_schedule_exceptions SET schedule_date=_date,kind=_kind,start_time=_start,end_time=_end,
       slot_duration_min=_step,reason=btrim(_reason),is_active=true,revision=revision+1,updated_by=auth.uid(),updated_at=now()
       WHERE id=_id RETURNING * INTO saved;
   END IF;
 ELSE
   IF _expected_revision IS NOT NULL THEN RAISE EXCEPTION '수정할 일정을 찾을 수 없습니다'; END IF;
   INSERT INTO public.tarotist_schedule_exceptions(id,tarotist_id,schedule_date,kind,start_time,end_time,slot_duration_min,reason,updated_by)
     VALUES(_id,_tarotist_id,_date,_kind,_start,_end,_step,btrim(_reason),auth.uid()) RETURNING * INTO saved;
 END IF;
 IF changed THEN INSERT INTO public.tarotist_schedule_audit(exception_id,tarotist_id,actor_id,action,before_value,after_value)
   VALUES(_id,_tarotist_id,auth.uid(),CASE WHEN oldrow.id IS NULL THEN 'created' ELSE 'updated' END,to_jsonb(oldrow),to_jsonb(saved)); END IF;
 RETURN jsonb_build_object('exception',to_jsonb(saved),'conflicts',COALESCE((SELECT jsonb_agg(jsonb_build_object(
   'booking_id',b.id,'date',b.booking_date,'time',b.booking_time,'duration_min',b.duration_min,'status',b.status) ORDER BY b.booking_time)
   FROM public.bookings b WHERE b.tarotist_id=_tarotist_id AND b.booking_date=_date AND b.status<>'cancelled'
     AND NOT private.booking_window_is_open(b.tarotist_id,b.booking_date,b.booking_time,b.duration_min)),'[]'));
END $$;

CREATE FUNCTION public.remove_tarotist_schedule_exception(_id uuid,_reason text,_expected_revision integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE oldrow public.tarotist_schedule_exceptions; saved public.tarotist_schedule_exceptions;
BEGIN
 SELECT * INTO oldrow FROM public.tarotist_schedule_exceptions e WHERE e.id=_id;
 IF oldrow.id IS NULL OR NOT private.can_manage_tarotist(oldrow.tarotist_id) THEN RAISE EXCEPTION '일정 관리 권한이 없습니다'; END IF;
 IF _reason IS NULL OR length(btrim(_reason)) NOT BETWEEN 1 AND 500 THEN RAISE EXCEPTION '해제 사유를 입력해주세요'; END IF;
 PERFORM private.lock_tarotist_booking_policy(oldrow.tarotist_id);
 SELECT * INTO oldrow FROM public.tarotist_schedule_exceptions e WHERE e.id=_id FOR UPDATE;
 IF NOT oldrow.is_active THEN RETURN to_jsonb(oldrow); END IF;
 IF _expected_revision IS DISTINCT FROM oldrow.revision THEN RAISE EXCEPTION '일정이 변경됐습니다. 새로고침 후 다시 시도해주세요'; END IF;
 UPDATE public.tarotist_schedule_exceptions SET is_active=false,reason=btrim(_reason),revision=revision+1,updated_by=auth.uid(),updated_at=now()
   WHERE id=_id RETURNING * INTO saved;
 INSERT INTO public.tarotist_schedule_audit(exception_id,tarotist_id,actor_id,action,before_value,after_value)
   VALUES(_id,saved.tarotist_id,auth.uid(),'removed',to_jsonb(oldrow),to_jsonb(saved));
 RETURN to_jsonb(saved);
END $$;

CREATE FUNCTION public.list_tarotist_customer_relationships(_tarotist_id uuid)
RETURNS TABLE(customer_id uuid,display_label text,booking_count bigint,last_booking_date date)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF NOT private.can_manage_tarotist(_tarotist_id) THEN RAISE EXCEPTION '고객 관리 권한이 없습니다'; END IF;
 RETURN QUERY SELECT b.user_id,'고객 · '||right(b.user_id::text,6),count(*),max(b.booking_date)
 FROM public.bookings b WHERE b.tarotist_id=_tarotist_id GROUP BY b.user_id ORDER BY max(b.booking_date) DESC,b.user_id;
END $$;

CREATE FUNCTION public.list_tarotist_customer_blocks(_tarotist_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF NOT private.can_manage_tarotist(_tarotist_id) THEN RAISE EXCEPTION '고객 관리 권한이 없습니다'; END IF;
 RETURN jsonb_build_object('blocks',COALESCE((SELECT jsonb_agg(to_jsonb(b) ORDER BY b.updated_at DESC,b.customer_id)
   FROM public.tarotist_customer_blocks b WHERE b.tarotist_id=_tarotist_id),'[]'),
 'history',COALESCE((SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id DESC) FROM (SELECT a.*
   FROM public.tarotist_customer_block_audit a WHERE a.tarotist_id=_tarotist_id ORDER BY a.id DESC LIMIT 100) a),'[]'));
END $$;

CREATE FUNCTION public.set_tarotist_customer_block(_tarotist_id uuid,_customer_id uuid,_blocked boolean,
 _reason_code text,_internal_note text,_expected_revision integer DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE oldrow public.tarotist_customer_blocks; saved public.tarotist_customer_blocks; own boolean;
BEGIN
 SELECT EXISTS(SELECT 1 FROM public.tarotists t WHERE t.id=_tarotist_id AND t.user_id=auth.uid()) INTO own;
 IF NOT private.can_manage_tarotist(_tarotist_id) OR (_blocked AND NOT own) THEN RAISE EXCEPTION '본인 상담 고객만 차단할 수 있습니다'; END IF;
 IF _blocked IS NULL OR _customer_id IS NULL OR _reason_code IS NULL OR _reason_code NOT IN ('abuse','harassment','safety','repeated_no_show','other')
   OR _internal_note IS NULL OR length(btrim(_internal_note)) NOT BETWEEN 1 AND 500 THEN RAISE EXCEPTION '유효한 사유와 내부 메모를 입력해주세요'; END IF;
 PERFORM private.lock_tarotist_booking_policy(_tarotist_id);
 IF NOT EXISTS(SELECT 1 FROM public.bookings b WHERE b.tarotist_id=_tarotist_id AND b.user_id=_customer_id) THEN
   RAISE EXCEPTION '실제 예약 관계가 있는 고객만 관리할 수 있습니다'; END IF;
 SELECT * INTO oldrow FROM public.tarotist_customer_blocks b WHERE b.tarotist_id=_tarotist_id AND b.customer_id=_customer_id FOR UPDATE;
 IF oldrow.tarotist_id IS NOT NULL THEN
   IF oldrow.is_active=_blocked AND (NOT _blocked OR (oldrow.reason_code=_reason_code AND oldrow.internal_note=btrim(_internal_note))) THEN RETURN to_jsonb(oldrow); END IF;
   IF _expected_revision IS DISTINCT FROM oldrow.revision THEN RAISE EXCEPTION '차단 상태가 변경됐습니다. 새로고침 후 다시 시도해주세요'; END IF;
   UPDATE public.tarotist_customer_blocks SET is_active=_blocked,reason_code=_reason_code,internal_note=btrim(_internal_note),
     revision=revision+1,updated_by=auth.uid(),updated_at=now() WHERE tarotist_id=_tarotist_id AND customer_id=_customer_id RETURNING * INTO saved;
 ELSE
   IF NOT _blocked THEN RETURN jsonb_build_object('tarotist_id',_tarotist_id,'customer_id',_customer_id,'is_active',false,'revision',0); END IF;
   IF _expected_revision IS NOT NULL THEN RAISE EXCEPTION '차단 상태를 찾을 수 없습니다'; END IF;
   INSERT INTO public.tarotist_customer_blocks(tarotist_id,customer_id,is_active,reason_code,internal_note,updated_by)
     VALUES(_tarotist_id,_customer_id,true,_reason_code,btrim(_internal_note),auth.uid()) RETURNING * INTO saved;
 END IF;
 INSERT INTO public.tarotist_customer_block_audit(tarotist_id,customer_id,actor_id,action,reason_code,internal_note)
   VALUES(_tarotist_id,_customer_id,auth.uid(),CASE WHEN NOT _blocked THEN 'unblocked' WHEN oldrow.is_active THEN 'updated' ELSE 'blocked' END,
     _reason_code,btrim(_internal_note));
 RETURN to_jsonb(saved);
END $$;

REVOKE ALL ON FUNCTION public.list_tarotist_schedule_exceptions(uuid,date,date),
 public.save_tarotist_schedule_exception(uuid,uuid,date,text,time,time,integer,text,integer),
 public.remove_tarotist_schedule_exception(uuid,text,integer),
 public.list_tarotist_customer_relationships(uuid),public.list_tarotist_customer_blocks(uuid),
 public.set_tarotist_customer_block(uuid,uuid,boolean,text,text,integer) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.list_tarotist_schedule_exceptions(uuid,date,date),
 public.save_tarotist_schedule_exception(uuid,uuid,date,text,time,time,integer,text,integer),
 public.remove_tarotist_schedule_exception(uuid,text,integer),
 public.list_tarotist_customer_relationships(uuid),public.list_tarotist_customer_blocks(uuid),
 public.set_tarotist_customer_block(uuid,uuid,boolean,text,text,integer) TO authenticated;
COMMIT;
