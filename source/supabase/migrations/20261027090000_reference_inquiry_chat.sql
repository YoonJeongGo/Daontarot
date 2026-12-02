-- General customer/counselor inquiries, not customer support or paid chat consultation.
-- Caller JWT RPCs own all content. Realtime publishes only redacted invalidation events.
BEGIN;
CREATE TABLE private.inquiry_rooms (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), customer_id uuid NOT NULL REFERENCES auth.users(id),
 counselor_id uuid NOT NULL REFERENCES public.tarotists(id), counselor_user_id uuid NOT NULL REFERENCES auth.users(id),
 last_seq bigint NOT NULL DEFAULT 0, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(customer_id,counselor_id), CHECK(customer_id<>counselor_user_id)
);
CREATE TABLE private.inquiry_room_bookings (
 room_id uuid NOT NULL REFERENCES private.inquiry_rooms(id), booking_id uuid NOT NULL REFERENCES public.bookings(id),
 PRIMARY KEY(room_id,booking_id)
);
CREATE TABLE private.inquiry_messages (
 room_id uuid NOT NULL REFERENCES private.inquiry_rooms(id), seq bigint NOT NULL,
 sender_id uuid NOT NULL REFERENCES auth.users(id), request_id uuid NOT NULL, body text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(room_id,seq), UNIQUE(sender_id,request_id),
 CHECK(char_length(body) BETWEEN 1 AND 4000 AND body ~ '[^[:space:]]')
);
CREATE INDEX inquiry_message_rate ON private.inquiry_messages(sender_id,created_at);
CREATE TABLE private.inquiry_member_state (
 room_id uuid NOT NULL REFERENCES private.inquiry_rooms(id), user_id uuid NOT NULL REFERENCES auth.users(id),
 delivered_seq bigint NOT NULL DEFAULT 0, read_seq bigint NOT NULL DEFAULT 0,
 PRIMARY KEY(room_id,user_id),CHECK(read_seq<=delivered_seq)
);
CREATE TABLE private.inquiry_restrictions (
 room_id uuid NOT NULL REFERENCES private.inquiry_rooms(id), sender_id uuid NOT NULL REFERENCES auth.users(id),
 actor_id uuid NOT NULL REFERENCES auth.users(id), authority text NOT NULL CHECK(authority IN ('participant','admin')),
 active boolean NOT NULL, reason text NOT NULL, revision integer NOT NULL DEFAULT 1, updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(room_id,sender_id,authority), CHECK(char_length(reason) BETWEEN 1 AND 500 AND reason ~ '[^[:space:]]')
);
CREATE TABLE private.inquiry_reports (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),room_id uuid NOT NULL, message_seq bigint NOT NULL,
 reporter_id uuid NOT NULL REFERENCES auth.users(id), reason text NOT NULL CHECK(reason IN ('harassment','privacy','spam','other')),
 detail text NOT NULL DEFAULT '',status text NOT NULL DEFAULT 'open' CHECK(status IN ('open','reviewed','dismissed')),
 revision integer NOT NULL DEFAULT 1,created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(room_id,message_seq) REFERENCES private.inquiry_messages(room_id,seq),UNIQUE(room_id,message_seq,reporter_id)
);
CREATE TABLE private.inquiry_moderation_audit (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,room_id uuid NOT NULL REFERENCES private.inquiry_rooms(id),
 actor_id uuid NOT NULL REFERENCES auth.users(id),action text NOT NULL,reason text NOT NULL,created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.inquiry_events (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,room_id uuid NOT NULL REFERENCES private.inquiry_rooms(id),
 message_seq bigint NOT NULL,kind text NOT NULL CHECK(kind IN ('message','read','restriction','booking')),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX inquiry_events_room ON public.inquiry_events(room_id,id);
ALTER TABLE private.inquiry_rooms ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.inquiry_room_bookings ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.inquiry_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.inquiry_member_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.inquiry_restrictions ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.inquiry_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.inquiry_moderation_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inquiry_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.inquiry_rooms,private.inquiry_room_bookings,private.inquiry_messages,private.inquiry_member_state,
 private.inquiry_restrictions,private.inquiry_reports,private.inquiry_moderation_audit,public.inquiry_events FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON SEQUENCE private.inquiry_moderation_audit_id_seq,public.inquiry_events_id_seq FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION private.inquiry_participant(_room_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
 SELECT auth.uid() IS NOT NULL AND EXISTS(SELECT 1 FROM private.inquiry_rooms WHERE id=_room_id AND auth.uid() IN (customer_id,counselor_user_id))
$$;
REVOKE ALL ON FUNCTION private.inquiry_participant(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.inquiry_participant(uuid) TO authenticated;
GRANT SELECT ON public.inquiry_events TO authenticated;
CREATE POLICY inquiry_events_participant ON public.inquiry_events FOR SELECT TO authenticated USING(private.inquiry_participant(room_id));
-- Application events are append-only and clients subscribe to INSERT only.
-- The shared publication settings are preserved; never rely on DELETE row RLS.
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_publication WHERE pubname='supabase_realtime') THEN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.inquiry_events;
 END IF;
END $$;
CREATE FUNCTION private.inquiry_room_json(_room_id uuid,_actor uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
 SELECT jsonb_build_object('id',r.id,'counselorId',r.counselor_id,'peerLabel',
 CASE WHEN r.customer_id=_actor THEN t.name ELSE COALESCE(NULLIF(left(p.nickname,80),''),NULLIF(left(p.display_name,80),''),'고객') END,
 'amCustomer',r.customer_id=_actor,'lastSeq',r.last_seq,'updatedAt',r.updated_at,
 'lastMessagePreview',(SELECT left(m.body,100) FROM private.inquiry_messages m WHERE m.room_id=r.id ORDER BY m.seq DESC LIMIT 1),
 'readSeq',COALESCE(s.read_seq,0),'peerReadSeq',COALESCE(peer.read_seq,0),
 'unreadCount',(SELECT count(*) FROM private.inquiry_messages m WHERE m.room_id=r.id AND m.sender_id<>_actor AND m.seq>COALESCE(s.read_seq,0)),
 'canSend',COALESCE(t.user_id=r.counselor_user_id,false) AND NOT EXISTS(SELECT 1 FROM private.inquiry_restrictions q WHERE q.room_id=r.id AND q.sender_id=_actor AND q.active),
 'peerRestrictedByMe',EXISTS(SELECT 1 FROM private.inquiry_restrictions q WHERE q.room_id=r.id AND q.actor_id=_actor AND q.authority='participant' AND q.active),
 'bookingIds',COALESCE((SELECT jsonb_agg(booking_id ORDER BY booking_id) FROM private.inquiry_room_bookings WHERE room_id=r.id),'[]'))
 FROM private.inquiry_rooms r JOIN public.tarotists t ON t.id=r.counselor_id LEFT JOIN public.profiles p ON p.user_id=r.customer_id
 LEFT JOIN private.inquiry_member_state s ON s.room_id=r.id AND s.user_id=_actor
 LEFT JOIN private.inquiry_member_state peer ON peer.room_id=r.id AND peer.user_id=CASE WHEN r.customer_id=_actor THEN r.counselor_user_id ELSE r.customer_id END
 WHERE r.id=_room_id
$$;
CREATE FUNCTION public.open_inquiry_room(_counselor_id uuid,_booking_id uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE actor uuid:=auth.uid(); counselor uuid; roomrow private.inquiry_rooms%ROWTYPE;
BEGIN
 IF actor IS NULL THEN RAISE EXCEPTION 'INQUIRY_AUTH_REQUIRED'; END IF;
 SELECT user_id INTO counselor FROM public.tarotists WHERE id=_counselor_id AND is_active;
 IF counselor IS NULL OR counselor=actor THEN RAISE EXCEPTION 'INQUIRY_UNAVAILABLE'; END IF;
 IF _booking_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.bookings WHERE id=_booking_id AND user_id=actor AND tarotist_id=_counselor_id) THEN RAISE EXCEPTION 'INQUIRY_FORBIDDEN'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('inquiry-actor:'||actor::text,0));
 SELECT * INTO roomrow FROM private.inquiry_rooms WHERE customer_id=actor AND counselor_id=_counselor_id;
 IF roomrow.id IS NULL THEN
  IF EXISTS(SELECT 1 FROM public.tarotist_customer_blocks WHERE tarotist_id=_counselor_id AND customer_id=actor AND is_active)
   AND NOT EXISTS(SELECT 1 FROM public.bookings WHERE user_id=actor AND tarotist_id=_counselor_id) THEN RAISE EXCEPTION 'INQUIRY_BOOKING_RESTRICTED'; END IF;
  IF (SELECT count(*) FROM private.inquiry_rooms WHERE customer_id=actor AND created_at>now()-interval '1 hour')>=5 THEN RAISE EXCEPTION 'INQUIRY_RATE_LIMIT'; END IF;
  INSERT INTO private.inquiry_rooms(customer_id,counselor_id,counselor_user_id) VALUES(actor,_counselor_id,counselor) RETURNING * INTO roomrow;
  INSERT INTO private.inquiry_member_state(room_id,user_id) VALUES(roomrow.id,actor),(roomrow.id,counselor);
 END IF;
 IF roomrow.counselor_user_id<>counselor THEN RAISE EXCEPTION 'INQUIRY_COUNSELOR_CHANGED'; END IF;
 IF _booking_id IS NOT NULL THEN
  INSERT INTO private.inquiry_room_bookings(room_id,booking_id) VALUES(roomrow.id,_booking_id) ON CONFLICT DO NOTHING;
  IF FOUND THEN INSERT INTO public.inquiry_events(room_id,message_seq,kind) VALUES(roomrow.id,roomrow.last_seq,'booking'); END IF;
 END IF;
 RETURN jsonb_build_object('actorId',actor,'room',private.inquiry_room_json(roomrow.id,actor));
END $$;
CREATE FUNCTION public.list_inquiry_rooms(_query text DEFAULT '',_page integer DEFAULT 1) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE actor uuid:=auth.uid(); result jsonb;
BEGIN
 IF actor IS NULL THEN RAISE EXCEPTION 'INQUIRY_AUTH_REQUIRED'; END IF;
 IF _query IS NULL OR char_length(_query)>80 OR _page IS NULL OR _page NOT BETWEEN 1 AND 1000 THEN RAISE EXCEPTION 'INQUIRY_INVALID'; END IF;
 WITH rooms AS MATERIALIZED(SELECT private.inquiry_room_json(id,actor) room FROM private.inquiry_rooms WHERE actor IN (customer_id,counselor_user_id)),
 filtered AS(SELECT room FROM rooms WHERE btrim(_query)='' OR position(lower(btrim(_query)) in lower(room->>'peerLabel'))>0),
 ordered AS(SELECT room,row_number() OVER(ORDER BY room->>'updatedAt' DESC,room->>'id') pos FROM filtered)
 SELECT jsonb_build_object('actorId',actor,'items',COALESCE((SELECT jsonb_agg(room ORDER BY pos) FROM ordered WHERE pos>(_page-1)*20 AND pos<=_page*20),'[]'),
 'page',_page,'size',20,'total',(SELECT count(*) FROM filtered)) INTO result;
 RETURN result;
END $$;
CREATE FUNCTION public.get_inquiry_messages(_room_id uuid,_after_seq bigint DEFAULT NULL,_before_seq bigint DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE actor uuid:=auth.uid(); result jsonb; lastdelivered bigint; highest bigint; lowest bigint;
BEGIN
 IF NOT private.inquiry_participant(_room_id) THEN RAISE EXCEPTION 'INQUIRY_FORBIDDEN'; END IF;
 IF (_after_seq IS NOT NULL AND _before_seq IS NOT NULL) OR COALESCE(_after_seq,0)<0 OR COALESCE(_before_seq,1)<1 THEN RAISE EXCEPTION 'INQUIRY_INVALID'; END IF;
 WITH selected AS(SELECT * FROM private.inquiry_messages WHERE room_id=_room_id
 AND (_after_seq IS NULL OR seq>_after_seq) AND (_before_seq IS NULL OR seq<_before_seq)
 ORDER BY CASE WHEN _after_seq IS NOT NULL THEN seq END ASC,seq DESC LIMIT 50)
 SELECT COALESCE(jsonb_agg(jsonb_build_object('seq',seq,'mine',sender_id=actor,'body',body,'createdAt',created_at) ORDER BY seq),'[]'),max(seq),min(seq)
 INTO result,highest,lowest FROM selected;
 INSERT INTO private.inquiry_member_state(room_id,user_id,delivered_seq) VALUES(_room_id,actor,COALESCE(highest,0))
 ON CONFLICT(room_id,user_id) DO UPDATE SET delivered_seq=GREATEST(inquiry_member_state.delivered_seq,excluded.delivered_seq)
 WHERE inquiry_member_state.room_id=_room_id AND inquiry_member_state.user_id=actor;
 SELECT last_seq INTO lastdelivered FROM private.inquiry_rooms WHERE id=_room_id;
 RETURN jsonb_build_object('actorId',actor,'room',private.inquiry_room_json(_room_id,actor),'messages',result,
 'hasMore',_after_seq IS NOT NULL AND COALESCE(highest,_after_seq)<lastdelivered,
 'hasEarlier',COALESCE(lowest,1)>1);
END $$;
CREATE FUNCTION public.send_inquiry_message(_room_id uuid,_body text,_request_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE actor uuid:=auth.uid(); existing private.inquiry_messages%ROWTYPE; next_seq bigint;
BEGIN
 IF NOT private.inquiry_participant(_room_id) THEN RAISE EXCEPTION 'INQUIRY_FORBIDDEN'; END IF;
 IF _request_id IS NULL OR _body IS NULL OR char_length(btrim(_body)) NOT BETWEEN 1 AND 4000 OR _body !~ '[^[:space:]]' THEN RAISE EXCEPTION 'INQUIRY_INVALID'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('inquiry-actor:'||actor::text,0));
 SELECT * INTO existing FROM private.inquiry_messages WHERE sender_id=actor AND request_id=_request_id;
 IF existing.room_id IS NOT NULL THEN
  IF existing.room_id<>_room_id OR existing.body<>btrim(_body) THEN RAISE EXCEPTION 'INQUIRY_REQUEST_CONFLICT'; END IF;
  RETURN jsonb_build_object('actorId',actor,'seq',existing.seq,'duplicate',true);
 END IF;
 PERFORM 1 FROM private.inquiry_rooms WHERE id=_room_id FOR UPDATE;
 IF NOT EXISTS(SELECT 1 FROM private.inquiry_rooms r JOIN public.tarotists t ON t.id=r.counselor_id
  WHERE r.id=_room_id AND t.user_id=r.counselor_user_id) THEN RAISE EXCEPTION 'INQUIRY_COUNSELOR_CHANGED'; END IF;
 IF EXISTS(SELECT 1 FROM private.inquiry_restrictions WHERE room_id=_room_id AND sender_id=actor AND active) THEN RAISE EXCEPTION 'INQUIRY_SEND_RESTRICTED'; END IF;
 IF (SELECT count(*) FROM private.inquiry_messages WHERE sender_id=actor AND created_at>now()-interval '1 minute')>=20
 OR (SELECT count(*) FROM private.inquiry_messages WHERE sender_id=actor AND created_at>now()-interval '1 hour')>=60 THEN RAISE EXCEPTION 'INQUIRY_RATE_LIMIT'; END IF;
 UPDATE private.inquiry_rooms SET last_seq=last_seq+1,updated_at=clock_timestamp() WHERE id=_room_id RETURNING last_seq INTO next_seq;
 INSERT INTO private.inquiry_messages(room_id,seq,sender_id,request_id,body) VALUES(_room_id,next_seq,actor,_request_id,btrim(_body));
 INSERT INTO public.inquiry_events(room_id,message_seq,kind) VALUES(_room_id,next_seq,'message');
 RETURN jsonb_build_object('actorId',actor,'seq',next_seq,'duplicate',false);
END $$;
CREATE FUNCTION public.mark_inquiry_read(_room_id uuid,_through_seq bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE actor uuid:=auth.uid(); state private.inquiry_member_state%ROWTYPE;
BEGIN
 IF NOT private.inquiry_participant(_room_id) THEN RAISE EXCEPTION 'INQUIRY_FORBIDDEN'; END IF;
 SELECT * INTO state FROM private.inquiry_member_state WHERE room_id=_room_id AND user_id=actor FOR UPDATE;
 IF _through_seq IS NULL OR _through_seq<0 OR state.room_id IS NULL OR _through_seq>state.delivered_seq THEN RAISE EXCEPTION 'INQUIRY_UNSEEN_SEQUENCE'; END IF;
 IF _through_seq>state.read_seq THEN
  UPDATE private.inquiry_member_state SET read_seq=_through_seq WHERE room_id=_room_id AND user_id=actor;
  INSERT INTO public.inquiry_events(room_id,message_seq,kind) VALUES(_room_id,_through_seq,'read');
 END IF;
 RETURN jsonb_build_object('actorId',actor,'readSeq',GREATEST(state.read_seq,_through_seq));
END $$;
CREATE FUNCTION public.restrict_inquiry_peer(_room_id uuid,_restricted boolean,_reason text,_revision integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE actor uuid:=auth.uid(); target uuid; expected integer; seq bigint;
BEGIN
 IF NOT private.inquiry_participant(_room_id) THEN RAISE EXCEPTION 'INQUIRY_FORBIDDEN'; END IF;
 IF _restricted IS NULL OR _revision IS NULL OR _reason IS NULL OR char_length(btrim(_reason)) NOT BETWEEN 1 AND 500 OR _reason !~ '[^[:space:]]' THEN RAISE EXCEPTION 'INQUIRY_INVALID'; END IF;
 SELECT CASE WHEN customer_id=actor THEN counselor_user_id ELSE customer_id END,last_seq INTO target,seq FROM private.inquiry_rooms WHERE id=_room_id FOR UPDATE;
 SELECT revision INTO expected FROM private.inquiry_restrictions WHERE room_id=_room_id AND sender_id=target AND authority='participant';
 IF COALESCE(expected,0)<>_revision THEN RAISE EXCEPTION 'INQUIRY_CONFLICT'; END IF;
 INSERT INTO private.inquiry_restrictions(room_id,sender_id,actor_id,authority,active,reason) VALUES(_room_id,target,actor,'participant',_restricted,btrim(_reason))
 ON CONFLICT(room_id,sender_id,authority) DO UPDATE SET active=excluded.active,reason=excluded.reason,actor_id=actor,revision=inquiry_restrictions.revision+1,updated_at=clock_timestamp()
 WHERE inquiry_restrictions.room_id=_room_id AND inquiry_restrictions.sender_id=target AND inquiry_restrictions.authority='participant';
 INSERT INTO private.inquiry_moderation_audit(room_id,actor_id,action,reason) VALUES(_room_id,actor,CASE WHEN _restricted THEN 'peer_restricted' ELSE 'peer_unrestricted' END,btrim(_reason));
 INSERT INTO public.inquiry_events(room_id,message_seq,kind) VALUES(_room_id,seq,'restriction');
 RETURN jsonb_build_object('actorId',actor,'revision',COALESCE(expected,0)+1);
END $$;
CREATE FUNCTION public.get_inquiry_peer_restriction(_room_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE actor uuid:=auth.uid(); result jsonb;
BEGIN
 IF NOT private.inquiry_participant(_room_id) THEN RAISE EXCEPTION 'INQUIRY_FORBIDDEN'; END IF;
 SELECT jsonb_build_object('actorId',actor,'restricted',active,'reason',reason,'revision',revision) INTO result FROM private.inquiry_restrictions WHERE room_id=_room_id AND actor_id=actor AND authority='participant';
 RETURN COALESCE(result,jsonb_build_object('actorId',actor,'restricted',false,'reason','','revision',0));
END $$;
CREATE FUNCTION public.report_inquiry_message(_room_id uuid,_message_seq bigint,_reason text,_detail text DEFAULT '') RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE actor uuid:=auth.uid(); report uuid;
BEGIN
 IF NOT private.inquiry_participant(_room_id) OR NOT EXISTS(SELECT 1 FROM private.inquiry_messages WHERE room_id=_room_id AND seq=_message_seq AND sender_id<>actor) THEN RAISE EXCEPTION 'INQUIRY_FORBIDDEN'; END IF;
 IF _reason IS NULL OR _reason NOT IN ('harassment','privacy','spam','other') OR _detail IS NULL OR char_length(btrim(_detail))>500 THEN RAISE EXCEPTION 'INQUIRY_INVALID'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('inquiry-actor:'||actor::text,0));
 SELECT id INTO report FROM private.inquiry_reports WHERE room_id=_room_id AND message_seq=_message_seq AND reporter_id=actor;
 IF report IS NULL THEN
  IF (SELECT count(*) FROM private.inquiry_reports WHERE reporter_id=actor AND created_at>now()-interval '1 hour')>=10 THEN RAISE EXCEPTION 'INQUIRY_RATE_LIMIT'; END IF;
  INSERT INTO private.inquiry_reports(room_id,message_seq,reporter_id,reason,detail) VALUES(_room_id,_message_seq,actor,_reason,btrim(_detail)) RETURNING id INTO report;
 END IF;
 RETURN jsonb_build_object('actorId',actor,'reportId',report);
END $$;
CREATE FUNCTION public.list_inquiry_reports(_status text DEFAULT 'open',_page integer DEFAULT 1) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE result jsonb;
BEGIN
 IF auth.uid() IS NULL OR NOT COALESCE(private.has_role(auth.uid(),'admin'),false) THEN RAISE EXCEPTION 'INQUIRY_ADMIN_REQUIRED'; END IF;
 IF _status IS NULL OR _status NOT IN ('all','open','reviewed','dismissed') OR _page IS NULL OR _page NOT BETWEEN 1 AND 1000 THEN RAISE EXCEPTION 'INQUIRY_INVALID'; END IF;
 WITH reports AS(SELECT r.*,row_number() OVER(ORDER BY r.created_at DESC,r.id) pos FROM private.inquiry_reports r WHERE _status='all' OR r.status=_status)
 SELECT jsonb_build_object('actorId',auth.uid(),'items',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',id,'roomId',room_id,'messageSeq',message_seq,'reason',reason,'detail',detail,'status',status,'revision',revision,'createdAt',created_at) ORDER BY pos) FROM reports WHERE pos>(_page-1)*20 AND pos<=_page*20),'[]'),
 'total',(SELECT count(*) FROM reports),'page',_page,'size',20) INTO result;
 RETURN result;
END $$;
CREATE FUNCTION public.get_inquiry_report(_report_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE result jsonb;
BEGIN
 IF auth.uid() IS NULL OR NOT COALESCE(private.has_role(auth.uid(),'admin'),false) THEN RAISE EXCEPTION 'INQUIRY_ADMIN_REQUIRED'; END IF;
 SELECT jsonb_build_object('actorId',auth.uid(),'id',r.id,'roomId',r.room_id,'messageSeq',r.message_seq,'reason',r.reason,'detail',r.detail,'status',r.status,'revision',r.revision,'createdAt',r.created_at,
 'message',m.body,'messageAt',m.created_at,'adminRestricted',COALESCE(q.active,false),'restrictionRevision',COALESCE(q.revision,0)) INTO result
 FROM private.inquiry_reports r JOIN private.inquiry_messages m ON m.room_id=r.room_id AND m.seq=r.message_seq
 LEFT JOIN private.inquiry_restrictions q ON q.room_id=r.room_id AND q.sender_id=m.sender_id AND q.authority='admin' WHERE r.id=_report_id;
 IF result IS NULL THEN RAISE EXCEPTION 'INQUIRY_UNAVAILABLE'; END IF; RETURN result;
END $$;
CREATE FUNCTION public.review_inquiry_report(_report_id uuid,_status text,_revision integer,_restrict_sender boolean,_restriction_revision integer,_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE report private.inquiry_reports%ROWTYPE; sender uuid; expected integer; seq bigint;
BEGIN
 IF auth.uid() IS NULL OR NOT COALESCE(private.has_role(auth.uid(),'admin'),false) THEN RAISE EXCEPTION 'INQUIRY_ADMIN_REQUIRED'; END IF;
 IF _status IS NULL OR _status NOT IN ('open','reviewed','dismissed') OR _restrict_sender IS NULL OR _revision IS NULL OR _restriction_revision IS NULL OR _reason IS NULL
 OR char_length(btrim(_reason)) NOT BETWEEN 1 AND 500 OR _reason !~ '[^[:space:]]' THEN RAISE EXCEPTION 'INQUIRY_INVALID'; END IF;
 SELECT * INTO report FROM private.inquiry_reports WHERE id=_report_id FOR UPDATE;
 IF report.id IS NULL OR report.revision<>_revision THEN RAISE EXCEPTION 'INQUIRY_CONFLICT'; END IF;
 SELECT m.sender_id INTO sender FROM private.inquiry_messages m WHERE m.room_id=report.room_id AND m.seq=report.message_seq;
 SELECT last_seq INTO seq FROM private.inquiry_rooms WHERE id=report.room_id FOR UPDATE;
 SELECT revision INTO expected FROM private.inquiry_restrictions WHERE room_id=report.room_id AND sender_id=sender AND authority='admin';
 IF COALESCE(expected,0)<>_restriction_revision THEN RAISE EXCEPTION 'INQUIRY_CONFLICT'; END IF;
 INSERT INTO private.inquiry_restrictions(room_id,sender_id,actor_id,authority,active,reason) VALUES(report.room_id,sender,auth.uid(),'admin',_restrict_sender,btrim(_reason))
 ON CONFLICT(room_id,sender_id,authority) DO UPDATE SET active=excluded.active,reason=excluded.reason,actor_id=excluded.actor_id,revision=inquiry_restrictions.revision+1,updated_at=clock_timestamp()
 WHERE inquiry_restrictions.room_id=report.room_id AND inquiry_restrictions.sender_id=sender AND inquiry_restrictions.authority='admin';
 UPDATE private.inquiry_reports SET status=_status,revision=revision+1,updated_at=clock_timestamp() WHERE id=_report_id;
 INSERT INTO private.inquiry_moderation_audit(room_id,actor_id,action,reason) VALUES(report.room_id,auth.uid(),'report_'||_status||CASE WHEN _restrict_sender THEN '_restrict' ELSE '_release' END,btrim(_reason));
 INSERT INTO public.inquiry_events(room_id,message_seq,kind) VALUES(report.room_id,seq,'restriction');
 RETURN public.get_inquiry_report(_report_id);
END $$;
REVOKE ALL ON FUNCTION private.inquiry_room_json(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.open_inquiry_room(uuid,uuid),public.list_inquiry_rooms(text,integer),public.get_inquiry_messages(uuid,bigint,bigint),
 public.send_inquiry_message(uuid,text,uuid),public.mark_inquiry_read(uuid,bigint),public.restrict_inquiry_peer(uuid,boolean,text,integer),
 public.get_inquiry_peer_restriction(uuid),public.report_inquiry_message(uuid,bigint,text,text),public.list_inquiry_reports(text,integer),
 public.get_inquiry_report(uuid),public.review_inquiry_report(uuid,text,integer,boolean,integer,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.open_inquiry_room(uuid,uuid),public.list_inquiry_rooms(text,integer),public.get_inquiry_messages(uuid,bigint,bigint),
 public.send_inquiry_message(uuid,text,uuid),public.mark_inquiry_read(uuid,bigint),public.restrict_inquiry_peer(uuid,boolean,text,integer),
 public.get_inquiry_peer_restriction(uuid),public.report_inquiry_message(uuid,bigint,text,text),public.list_inquiry_reports(text,integer),
 public.get_inquiry_report(uuid),public.review_inquiry_report(uuid,text,integer,boolean,integer,text) TO authenticated;
COMMIT;
