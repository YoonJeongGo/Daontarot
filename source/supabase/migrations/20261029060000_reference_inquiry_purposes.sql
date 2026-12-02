-- Customer-selected inquiry purpose, separate from offered consultation methods.
-- No existing room is backfilled with an invented intent; old messages are unchanged.
BEGIN;
CREATE TABLE private.inquiry_purposes(
 room_id uuid PRIMARY KEY REFERENCES private.inquiry_rooms(id),
 kind text NOT NULL CHECK(kind IN('booking_availability','booking_change','usage','phone_availability','visit_availability','other')),
 booking_id uuid,revision integer NOT NULL CHECK(revision>0),
 updated_by uuid NOT NULL REFERENCES auth.users(id),updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE private.inquiry_purpose_audit(
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,room_id uuid NOT NULL REFERENCES private.inquiry_rooms(id),
 actor_id uuid NOT NULL REFERENCES auth.users(id),kind text NOT NULL,
 booking_id uuid,revision integer NOT NULL CHECK(revision>0),created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(room_id,revision),CHECK(kind IN('booking_availability','booking_change','usage','phone_availability','visit_availability','other'))
);
CREATE INDEX inquiry_purpose_actor_time ON private.inquiry_purpose_audit(actor_id,created_at);
ALTER TABLE private.inquiry_purposes ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.inquiry_purpose_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.inquiry_purposes,private.inquiry_purpose_audit FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON SEQUENCE private.inquiry_purpose_audit_id_seq FROM PUBLIC,anon,authenticated,service_role;
-- Booking IDs are validated when selected and redacted on every read. Keeping a
-- private audit reference neither grants future booking access nor prevents deletion.
CREATE FUNCTION private.inquiry_purpose_json(_room_id uuid,_actor uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
 SELECT jsonb_build_object('kind',p.kind,'bookingId',CASE WHEN EXISTS(SELECT 1 FROM private.inquiry_visible_bookings(r.id,_actor)b WHERE b.id=p.booking_id) THEN p.booking_id END,
  'revision',p.revision,'updatedAt',p.updated_at)
 FROM private.inquiry_purposes p JOIN private.inquiry_rooms r ON r.id=p.room_id
 WHERE p.room_id=_room_id AND _actor=auth.uid() AND _actor IN(r.customer_id,r.counselor_user_id)
$$;
REVOKE ALL ON FUNCTION private.inquiry_purpose_json(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION private.inquiry_room_json(_room_id uuid,_actor uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
 SELECT jsonb_build_object('id',r.id,'counselorId',r.counselor_id,'peerLabel',
 CASE WHEN r.customer_id=_actor THEN t.name ELSE COALESCE(NULLIF(left(p.nickname,80),''),NULLIF(left(p.display_name,80),''),'고객') END,
 'amCustomer',r.customer_id=_actor,'lastSeq',r.last_seq,'updatedAt',r.updated_at,
 'lastMessagePreview',(SELECT left(m.body,100) FROM private.inquiry_messages m WHERE m.room_id=r.id ORDER BY m.seq DESC LIMIT 1),
 'readSeq',COALESCE(s.read_seq,0),'peerReadSeq',COALESCE(peer.read_seq,0),
 'unreadCount',(SELECT count(*) FROM private.inquiry_messages m WHERE m.room_id=r.id AND m.sender_id<>_actor AND m.seq>COALESCE(s.read_seq,0)),
 'canSend',COALESCE(t.user_id=r.counselor_user_id,false) AND NOT EXISTS(SELECT 1 FROM private.inquiry_restrictions q WHERE q.room_id=r.id AND q.sender_id=_actor AND q.active),
 'peerRestrictedByMe',EXISTS(SELECT 1 FROM private.inquiry_restrictions q WHERE q.room_id=r.id AND q.actor_id=_actor AND q.authority='participant' AND q.active),
 'bookingIds',COALESCE((SELECT jsonb_agg(b.id ORDER BY b.id) FROM private.inquiry_visible_bookings(r.id,_actor) b),'[]'),
 'purpose',private.inquiry_purpose_json(r.id,_actor))
 FROM private.inquiry_rooms r JOIN public.tarotists t ON t.id=r.counselor_id LEFT JOIN public.profiles p ON p.user_id=r.customer_id
 LEFT JOIN private.inquiry_member_state s ON s.room_id=r.id AND s.user_id=_actor
 LEFT JOIN private.inquiry_member_state peer ON peer.room_id=r.id AND peer.user_id=CASE WHEN r.customer_id=_actor THEN r.counselor_user_id ELSE r.customer_id END
 WHERE r.id=_room_id AND _actor=auth.uid() AND _actor IN(r.customer_id,r.counselor_user_id)
$$;
REVOKE ALL ON FUNCTION private.inquiry_room_json(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
ALTER TABLE public.inquiry_events DROP CONSTRAINT inquiry_events_kind_check;
ALTER TABLE public.inquiry_events ADD CONSTRAINT inquiry_events_kind_check CHECK(kind IN('message','read','restriction','booking','purpose'));

CREATE FUNCTION public.open_inquiry_room_with_purpose(_counselor_id uuid,_purpose text,_booking_id uuid,_request_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE actor uuid:=auth.uid();payload jsonb:=jsonb_build_array(_counselor_id,_purpose,_booking_id);cached jsonb;roomid uuid;existed boolean;opened jsonb;created boolean;
BEGIN
 IF actor IS NULL THEN RAISE EXCEPTION 'INQUIRY_AUTH_REQUIRED';END IF;
 IF _counselor_id IS NULL OR _purpose IS NULL OR _purpose NOT IN('booking_availability','booking_change','usage','phone_availability','visit_availability','other') OR _request_id IS NULL THEN RAISE EXCEPTION 'INQUIRY_INVALID';END IF;
 cached:=private.support_cached_request(_request_id,'inquiry_open_purpose',payload);
 IF cached IS NOT NULL THEN
  roomid:=(cached->>'roomId')::uuid;
  IF NOT EXISTS(SELECT 1 FROM private.inquiry_rooms WHERE id=roomid AND customer_id=actor) THEN RAISE EXCEPTION 'INQUIRY_FORBIDDEN';END IF;
  RETURN jsonb_build_object('actorId',actor,'room',private.inquiry_room_json(roomid,actor),'purpose',private.inquiry_purpose_json(roomid,actor),'created',(cached->>'created')::boolean,'replayed',true);
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('inquiry-actor:'||actor::text,0));
 -- Serialize counselor relinking before creating a new purpose for that pair.
 PERFORM 1 FROM public.tarotists WHERE id=_counselor_id FOR SHARE;
 SELECT EXISTS(SELECT 1 FROM private.inquiry_rooms WHERE customer_id=actor AND counselor_id=_counselor_id) INTO existed;
 -- Existing opening/booking-validation/rate/relink restrictions remain authoritative.
 opened:=public.open_inquiry_room(_counselor_id,_booking_id);
 roomid:=(opened->'room'->>'id')::uuid;created:=NOT existed;
 IF created THEN
  INSERT INTO private.inquiry_purposes(room_id,kind,booking_id,revision,updated_by) VALUES(roomid,_purpose,_booking_id,1,actor);
  INSERT INTO private.inquiry_purpose_audit(room_id,actor_id,kind,booking_id,revision) VALUES(roomid,actor,_purpose,_booking_id,1);
  INSERT INTO public.inquiry_events(room_id,message_seq,kind) SELECT id,last_seq,'purpose' FROM private.inquiry_rooms WHERE id=roomid;
 END IF;
 -- Only non-sensitive stable identifiers are cached; never replay an old room view.
 PERFORM private.support_finish_request(_request_id,'inquiry_open_purpose',payload,jsonb_build_object('roomId',roomid,'created',created));
 RETURN jsonb_build_object('actorId',actor,'room',private.inquiry_room_json(roomid,actor),'purpose',private.inquiry_purpose_json(roomid,actor),'created',created,'replayed',false);
END $$;

CREATE FUNCTION public.update_inquiry_purpose(_room_id uuid,_purpose text,_booking_id uuid,_expected_revision integer,_request_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE actor uuid:=auth.uid();r private.inquiry_rooms;p private.inquiry_purposes;current_counselor uuid;
 payload jsonb:=jsonb_build_array(_room_id,_purpose,_booking_id,_expected_revision);cached jsonb;revision integer;
BEGIN
 IF actor IS NULL THEN RAISE EXCEPTION 'INQUIRY_AUTH_REQUIRED';END IF;
 IF _room_id IS NULL OR _purpose IS NULL OR _purpose NOT IN('booking_availability','booking_change','usage','phone_availability','visit_availability','other')
 OR _expected_revision IS NULL OR _expected_revision<0 OR _request_id IS NULL THEN RAISE EXCEPTION 'INQUIRY_INVALID';END IF;
 IF NOT EXISTS(SELECT 1 FROM private.inquiry_rooms WHERE id=_room_id AND customer_id=actor) THEN RAISE EXCEPTION 'INQUIRY_FORBIDDEN';END IF;
 cached:=private.support_cached_request(_request_id,'inquiry_update_purpose',payload);
 IF cached IS NOT NULL THEN
  RETURN jsonb_build_object('actorId',actor,'room',private.inquiry_room_json(_room_id,actor),'purpose',private.inquiry_purpose_json(_room_id,actor),'replayed',true);
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('inquiry-actor:'||actor::text,0));
 -- Match relink-trigger lock order: counselor first, then room. A relink cannot
 -- commit between the assignment check and publishing a new customer purpose.
 SELECT t.user_id INTO current_counselor FROM public.tarotists t JOIN private.inquiry_rooms x ON x.counselor_id=t.id
 WHERE x.id=_room_id AND x.customer_id=actor FOR SHARE OF t;
 SELECT * INTO r FROM private.inquiry_rooms WHERE id=_room_id AND customer_id=actor FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'INQUIRY_FORBIDDEN';END IF;
 IF current_counselor IS DISTINCT FROM r.counselor_user_id THEN RAISE EXCEPTION 'INQUIRY_COUNSELOR_CHANGED';END IF;
 IF EXISTS(SELECT 1 FROM private.inquiry_restrictions WHERE room_id=r.id AND sender_id=actor AND active) THEN RAISE EXCEPTION 'INQUIRY_SEND_RESTRICTED';END IF;
 IF _booking_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM private.inquiry_visible_bookings(r.id,actor) WHERE id=_booking_id) THEN RAISE EXCEPTION 'INQUIRY_FORBIDDEN';END IF;
 SELECT * INTO p FROM private.inquiry_purposes WHERE room_id=r.id FOR UPDATE;
 IF COALESCE(p.revision,0)<>_expected_revision THEN RAISE EXCEPTION 'INQUIRY_CONFLICT';END IF;
 revision:=COALESCE(p.revision,0);
 IF p.room_id IS NULL OR (p.kind,p.booking_id) IS DISTINCT FROM (_purpose,_booking_id) THEN
  IF (SELECT count(*) FROM private.inquiry_purpose_audit WHERE actor_id=actor AND created_at>now()-interval '1 minute')>=20
   OR (SELECT count(*) FROM private.inquiry_purpose_audit WHERE actor_id=actor AND created_at>now()-interval '1 hour')>=60 THEN RAISE EXCEPTION 'INQUIRY_RATE_LIMIT';END IF;
  revision:=revision+1;
  INSERT INTO private.inquiry_purposes(room_id,kind,booking_id,revision,updated_by) VALUES(r.id,_purpose,_booking_id,revision,actor)
  ON CONFLICT(room_id) DO UPDATE SET kind=excluded.kind,booking_id=excluded.booking_id,revision=excluded.revision,updated_by=excluded.updated_by,updated_at=clock_timestamp();
  INSERT INTO private.inquiry_purpose_audit(room_id,actor_id,kind,booking_id,revision) VALUES(r.id,actor,_purpose,_booking_id,revision);
  UPDATE private.inquiry_rooms SET updated_at=clock_timestamp() WHERE id=r.id;
  INSERT INTO public.inquiry_events(room_id,message_seq,kind) VALUES(r.id,r.last_seq,'purpose');
 END IF;
 PERFORM private.support_finish_request(_request_id,'inquiry_update_purpose',payload,jsonb_build_object('roomId',r.id,'revision',revision));
 RETURN jsonb_build_object('actorId',actor,'room',private.inquiry_room_json(r.id,actor),'purpose',private.inquiry_purpose_json(r.id,actor),'replayed',false);
END $$;
REVOKE ALL ON FUNCTION public.open_inquiry_room_with_purpose(uuid,text,uuid,uuid),public.update_inquiry_purpose(uuid,text,uuid,integer,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.open_inquiry_room_with_purpose(uuid,text,uuid,uuid),public.update_inquiry_purpose(uuid,text,uuid,integer,uuid) TO authenticated;
COMMIT;
