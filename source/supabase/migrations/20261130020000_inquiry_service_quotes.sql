-- Non-billing quotations for explicitly enabled local inquiry rooms.
BEGIN;

CREATE TABLE private.inquiry_quote_rooms (
  room_id uuid PRIMARY KEY REFERENCES private.inquiry_rooms(id) ON DELETE CASCADE
);
CREATE TABLE private.inquiry_service_quotes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id uuid NOT NULL REFERENCES private.inquiry_rooms(id),
  offered_by uuid NOT NULL REFERENCES auth.users(id),
  request_id uuid NOT NULL,
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 100),
  scope text NOT NULL CHECK (length(btrim(scope)) BETWEEN 1 AND 1000),
  amount integer NOT NULL CHECK (amount > 0),
  includes_ritual boolean NOT NULL,
  status text NOT NULL DEFAULT 'offered' CHECK (status IN ('offered','accepted','declined','withdrawn')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  decided_by uuid REFERENCES auth.users(id),
  decided_at timestamptz,
  requested_at timestamptz,
  CHECK (requested_at IS NULL OR status='accepted'),
  UNIQUE (offered_by, request_id),
  CHECK ((status='offered' AND decided_by IS NULL AND decided_at IS NULL)
      OR (status<>'offered' AND decided_by IS NOT NULL AND decided_at IS NOT NULL))
);
CREATE INDEX inquiry_service_quotes_room_time ON private.inquiry_service_quotes(room_id,created_at DESC,id DESC);
ALTER TABLE private.inquiry_quote_rooms ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.inquiry_service_quotes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.inquiry_quote_rooms,private.inquiry_service_quotes FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.inquiry_quote_access(_room_id uuid, _write boolean) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=auth.uid(); room private.inquiry_rooms; assigned uuid;
BEGIN
  IF actor IS NULL THEN RAISE EXCEPTION 'INQUIRY_AUTH_REQUIRED'; END IF;
  -- Same lock order as counselor reassignment and purpose updates.
  SELECT t.user_id INTO assigned FROM public.tarotists t JOIN private.inquiry_rooms r ON t.id=r.counselor_id
    WHERE r.id=_room_id AND actor IN (r.customer_id,r.counselor_user_id) FOR SHARE OF t;
  SELECT * INTO room FROM private.inquiry_rooms WHERE id=_room_id AND actor IN(customer_id,counselor_user_id) FOR SHARE;
  IF NOT FOUND OR (actor=room.counselor_user_id AND assigned IS DISTINCT FROM actor) THEN RAISE EXCEPTION 'INQUIRY_FORBIDDEN'; END IF;
  PERFORM 1 FROM private.inquiry_quote_rooms WHERE room_id=_room_id FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'QUOTE_DISABLED'; END IF;
  IF _write THEN
    IF assigned IS DISTINCT FROM room.counselor_user_id THEN RAISE EXCEPTION 'INQUIRY_FORBIDDEN'; END IF;
    IF EXISTS (SELECT 1 FROM private.inquiry_restrictions WHERE room_id=_room_id AND active)
    THEN RAISE EXCEPTION 'INQUIRY_SEND_RESTRICTED'; END IF;
  END IF;
  RETURN actor=room.customer_id;
END $$;
REVOKE ALL ON FUNCTION private.inquiry_quote_access(uuid,boolean) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.inquiry_quote_list(_room_id uuid,_page integer DEFAULT 1) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE result jsonb;
BEGIN
  PERFORM private.inquiry_quote_access(_room_id,false);
  IF _page IS NULL OR _page<1 THEN RAISE EXCEPTION 'INQUIRY_INVALID'; END IF;
  SELECT jsonb_build_object('actorId',auth.uid(),'total',(SELECT count(*) FROM private.inquiry_service_quotes WHERE room_id=_room_id),
    'items',coalesce(jsonb_agg(to_jsonb(s) ORDER BY s."createdAt" DESC,s.id DESC),'[]'::jsonb)) INTO result
  FROM (SELECT id,title,scope,amount,includes_ritual AS "includesRitual",status,created_at AS "createdAt",decided_at AS "decidedAt",requested_at AS "requestedAt"
        FROM private.inquiry_service_quotes WHERE room_id=_room_id ORDER BY created_at DESC,id DESC
        LIMIT 10 OFFSET (10::bigint*(_page-1))) s;
  RETURN result;
END $$;

