-- Customer inquiry overview. Never creates a conversation or marks a message read.
BEGIN;
CREATE FUNCTION public.teacher_inbox_overview(_counselor_id uuid, _booking_ids uuid[] DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE actor uuid := auth.uid(); result jsonb;
BEGIN
  IF actor IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.tarotists WHERE id = _counselor_id AND user_id = actor
  ) THEN RAISE EXCEPTION 'INQUIRY_FORBIDDEN'; END IF;
  IF _booking_ids IS NULL OR cardinality(_booking_ids) > 1000
    THEN RAISE EXCEPTION 'INQUIRY_INVALID'; END IF;

  -- Bind the active account both to current ownership and to actual membership.
  -- A transferred profile does not transfer the old owner's conversations.
  WITH rooms AS MATERIALIZED (
    SELECT r.id, r.customer_id, r.updated_at,
      (SELECT count(*) FROM private.inquiry_messages m
        WHERE m.room_id = r.id AND m.sender_id = r.customer_id
        AND m.seq > coalesce(s.read_seq, 0)) AS unread
    FROM private.inquiry_rooms r
    LEFT JOIN private.inquiry_member_state s ON s.room_id = r.id AND s.user_id = actor
    WHERE r.counselor_id = _counselor_id AND r.counselor_user_id = actor
  ), recent AS (
    SELECT * FROM rooms ORDER BY (unread > 0) DESC, updated_at DESC, id LIMIT 5
  )
  SELECT jsonb_build_object(
    'actorId', actor, 'counselorId', _counselor_id,
    'unread', coalesce((SELECT sum(unread) FROM rooms), 0),
    'recent', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'roomId', r.id, 'unread', r.unread, 'updatedAt', r.updated_at,
        'name', coalesce(nullif(left(p.nickname, 80), ''), nullif(left(p.display_name, 80), ''), '고객')
      ) ORDER BY (r.unread > 0) DESC, r.updated_at DESC, r.id)
      FROM recent r LEFT JOIN public.profiles p ON p.user_id = r.customer_id
    ), '[]'::jsonb),
    'startable', coalesce((
      SELECT jsonb_agg(b.id) FROM public.bookings b
      JOIN public.tarotists t ON t.id=b.tarotist_id AND t.user_id=actor AND t.is_active
      WHERE b.id=ANY(_booking_ids) AND b.tarotist_id=_counselor_id AND b.user_id<>actor
        AND b.payment_environment='live' AND b.payment_status<>'refunded'
        AND b.status IN ('pending_payment','confirmed','completed')
        AND NOT EXISTS (SELECT 1 FROM public.tarotist_customer_blocks k
          WHERE k.tarotist_id=t.id AND k.customer_id=b.user_id AND k.is_active)
        AND NOT EXISTS (SELECT 1 FROM private.inquiry_rooms old
          WHERE old.counselor_id=t.id AND old.customer_id=b.user_id)
        AND NOT EXISTS (SELECT 1 FROM private.consult_sessions s WHERE s.booking_id=b.id
          AND (s.teacher,s.customer,s.counselor) IS DISTINCT FROM (actor,b.user_id,t.id))
        AND (NOT b.is_instant OR EXISTS (SELECT 1 FROM private.instant_requests req WHERE req.booking=b.id
          AND req.owner_id=actor AND req.customer=b.user_id AND req.counselor=t.id))
    ), '[]'::jsonb),
    'linked', coalesce((
      SELECT jsonb_agg(jsonb_build_object('bookingId', b.id, 'roomId', r.id))
      FROM public.bookings b JOIN rooms r ON r.customer_id = b.user_id
      WHERE b.id = ANY(_booking_ids) AND b.tarotist_id = _counselor_id
    ), '[]'::jsonb)
  ) INTO result;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.teacher_inbox_overview(uuid,uuid[]) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.teacher_inbox_overview(uuid,uuid[]) TO authenticated;
-- Open only the ordinary inquiry attached to an existing assignment. The
-- booking determines both participants. No message or paid session is created.
CREATE FUNCTION public.teacher_open_booking_inquiry(_actor uuid, _booking_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  actor uuid:=auth.uid();
  owner_profile uuid;
  customer uuid;
  room private.inquiry_rooms%ROWTYPE;
BEGIN
  IF actor IS NULL OR actor IS DISTINCT FROM _actor THEN
    RAISE EXCEPTION 'INQUIRY_FORBIDDEN' USING ERRCODE='42501';
  END IF;
  SELECT b.tarotist_id,b.user_id INTO owner_profile,customer
  FROM public.bookings b JOIN public.tarotists t ON t.id=b.tarotist_id
  WHERE b.id=_booking_id AND t.user_id=actor AND t.is_active AND b.user_id<>actor
    AND b.payment_environment='live' AND b.payment_status<>'refunded'
    AND b.status IN ('pending_payment','confirmed','completed')
    AND NOT EXISTS (SELECT 1 FROM private.consult_sessions s WHERE s.booking_id=b.id
      AND (s.teacher,s.customer,s.counselor) IS DISTINCT FROM (actor,b.user_id,t.id))
    AND (NOT b.is_instant OR EXISTS (SELECT 1 FROM private.instant_requests req WHERE req.booking=b.id
      AND req.owner_id=actor AND req.customer=b.user_id AND req.counselor=t.id))
  FOR UPDATE OF b FOR SHARE OF t;
  IF NOT FOUND THEN RAISE EXCEPTION 'INQUIRY_FORBIDDEN' USING ERRCODE='42501'; END IF;
  -- Same creation lock as open_inquiry_room on the customer side.
  PERFORM pg_advisory_xact_lock(hashtextextended('inquiry-actor:'||customer::text,0));
  IF EXISTS (SELECT 1 FROM public.tarotist_customer_blocks k
    WHERE k.tarotist_id=owner_profile AND k.customer_id=customer AND k.is_active)
  THEN RAISE EXCEPTION 'INQUIRY_BOOKING_RESTRICTED'; END IF;
  SELECT r.* INTO room FROM private.inquiry_rooms r
    WHERE r.customer_id=customer AND r.counselor_id=owner_profile FOR UPDATE;
  IF room.id IS NULL THEN
    INSERT INTO private.inquiry_rooms(customer_id,counselor_id,counselor_user_id)
      VALUES(customer,owner_profile,actor) RETURNING * INTO room;
    INSERT INTO private.inquiry_member_state(room_id,user_id) VALUES(room.id,actor),(room.id,customer);
  ELSIF room.counselor_user_id IS DISTINCT FROM actor THEN
    RAISE EXCEPTION 'INQUIRY_COUNSELOR_CHANGED';
  ELSIF EXISTS (SELECT 1 FROM private.inquiry_restrictions WHERE room_id=room.id AND active) THEN
    RAISE EXCEPTION 'INQUIRY_SEND_RESTRICTED';
  END IF;
  INSERT INTO private.inquiry_room_bookings(room_id,booking_id)
    VALUES(room.id,_booking_id) ON CONFLICT DO NOTHING;
  IF FOUND THEN
    INSERT INTO public.inquiry_events(room_id,message_seq,kind) VALUES(room.id,room.last_seq,'booking');
  END IF;
  RETURN jsonb_build_object('actorId',actor,'bookingId',_booking_id,'roomId',room.id);
END $$;
REVOKE ALL ON FUNCTION public.teacher_open_booking_inquiry(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.teacher_open_booking_inquiry(uuid,uuid) TO authenticated;
COMMIT;
