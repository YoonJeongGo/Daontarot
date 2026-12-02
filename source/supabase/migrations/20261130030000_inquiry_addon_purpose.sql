-- An additional customer-selected purpose. Existing rooms and quote eligibility are preserved.
BEGIN;
ALTER TABLE private.inquiry_purposes DROP CONSTRAINT inquiry_purposes_kind_check;
ALTER TABLE private.inquiry_purposes ADD CONSTRAINT inquiry_purposes_kind_check
  CHECK (kind IN ('booking_availability','booking_change','usage','phone_availability','visit_availability','addon_service','other'));
ALTER TABLE private.inquiry_purpose_audit DROP CONSTRAINT inquiry_purpose_audit_kind_check;
ALTER TABLE private.inquiry_purpose_audit ADD CONSTRAINT inquiry_purpose_audit_kind_check
  CHECK (kind IN ('booking_availability','booking_change','usage','phone_availability','visit_availability','addon_service','other'));

CREATE OR REPLACE FUNCTION public.open_inquiry_room_with_purpose(_counselor_id uuid,_purpose text,_booking_id uuid,_request_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE actor uuid:=auth.uid();payload jsonb:=jsonb_build_array(_counselor_id,_purpose,_booking_id);cached jsonb;roomid uuid;existed boolean;opened jsonb;created boolean;
BEGIN
 IF actor IS NULL THEN RAISE EXCEPTION 'INQUIRY_AUTH_REQUIRED';END IF;
 IF _counselor_id IS NULL OR _purpose IS NULL OR _purpose NOT IN('booking_availability','booking_change','usage','phone_availability','visit_availability','addon_service','other') OR _request_id IS NULL THEN RAISE EXCEPTION 'INQUIRY_INVALID';END IF;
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

CREATE OR REPLACE FUNCTION public.update_inquiry_purpose(_room_id uuid,_purpose text,_booking_id uuid,_expected_revision integer,_request_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE actor uuid:=auth.uid();r private.inquiry_rooms;p private.inquiry_purposes;current_counselor uuid;
 payload jsonb:=jsonb_build_array(_room_id,_purpose,_booking_id,_expected_revision);cached jsonb;revision integer;
BEGIN
 IF actor IS NULL THEN RAISE EXCEPTION 'INQUIRY_AUTH_REQUIRED';END IF;
 IF _room_id IS NULL OR _purpose IS NULL OR _purpose NOT IN('booking_availability','booking_change','usage','phone_availability','visit_availability','addon_service','other')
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
