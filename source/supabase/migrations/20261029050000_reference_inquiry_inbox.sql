-- CM-0207: participant-only inquiry inbox classifications and redacted refresh events.
-- Conversation membership is historical; booking visibility follows current assignment.
-- Earlier migrations and inquiry/member/message content are preserved.
BEGIN;

CREATE FUNCTION private.inquiry_visible_bookings(_room_id uuid,_actor uuid)
RETURNS TABLE(id uuid,status text,scheduled_at timestamptz,updated_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
 SELECT b.id,b.status::text,(b.booking_date+b.booking_time) AT TIME ZONE 'Asia/Seoul',b.updated_at
 FROM private.inquiry_rooms r
 JOIN public.tarotists t ON t.id=r.counselor_id
 JOIN public.bookings b ON b.user_id=r.customer_id AND b.tarotist_id=r.counselor_id
 WHERE r.id=_room_id AND _actor=auth.uid() AND _actor IN(r.customer_id,r.counselor_user_id)
 AND (_actor=b.user_id OR _actor=t.user_id)
$$;
REVOKE ALL ON FUNCTION private.inquiry_visible_bookings(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

-- Existing room/detail callers now receive only currently accessible booking IDs.
-- All matching current bookings participate, including ones created after opening the room.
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
 'bookingIds',COALESCE((SELECT jsonb_agg(b.id ORDER BY b.id) FROM private.inquiry_visible_bookings(r.id,_actor) b),'[]'))
 FROM private.inquiry_rooms r JOIN public.tarotists t ON t.id=r.counselor_id LEFT JOIN public.profiles p ON p.user_id=r.customer_id
 LEFT JOIN private.inquiry_member_state s ON s.room_id=r.id AND s.user_id=_actor
 LEFT JOIN private.inquiry_member_state peer ON peer.room_id=r.id AND peer.user_id=CASE WHEN r.customer_id=_actor THEN r.counselor_user_id ELSE r.customer_id END
 WHERE r.id=_room_id AND _actor=auth.uid() AND _actor IN(r.customer_id,r.counselor_user_id)
$$;
REVOKE ALL ON FUNCTION private.inquiry_room_json(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.list_inquiry_rooms_by_status(_query text DEFAULT '',_status text DEFAULT 'all',_page integer DEFAULT 1)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE actor uuid:=auth.uid();result jsonb;
BEGIN
 IF actor IS NULL THEN RAISE EXCEPTION 'INQUIRY_AUTH_REQUIRED';END IF;
 IF _query IS NULL OR char_length(_query)>80 OR _status IS NULL OR _status NOT IN('all','inquiry','pending','confirmed','completed','cancelled')
 OR _page IS NULL OR _page NOT BETWEEN 1 AND 1000 THEN RAISE EXCEPTION 'INQUIRY_INVALID';END IF;
 WITH rooms AS MATERIALIZED(
  SELECT r.id,private.inquiry_room_json(r.id,actor) room
  FROM private.inquiry_rooms r WHERE actor IN(r.customer_id,r.counselor_user_id)
 ), classified AS MATERIALIZED(
  SELECT r.room || jsonb_build_object(
   'inboxStatus',CASE WHEN representative.id IS NULL THEN 'inquiry' WHEN representative.status='pending_payment' THEN 'pending' ELSE representative.status END,
   'representativeBooking',CASE WHEN representative.id IS NULL THEN NULL ELSE jsonb_build_object('id',representative.id,'status',representative.status,'scheduledAt',representative.scheduled_at) END,
   'updatedAt',greatest((r.room->>'updatedAt')::timestamptz,(SELECT max(b.updated_at) FROM private.inquiry_visible_bookings(r.id,actor) b))) room
  FROM rooms r LEFT JOIN LATERAL(
   SELECT b.id,b.status,b.scheduled_at FROM private.inquiry_visible_bookings(r.id,actor) b
   WHERE b.status IN('confirmed','pending_payment','completed','cancelled')
   ORDER BY CASE b.status WHEN 'confirmed' THEN 1 WHEN 'pending_payment' THEN 2 WHEN 'completed' THEN 3 ELSE 4 END,
    CASE WHEN b.status IN('confirmed','pending_payment') THEN b.scheduled_at END ASC,
    CASE WHEN b.status IN('completed','cancelled') THEN b.scheduled_at END DESC,b.id
   LIMIT 1
  ) representative ON true
 ), searched AS MATERIALIZED(
  SELECT room FROM classified WHERE btrim(_query)='' OR position(lower(btrim(_query)) IN lower(room->>'peerLabel'))>0
 ), filtered AS MATERIALIZED(
  SELECT room FROM searched WHERE _status='all' OR room->>'inboxStatus'=_status
 ), pagination AS(
  SELECT count(*) n,least(_page,greatest(1,((count(*)+19)/20)::integer)) actual_page FROM filtered
 ), ordered AS(
  SELECT room,row_number() OVER(ORDER BY (room->>'updatedAt')::timestamptz DESC,room->>'id') pos FROM filtered
 )
 SELECT jsonb_build_object('actorId',actor,'query',btrim(_query),'status',_status,'page',p.actual_page,'size',20,'total',p.n,
  'items',COALESCE((SELECT jsonb_agg(room ORDER BY pos) FROM ordered WHERE pos>(p.actual_page-1)*20 AND pos<=p.actual_page*20),'[]'),
  'counts',(SELECT jsonb_build_object('all',count(*),'inquiry',count(*) FILTER(WHERE room->>'inboxStatus'='inquiry'),
    'pending',count(*) FILTER(WHERE room->>'inboxStatus'='pending'),'confirmed',count(*) FILTER(WHERE room->>'inboxStatus'='confirmed'),
    'completed',count(*) FILTER(WHERE room->>'inboxStatus'='completed'),'cancelled',count(*) FILTER(WHERE room->>'inboxStatus'='cancelled')) FROM searched))
 INTO result FROM pagination p;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.list_inquiry_rooms_by_status(text,text,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.list_inquiry_rooms_by_status(text,text,integer) TO authenticated;

-- Prior counselors retain historical messages but cannot observe new booking activity.
CREATE FUNCTION private.inquiry_booking_observer(_room_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
 SELECT auth.uid() IS NOT NULL AND EXISTS(
  SELECT 1 FROM private.inquiry_rooms r JOIN public.tarotists t ON t.id=r.counselor_id
  WHERE r.id=_room_id AND (auth.uid()=r.customer_id OR (auth.uid()=r.counselor_user_id AND auth.uid()=t.user_id)))
$$;
REVOKE ALL ON FUNCTION private.inquiry_booking_observer(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.inquiry_booking_observer(uuid) TO authenticated;
ALTER POLICY inquiry_events_participant ON public.inquiry_events TO authenticated
 USING(private.inquiry_participant(room_id) AND (kind<>'booking' OR private.inquiry_booking_observer(room_id)));

CREATE FUNCTION private.inquiry_booking_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
BEGIN
 IF TG_OP='UPDATE' AND (NEW.user_id,NEW.tarotist_id,NEW.status,NEW.booking_date,NEW.booking_time,NEW.duration_min)
  IS NOT DISTINCT FROM (OLD.user_id,OLD.tarotist_id,OLD.status,OLD.booking_date,OLD.booking_time,OLD.duration_min) THEN RETURN NEW;END IF;
 INSERT INTO public.inquiry_events(room_id,message_seq,kind)
 SELECT r.id,r.last_seq,'booking' FROM private.inquiry_rooms r
 WHERE (TG_OP<>'DELETE' AND r.customer_id=NEW.user_id AND r.counselor_id=NEW.tarotist_id)
    OR (TG_OP<>'INSERT' AND r.customer_id=OLD.user_id AND r.counselor_id=OLD.tarotist_id);
 IF TG_OP='DELETE' THEN RETURN OLD;END IF;RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.inquiry_booking_changed() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER inquiry_booking_changed AFTER INSERT OR DELETE OR UPDATE OF user_id,tarotist_id,status,booking_date,booking_time,duration_min ON public.bookings
 FOR EACH ROW EXECUTE FUNCTION private.inquiry_booking_changed();

-- A non-booking invalidation lets former participants discard previously fetched
-- booking metadata after account relinking; it reveals no new booking existence.
CREATE FUNCTION private.inquiry_counselor_access_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
BEGIN
 IF NEW.user_id IS DISTINCT FROM OLD.user_id THEN
  INSERT INTO public.inquiry_events(room_id,message_seq,kind)
  SELECT id,last_seq,'restriction' FROM private.inquiry_rooms WHERE counselor_id=NEW.id;
 END IF;RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.inquiry_counselor_access_changed() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER inquiry_counselor_access_changed AFTER UPDATE OF user_id ON public.tarotists
 FOR EACH ROW EXECUTE FUNCTION private.inquiry_counselor_access_changed();
COMMIT;
