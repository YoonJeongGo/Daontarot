-- Only a fixed, offline synthetic sample. No microphone, real recording or STT provider.
-- Trial retention policy; production audio collection and its policy remain unapproved.
BEGIN;
-- Empty by default. Only an explicitly approved, synthetic local booking may be enabled.
CREATE TABLE private.synthetic_audio_allowlist(
 booking_id uuid PRIMARY KEY REFERENCES public.bookings(id),enabled boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE private.synthetic_audio_allowlist ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.synthetic_audio_allowlist FROM PUBLIC,anon,authenticated,service_role;
CREATE TABLE private.audio_note_consents(
 booking_id uuid NOT NULL REFERENCES public.bookings(id),actor_id uuid NOT NULL REFERENCES auth.users(id),
 peer_id uuid NOT NULL REFERENCES auth.users(id),granted boolean NOT NULL,revision integer NOT NULL CHECK(revision>0),
 updated_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(booking_id,actor_id)
);
CREATE TABLE private.audio_notes(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),booking_id uuid NOT NULL UNIQUE REFERENCES public.bookings(id),
 customer_id uuid NOT NULL REFERENCES auth.users(id),counselor_user_id uuid NOT NULL REFERENCES auth.users(id),
 state text NOT NULL CHECK(state IN('ready','withdrawn','deleted','expired')),title text,asset_key text,
 revision integer NOT NULL DEFAULT 1 CHECK(revision>0),created_at timestamptz NOT NULL DEFAULT now(),
 expires_at timestamptz NOT NULL DEFAULT now()+interval '24 hours',deleted_at timestamptz,
 CHECK((state='ready' AND char_length(title) BETWEEN 1 AND 80 AND asset_key='zira-synthetic-v1' AND deleted_at IS NULL)
    OR(state<>'ready' AND title IS NULL AND asset_key IS NULL AND deleted_at IS NOT NULL))
);
CREATE TABLE private.audio_note_requests(
 actor_id uuid NOT NULL REFERENCES auth.users(id),request_id uuid NOT NULL,booking_id uuid NOT NULL REFERENCES public.bookings(id),
 operation text NOT NULL,payload_hash text,created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(actor_id,request_id)
);
CREATE TABLE public.audio_note_events(
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,booking_id uuid NOT NULL REFERENCES public.bookings(id),
 kind text NOT NULL CHECK(kind IN('consent','attached','withdrawn','deleted','expired','access_changed')),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE private.audio_note_retention_runs(
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 finished_at timestamptz,purged integer NOT NULL DEFAULT 0,failed integer NOT NULL DEFAULT 0,
 executor text NOT NULL DEFAULT session_user,error_codes text[] NOT NULL DEFAULT '{}'
);
CREATE INDEX audio_notes_expiry ON private.audio_notes(expires_at) WHERE state='ready';
CREATE INDEX audio_note_events_booking ON public.audio_note_events(booking_id,id);
ALTER TABLE private.audio_note_consents ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.audio_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.audio_note_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.audio_note_retention_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audio_note_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.audio_note_consents,private.audio_notes,private.audio_note_requests,public.audio_note_events FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON SEQUENCE public.audio_note_events_id_seq FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON private.audio_note_retention_runs FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON SEQUENCE private.audio_note_retention_runs_id_seq FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.audio_note_participant(_booking_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM public.bookings b JOIN public.tarotists t ON t.id=b.tarotist_id
 WHERE b.id=_booking_id AND b.status='completed' AND auth.uid() IN(b.user_id,t.user_id)
 AND EXISTS(SELECT 1 FROM private.synthetic_audio_allowlist a WHERE a.booking_id=b.id AND a.enabled))
$$;
GRANT EXECUTE ON FUNCTION private.audio_note_participant(uuid) TO authenticated;
REVOKE EXECUTE ON FUNCTION private.audio_note_participant(uuid) FROM PUBLIC,anon,service_role;
CREATE POLICY audio_note_event_participants ON public.audio_note_events FOR SELECT TO authenticated USING(private.audio_note_participant(booking_id));
GRANT SELECT ON public.audio_note_events TO authenticated;

CREATE FUNCTION private.audio_note_context(_booking_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE actor uuid:=auth.uid();b public.bookings;t public.tarotists;
BEGIN
 IF actor IS NULL THEN RAISE EXCEPTION 'AUDIO_AUTH_REQUIRED';END IF;
 IF _booking_id IS NULL THEN RAISE EXCEPTION 'AUDIO_INVALID';END IF;
 -- Serialize with counselor relinking before taking the booking/note lock.
 SELECT x.* INTO t FROM public.tarotists x JOIN public.bookings y ON y.tarotist_id=x.id WHERE y.id=_booking_id FOR SHARE OF x;
 SELECT * INTO b FROM public.bookings WHERE id=_booking_id FOR SHARE;
 IF b.id IS NULL OR actor NOT IN(b.user_id,t.user_id) OR t.user_id IS NULL THEN RAISE EXCEPTION 'AUDIO_FORBIDDEN';END IF;
 IF b.status<>'completed' THEN RAISE EXCEPTION 'AUDIO_COMPLETED_REQUIRED';END IF;
 PERFORM 1 FROM private.synthetic_audio_allowlist WHERE booking_id=_booking_id AND enabled FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'AUDIO_DISABLED';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('audio-note:'||_booking_id::text,0));
 RETURN jsonb_build_object('actorId',actor,'bookingId',b.id,'customerId',b.user_id,'counselorId',t.user_id,
   'peerId',CASE WHEN actor=b.user_id THEN t.user_id ELSE b.user_id END,'amCustomer',actor=b.user_id,
   'peerLabel',CASE WHEN actor=b.user_id THEN t.name ELSE '고객' END);
END $$;
CREATE FUNCTION private.audio_note_purge(_booking_id uuid,_state text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
BEGIN
 IF _state NOT IN('withdrawn','deleted','expired') THEN RAISE EXCEPTION 'AUDIO_INVALID';END IF;
 UPDATE private.audio_notes SET state=_state,title=NULL,asset_key=NULL,deleted_at=COALESCE(deleted_at,clock_timestamp()),revision=revision+1
 WHERE booking_id=_booking_id AND (state='ready' OR (_state='deleted' AND state<>'deleted'));
 IF FOUND THEN INSERT INTO public.audio_note_events(booking_id,kind) VALUES(_booking_id,_state);END IF;
 UPDATE private.audio_note_requests SET payload_hash=NULL WHERE booking_id=_booking_id;
END $$;
CREATE FUNCTION private.audio_note_view(_booking_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE ctx jsonb:=private.audio_note_context(_booking_id);n private.audio_notes;c private.audio_note_consents;p private.audio_note_consents;available boolean;
BEGIN
 SELECT * INTO n FROM private.audio_notes WHERE booking_id=_booking_id;
 IF n.state='ready' AND n.expires_at<=clock_timestamp() THEN PERFORM private.audio_note_purge(_booking_id,'expired');SELECT * INTO n FROM private.audio_notes WHERE booking_id=_booking_id;END IF;
 SELECT * INTO c FROM private.audio_note_consents WHERE booking_id=_booking_id AND actor_id=auth.uid() AND peer_id=(ctx->>'peerId')::uuid;
 SELECT * INTO p FROM private.audio_note_consents WHERE booking_id=_booking_id AND actor_id=(ctx->>'peerId')::uuid AND peer_id=auth.uid();
 available:=n.state='ready' AND COALESCE(c.granted,false) AND COALESCE(p.granted,false)
   AND n.customer_id=(ctx->>'customerId')::uuid AND n.counselor_user_id=(ctx->>'counselorId')::uuid;
 RETURN jsonb_build_object('actorId',auth.uid(),'bookingId',_booking_id,'peerLabel',ctx->>'peerLabel','amCustomer',(ctx->>'amCustomer')::boolean,
 'consent',jsonb_build_object('mine',COALESCE(c.granted,false),'peer',COALESCE(p.granted,false),'revision',COALESCE(c.revision,0)),
 'policy',jsonb_build_object('version','synthetic-audio-24h-v1','retentionSeconds',86400,'syntheticOnly',true),
 'available',COALESCE(available,false),'note',CASE WHEN n.id IS NULL OR n.customer_id IS DISTINCT FROM (ctx->>'customerId')::uuid OR n.counselor_user_id IS DISTINCT FROM (ctx->>'counselorId')::uuid THEN NULL ELSE
 jsonb_build_object('id',n.id,'state',n.state,'title',CASE WHEN available THEN n.title END,'revision',n.revision,'createdAt',n.created_at,'expiresAt',n.expires_at,'deletedAt',n.deleted_at) END);
END $$;
CREATE FUNCTION private.audio_note_cached(_booking_id uuid,_request_id uuid,_operation text,_payload jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE r private.audio_note_requests;fingerprint text:=encode(sha256(convert_to(_payload::text,'UTF8')),'hex');
BEGIN
 IF _request_id IS NULL THEN RAISE EXCEPTION 'AUDIO_INVALID';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('audio-request:'||auth.uid()::text||':'||_request_id::text,0));
 SELECT * INTO r FROM private.audio_note_requests WHERE actor_id=auth.uid() AND request_id=_request_id;
 IF FOUND THEN
  IF r.booking_id<>_booking_id OR r.operation<>_operation OR(r.payload_hash IS NOT NULL AND r.payload_hash<>fingerprint) THEN RAISE EXCEPTION 'AUDIO_REQUEST_CONFLICT';END IF;
  RETURN true;
 END IF;
 INSERT INTO private.audio_note_requests(actor_id,request_id,booking_id,operation,payload_hash) VALUES(auth.uid(),_request_id,_booking_id,_operation,
 CASE WHEN EXISTS(SELECT 1 FROM private.audio_notes WHERE booking_id=_booking_id AND state<>'ready') THEN NULL ELSE fingerprint END);
 RETURN false;
END $$;
CREATE FUNCTION public.get_audio_note(_booking_id uuid) RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$SELECT private.audio_note_view(_booking_id)$$;
CREATE FUNCTION public.list_audio_note_bookings() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE items jsonb;
BEGIN
 IF auth.uid() IS NULL THEN RAISE EXCEPTION 'AUDIO_AUTH_REQUIRED';END IF;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('bookingId',b.id,'date',b.booking_date,'time',b.booking_time,'peerLabel',CASE WHEN b.user_id=auth.uid() THEN t.name ELSE '고객' END) ORDER BY b.booking_date DESC,b.booking_time DESC,b.id),'[]') INTO items
 FROM public.bookings b JOIN public.tarotists t ON t.id=b.tarotist_id JOIN private.synthetic_audio_allowlist a ON a.booking_id=b.id AND a.enabled
 WHERE b.status='completed' AND auth.uid() IN(b.user_id,t.user_id);
 RETURN jsonb_build_object('actorId',auth.uid(),'items',items);
END $$;
CREATE FUNCTION public.set_audio_note_consent(_booking_id uuid,_granted boolean,_expected_revision integer,_request_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE ctx jsonb:=private.audio_note_context(_booking_id);c private.audio_note_consents;
BEGIN
 IF _granted IS NULL OR _expected_revision IS NULL OR _expected_revision<0 THEN RAISE EXCEPTION 'AUDIO_INVALID';END IF;
 IF private.audio_note_cached(_booking_id,_request_id,'consent',jsonb_build_array(_granted,_expected_revision)) THEN RETURN private.audio_note_view(_booking_id);END IF;
 IF (SELECT count(*) FROM private.audio_note_requests WHERE actor_id=auth.uid() AND operation='consent' AND created_at>now()-interval '1 minute')>20
 OR (SELECT count(*) FROM private.audio_note_requests WHERE actor_id=auth.uid() AND operation='consent' AND created_at>now()-interval '1 hour')>60 THEN RAISE EXCEPTION 'AUDIO_RATE_LIMIT';END IF;
 SELECT * INTO c FROM private.audio_note_consents WHERE booking_id=_booking_id AND actor_id=auth.uid() AND peer_id=(ctx->>'peerId')::uuid;
 IF COALESCE(c.revision,0)<>_expected_revision THEN RAISE EXCEPTION 'AUDIO_CONFLICT';END IF;
 INSERT INTO private.audio_note_consents(booking_id,actor_id,peer_id,granted,revision) VALUES(_booking_id,auth.uid(),(ctx->>'peerId')::uuid,_granted,COALESCE(c.revision,0)+1)
 ON CONFLICT(booking_id,actor_id) DO UPDATE SET peer_id=excluded.peer_id,granted=excluded.granted,revision=excluded.revision,updated_at=clock_timestamp();
 IF NOT _granted THEN PERFORM private.audio_note_purge(_booking_id,'withdrawn');END IF;
 INSERT INTO public.audio_note_events(booking_id,kind) VALUES(_booking_id,'consent');
 RETURN private.audio_note_view(_booking_id);
END $$;
CREATE FUNCTION public.attach_synthetic_audio_note(_booking_id uuid,_title text,_request_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE ctx jsonb:=private.audio_note_context(_booking_id);view jsonb;
BEGIN
 IF _title IS NULL OR char_length(btrim(_title)) NOT BETWEEN 1 AND 80 THEN RAISE EXCEPTION 'AUDIO_INVALID';END IF;
 IF private.audio_note_cached(_booking_id,_request_id,'attach',jsonb_build_array(btrim(_title))) THEN RETURN private.audio_note_view(_booking_id);END IF;
 view:=private.audio_note_view(_booking_id);
 IF NOT (view->'consent'->>'mine')::boolean OR NOT (view->'consent'->>'peer')::boolean THEN RAISE EXCEPTION 'AUDIO_CONSENT_REQUIRED';END IF;
 IF EXISTS(SELECT 1 FROM private.audio_notes WHERE booking_id=_booking_id) THEN RAISE EXCEPTION 'AUDIO_TERMINAL_OR_EXISTS';END IF;
 INSERT INTO private.audio_notes(booking_id,customer_id,counselor_user_id,state,title,asset_key)
 VALUES(_booking_id,(ctx->>'customerId')::uuid,(ctx->>'counselorId')::uuid,'ready',btrim(_title),'zira-synthetic-v1');
 INSERT INTO public.audio_note_events(booking_id,kind) VALUES(_booking_id,'attached');
 RETURN private.audio_note_view(_booking_id);
END $$;
CREATE FUNCTION public.delete_audio_note(_booking_id uuid,_expected_revision integer,_request_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE ctx jsonb:=private.audio_note_context(_booking_id);n private.audio_notes;
BEGIN
 IF _expected_revision IS NULL OR _expected_revision<1 THEN RAISE EXCEPTION 'AUDIO_INVALID';END IF;
 IF private.audio_note_cached(_booking_id,_request_id,'delete',jsonb_build_array(_expected_revision)) THEN RETURN private.audio_note_view(_booking_id);END IF;
 SELECT * INTO n FROM private.audio_notes WHERE booking_id=_booking_id;
 IF n.id IS NULL THEN RAISE EXCEPTION 'AUDIO_UNAVAILABLE';END IF;
 IF n.revision<>_expected_revision THEN RAISE EXCEPTION 'AUDIO_CONFLICT';END IF;
 PERFORM private.audio_note_purge(_booking_id,'deleted');
 RETURN private.audio_note_view(_booking_id);
END $$;
CREATE FUNCTION public.authorize_audio_note(_booking_id uuid,_note_id uuid,_revision integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE view jsonb:=private.audio_note_view(_booking_id);
BEGIN
 IF NOT (view->>'available')::boolean OR (view->'note'->>'id')::uuid IS DISTINCT FROM _note_id OR (view->'note'->>'revision')::integer IS DISTINCT FROM _revision THEN RAISE EXCEPTION 'AUDIO_UNAVAILABLE';END IF;
 RETURN jsonb_build_object('actorId',auth.uid(),'noteId',_note_id,'revision',_revision,'assetKey','zira-synthetic-v1','expiresAt',view->'note'->>'expiresAt');
END $$;
-- Executed by the isolated database's existing cron owner; owner reads also purge a due note.
-- It removes expired content, never revives a record, and returns no private identifiers.
CREATE FUNCTION private.expire_synthetic_audio_notes() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE r record;run_id bigint;done integer:=0;failures integer:=0;errors text[]:='{}';
BEGIN
 INSERT INTO private.audio_note_retention_runs DEFAULT VALUES RETURNING id INTO run_id;
 FOR r IN SELECT booking_id FROM private.audio_notes WHERE state='ready' AND expires_at<=clock_timestamp() ORDER BY booking_id LOOP
 BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('audio-note:'||r.booking_id::text,0));
  IF EXISTS(SELECT 1 FROM private.audio_notes WHERE booking_id=r.booking_id AND state='ready' AND expires_at<=clock_timestamp()) THEN PERFORM private.audio_note_purge(r.booking_id,'expired');done:=done+1;END IF;
 EXCEPTION WHEN OTHERS THEN failures:=failures+1;errors:=array_append(errors,SQLSTATE);
 END;
 END LOOP;
 UPDATE private.audio_note_retention_runs SET finished_at=clock_timestamp(),purged=done,failed=failures,error_codes=errors WHERE id=run_id;
END $$;
CREATE FUNCTION private.audio_note_assignment_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE r record;
BEGIN
 IF NEW.user_id IS NOT DISTINCT FROM OLD.user_id THEN RETURN NEW;END IF;
 FOR r IN SELECT n.booking_id FROM private.audio_notes n JOIN public.bookings b ON b.id=n.booking_id WHERE b.tarotist_id=NEW.id ORDER BY n.booking_id LOOP
  PERFORM pg_advisory_xact_lock(hashtextextended('audio-note:'||r.booking_id::text,0));
  PERFORM private.audio_note_purge(r.booking_id,'withdrawn');
  INSERT INTO public.audio_note_events(booking_id,kind) VALUES(r.booking_id,'access_changed');
 END LOOP;
 RETURN NEW;
END $$;
CREATE TRIGGER audio_note_assignment_changed AFTER UPDATE OF user_id ON public.tarotists FOR EACH ROW EXECUTE FUNCTION private.audio_note_assignment_changed();
CREATE FUNCTION private.audio_note_booking_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
BEGIN
 IF (NEW.user_id,NEW.tarotist_id) IS DISTINCT FROM (OLD.user_id,OLD.tarotist_id) OR (OLD.status='completed' AND NEW.status<>'completed') THEN
  PERFORM pg_advisory_xact_lock(hashtextextended('audio-note:'||NEW.id::text,0));
  PERFORM private.audio_note_purge(NEW.id,'withdrawn');
  INSERT INTO public.audio_note_events(booking_id,kind) VALUES(NEW.id,'access_changed');
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER audio_note_booking_changed AFTER UPDATE OF user_id,tarotist_id,status ON public.bookings FOR EACH ROW EXECUTE FUNCTION private.audio_note_booking_changed();
CREATE FUNCTION private.audio_note_allowlist_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
BEGIN
 IF OLD.enabled AND NOT NEW.enabled THEN
  PERFORM pg_advisory_xact_lock(hashtextextended('audio-note:'||NEW.booking_id::text,0));
  PERFORM private.audio_note_purge(NEW.booking_id,'withdrawn');
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER audio_note_allowlist_changed AFTER UPDATE OF enabled ON private.synthetic_audio_allowlist FOR EACH ROW EXECUTE FUNCTION private.audio_note_allowlist_changed();
REVOKE ALL ON FUNCTION private.audio_note_context(uuid),private.audio_note_purge(uuid,text),private.audio_note_view(uuid),private.audio_note_cached(uuid,uuid,text,jsonb),private.audio_note_assignment_changed(),private.audio_note_booking_changed(),private.expire_synthetic_audio_notes() FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION private.audio_note_allowlist_changed() FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.get_audio_note(uuid),public.list_audio_note_bookings(),public.set_audio_note_consent(uuid,boolean,integer,uuid),public.attach_synthetic_audio_note(uuid,text,uuid),public.delete_audio_note(uuid,integer,uuid),public.authorize_audio_note(uuid,uuid,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.get_audio_note(uuid),public.list_audio_note_bookings(),public.set_audio_note_consent(uuid,boolean,integer,uuid),public.attach_synthetic_audio_note(uuid,text,uuid),public.delete_audio_note(uuid,integer,uuid),public.authorize_audio_note(uuid,uuid,integer) TO authenticated;
DO $$BEGIN
 IF EXISTS(SELECT 1 FROM pg_publication WHERE pubname='supabase_realtime') THEN ALTER PUBLICATION supabase_realtime ADD TABLE public.audio_note_events;END IF;
 IF to_regprocedure('cron.schedule(text,text,text)') IS NOT NULL THEN PERFORM cron.schedule('daon-synthetic-audio-retention-v1','* * * * *','SELECT private.expire_synthetic_audio_notes();');END IF;
END$$;
COMMIT;