CREATE FUNCTION public.inquiry_quote_offer(_room_id uuid,_request_id uuid,_title text,_scope text,_amount integer,_includes_ritual boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE q private.inquiry_service_quotes; actor uuid:=auth.uid();
BEGIN
  IF private.inquiry_quote_access(_room_id,true) THEN RAISE EXCEPTION 'INQUIRY_FORBIDDEN'; END IF;
  _title:=btrim(_title); _scope:=btrim(_scope);
  IF _request_id IS NULL OR _title IS NULL OR length(_title) NOT BETWEEN 1 AND 100
    OR _scope IS NULL OR length(_scope) NOT BETWEEN 1 AND 1000 OR _amount IS NULL OR _amount<=0 OR _includes_ritual IS NULL
    THEN RAISE EXCEPTION 'INQUIRY_INVALID'; END IF;
  INSERT INTO private.inquiry_service_quotes(room_id,offered_by,request_id,title,scope,amount,includes_ritual)
    VALUES(_room_id,actor,_request_id,_title,_scope,_amount,_includes_ritual)
    ON CONFLICT(offered_by,request_id) DO NOTHING RETURNING * INTO q;
  IF NOT FOUND THEN
    SELECT * INTO STRICT q FROM private.inquiry_service_quotes WHERE offered_by=actor AND request_id=_request_id;
    IF (q.room_id,q.title,q.scope,q.amount,q.includes_ritual) IS DISTINCT FROM (_room_id,_title,_scope,_amount,_includes_ritual)
    THEN RAISE EXCEPTION 'SUPPORT_REQUEST_CONFLICT'; END IF;
  END IF;
  RETURN jsonb_build_object('actorId',actor,'id',q.id,'status',q.status);
END $$;

CREATE FUNCTION public.inquiry_quote_decide(_room_id uuid,_quote_id uuid,_status text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE customer boolean; q private.inquiry_service_quotes; actor uuid:=auth.uid();
BEGIN
  customer:=private.inquiry_quote_access(_room_id,true);
  IF _status IS NULL OR _status NOT IN ('accepted','declined','withdrawn') THEN RAISE EXCEPTION 'INQUIRY_INVALID'; END IF;
  IF customer=(_status='withdrawn') THEN RAISE EXCEPTION 'INQUIRY_FORBIDDEN'; END IF;
  SELECT * INTO q FROM private.inquiry_service_quotes WHERE id=_quote_id AND room_id=_room_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'INQUIRY_FORBIDDEN'; END IF;
  IF q.status='offered' THEN
    UPDATE private.inquiry_service_quotes SET status=_status,decided_by=actor,decided_at=clock_timestamp() WHERE id=q.id;
  ELSIF q.status<>_status OR q.decided_by<>actor THEN RAISE EXCEPTION 'INQUIRY_CONFLICT';
  END IF;
  RETURN jsonb_build_object('actorId',actor,'id',q.id,'status',_status);
END $$;

-- A timestamp on the accepted quote only. No payment order, message or booking is generated.
CREATE FUNCTION public.inquiry_quote_request(_room_id uuid,_quote_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE q private.inquiry_service_quotes; actor uuid:=auth.uid();
BEGIN
  IF private.inquiry_quote_access(_room_id,true) THEN RAISE EXCEPTION 'INQUIRY_FORBIDDEN'; END IF;
  SELECT * INTO q FROM private.inquiry_service_quotes WHERE id=_quote_id AND room_id=_room_id AND offered_by=actor FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'INQUIRY_FORBIDDEN'; END IF;
  IF q.status<>'accepted' THEN RAISE EXCEPTION 'INQUIRY_CONFLICT'; END IF;
  IF q.requested_at IS NULL THEN
    UPDATE private.inquiry_service_quotes SET requested_at=clock_timestamp() WHERE id=q.id RETURNING requested_at INTO q.requested_at;
  END IF;
  RETURN jsonb_build_object('actorId',actor,'id',q.id,'status',q.status,'requestedAt',q.requested_at);
END $$;
REVOKE ALL ON FUNCTION public.inquiry_quote_request(uuid,uuid),public.inquiry_quote_list(uuid,integer),public.inquiry_quote_offer(uuid,uuid,text,text,integer,boolean),
  public.inquiry_quote_decide(uuid,uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.inquiry_quote_request(uuid,uuid),public.inquiry_quote_list(uuid,integer),public.inquiry_quote_offer(uuid,uuid,text,text,integer,boolean),
  public.inquiry_quote_decide(uuid,uuid,text) TO authenticated;

-- Preserve every previous room field. No room is enabled by this migration.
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
 'purpose',private.inquiry_purpose_json(r.id,_actor),
 'serviceQuotesEnabled',(_actor=r.customer_id OR t.user_id=_actor) AND EXISTS(SELECT 1 FROM private.inquiry_quote_rooms e WHERE e.room_id=r.id))
 FROM private.inquiry_rooms r JOIN public.tarotists t ON t.id=r.counselor_id LEFT JOIN public.profiles p ON p.user_id=r.customer_id
 LEFT JOIN private.inquiry_member_state s ON s.room_id=r.id AND s.user_id=_actor
 LEFT JOIN private.inquiry_member_state peer ON peer.room_id=r.id AND peer.user_id=CASE WHEN r.customer_id=_actor THEN r.counselor_user_id ELSE r.customer_id END
 WHERE r.id=_room_id AND _actor=auth.uid() AND _actor IN(r.customer_id,r.counselor_user_id)
$$;
COMMIT;
