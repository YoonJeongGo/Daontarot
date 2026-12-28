-- Session signaling only. No media recording, no caller-supplied user IDs for recipients.
BEGIN;
CREATE TABLE private.consult_calls(
 booking uuid PRIMARY KEY REFERENCES private.consult_sessions ON DELETE CASCADE,
 call_id uuid NOT NULL UNIQUE, creator uuid NOT NULL, kind text NOT NULL CHECK(kind IN ('audio','video')),
 other_accepted boolean NOT NULL DEFAULT false, created timestamptz NOT NULL,
 creator_alive timestamptz NOT NULL, other_alive timestamptz NOT NULL,
 last_seq integer NOT NULL DEFAULT 0
);
CREATE TABLE private.consult_ice(
 call_id uuid NOT NULL REFERENCES private.consult_calls(call_id) ON DELETE CASCADE,
 seq integer NOT NULL, sender uuid NOT NULL, data jsonb NOT NULL, PRIMARY KEY(call_id,seq)
);
ALTER TABLE private.consult_calls ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.consult_ice ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.consult_calls,private.consult_ice FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.consult_clear_calls() RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 DELETE FROM private.consult_calls c WHERE least(creator_alive,other_alive)<clock_timestamp()-interval '30 seconds'
  OR EXISTS(SELECT 1 FROM private.consult_sessions s WHERE s.booking_id=c.booking AND (s.finished_at IS NOT NULL OR s.ends_at<=clock_timestamp()))
$$;
REVOKE ALL ON FUNCTION private.consult_clear_calls() FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION private.consult_drop_call() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NEW.status<>'confirmed' OR NEW.payment_status<>'paid' THEN
  DELETE FROM private.consult_calls WHERE booking=NEW.id;
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.consult_drop_call() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER consult_drop_call AFTER UPDATE OF status,payment_status ON public.bookings
 FOR EACH ROW EXECUTE FUNCTION private.consult_drop_call();
DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM pg_extension WHERE extname='pg_cron') THEN
  PERFORM cron.schedule('daon-consult-call-clear','* * * * *','SELECT private.consult_clear_calls()');
 END IF;
END $$;

CREATE FUNCTION public.consult_call(_actor uuid,_booking uuid,_action text,_call uuid DEFAULT NULL,
 _kind text DEFAULT NULL,_data jsonb DEFAULT NULL,_after integer DEFAULT 0)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a uuid:=auth.uid(); c private.consult_calls; point timestamptz; payload jsonb; initiator boolean;
BEGIN
 IF a IS NULL OR _actor IS DISTINCT FROM a OR _action IS NULL OR _action NOT IN ('read','invite','accept','decline','hangup','signal','pulse')
    OR _after IS NULL OR _after<0 THEN RAISE EXCEPTION 'AUTH' USING ERRCODE='42501'; END IF;
 PERFORM 1 FROM public.bookings b JOIN private.consult_sessions s ON s.booking_id=b.id
  JOIN public.tarotists t ON t.id=s.counselor AND t.user_id=s.teacher
  WHERE b.id=_booking AND b.user_id=s.customer AND b.tarotist_id=t.id AND a IN (s.customer,s.teacher)
  AND b.status='confirmed' AND b.payment_status='paid' AND b.payment_environment='live' AND b.paid_at IS NOT NULL
  AND s.started_at IS NOT NULL AND s.finished_at IS NULL AND s.ends_at>clock_timestamp() FOR UPDATE OF b;
 IF NOT FOUND THEN RAISE EXCEPTION 'AUTH' USING ERRCODE='42501'; END IF;
 point:=clock_timestamp();
 PERFORM private.consult_clear_calls();
 SELECT * INTO c FROM private.consult_calls WHERE booking=_booking FOR UPDATE;
 IF _action='invite' THEN
  IF _call IS NULL OR _kind IS NULL OR _kind NOT IN ('audio','video') THEN RAISE EXCEPTION 'INVALID'; END IF;
  IF c.call_id IS NOT NULL AND (c.creator<>a OR c.call_id<>_call OR c.kind<>_kind) THEN RAISE EXCEPTION 'BUSY'; END IF;
  IF c.call_id IS NULL THEN
   INSERT INTO private.consult_calls(booking,call_id,creator,kind,created,creator_alive,other_alive)
     VALUES(_booking,_call,a,_kind,point,point,point) RETURNING * INTO c;
  END IF;
 ELSIF _action<>'read' THEN
  IF c.call_id IS NULL OR c.call_id IS DISTINCT FROM _call THEN RAISE EXCEPTION 'STALE'; END IF;
  initiator:=a=c.creator;
  IF _action IN ('accept','decline') AND initiator THEN RAISE EXCEPTION 'NOT_CALLEE'; END IF;
  IF _action IN ('decline','hangup') THEN
   DELETE FROM private.consult_calls WHERE booking=_booking; c:=NULL;
  ELSIF _action='accept' THEN
   UPDATE private.consult_calls SET other_accepted=true,other_alive=point WHERE booking=_booking RETURNING * INTO c;
  ELSIF _action='pulse' THEN
   IF c.other_accepted THEN
    UPDATE private.consult_calls SET creator_alive=CASE WHEN initiator THEN point ELSE creator_alive END,
     other_alive=CASE WHEN NOT initiator THEN point ELSE other_alive END WHERE booking=_booking RETURNING * INTO c;
   END IF;
  ELSIF _action='signal' THEN
   IF NOT c.other_accepted OR _data IS NULL OR jsonb_typeof(_data)<>'object' OR octet_length(_data::text)>65536
    OR c.last_seq>=160 OR NOT coalesce(
     ((_data ? 'description') AND NOT (_data ? 'candidate') AND _data#>>'{description,type}'=(CASE WHEN initiator THEN 'offer' ELSE 'answer' END)
       AND jsonb_typeof(_data#>'{description,sdp}')='string') OR
     ((_data ? 'candidate') AND NOT (_data ? 'description') AND jsonb_typeof(_data#>'{candidate,candidate}')='string'
       AND octet_length(_data::text)<4096),false)
   THEN RAISE EXCEPTION 'INVALID'; END IF;
   UPDATE private.consult_calls SET last_seq=last_seq+1 WHERE booking=_booking RETURNING * INTO c;
   INSERT INTO private.consult_ice VALUES(c.call_id,c.last_seq,a,_data);
  END IF;
 END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('seq',m.seq,'data',m.data) ORDER BY m.seq),'[]'::jsonb)
 INTO payload FROM private.consult_ice m WHERE m.call_id=c.call_id AND m.sender<>a
  AND m.seq>CASE WHEN c.call_id IS DISTINCT FROM _call AND _call IS NOT NULL THEN 0 ELSE _after END;
 RETURN jsonb_build_object('callId',c.call_id,'kind',c.kind,'stage',
  CASE WHEN c.call_id IS NULL THEN 'idle' WHEN c.other_accepted THEN 'connected' ELSE 'ringing' END,
  'mine',coalesce(c.creator=a,false),'signals',payload);
END $$;
REVOKE ALL ON FUNCTION public.consult_call(uuid,uuid,text,uuid,text,jsonb,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.consult_call(uuid,uuid,text,uuid,text,jsonb,integer) TO authenticated;
COMMIT;
