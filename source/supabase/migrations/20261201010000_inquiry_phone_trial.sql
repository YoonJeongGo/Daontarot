-- Synthetic provider for explicitly enrolled inquiry participants. This migration enrolls nobody.
-- It records an intention and its withdrawal; it has no dialer, phone number or billing fields.
BEGIN;

CREATE TABLE private.inquiry_phone_trials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id uuid NOT NULL REFERENCES private.inquiry_rooms(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL REFERENCES auth.users(id),
  counselor_user_id uuid NOT NULL REFERENCES auth.users(id),
  provider text NOT NULL CHECK (provider = 'synthetic'),
  enabled boolean NOT NULL DEFAULT false,
  UNIQUE (room_id, customer_id, counselor_user_id),
  CHECK (customer_id <> counselor_user_id)
);

CREATE TABLE private.inquiry_phone_requests (
  id uuid PRIMARY KEY,
  trial_id uuid NOT NULL REFERENCES private.inquiry_phone_trials(id) ON DELETE CASCADE,
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  withdrawn_at timestamptz,
  withdrawn_by uuid REFERENCES auth.users(id),
  CHECK ((withdrawn_at IS NULL) = (withdrawn_by IS NULL))
);
CREATE UNIQUE INDEX inquiry_phone_one_pending ON private.inquiry_phone_requests(trial_id)
  WHERE withdrawn_at IS NULL;
CREATE INDEX inquiry_phone_recent ON private.inquiry_phone_requests(trial_id, requested_at DESC, id DESC);
ALTER TABLE private.inquiry_phone_trials ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.inquiry_phone_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.inquiry_phone_trials, private.inquiry_phone_requests FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.inquiry_phone_trial(_room_id uuid, _expected_actor_id uuid, _action text, _request_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  actor uuid := auth.uid();
  assigned uuid;
  room private.inquiry_rooms;
  trial private.inquiry_phone_trials;
  req private.inquiry_phone_requests;
BEGIN
  IF actor IS NULL OR actor IS DISTINCT FROM _expected_actor_id OR NOT private.inquiry_participant(_room_id) THEN
    RAISE EXCEPTION 'INQUIRY_FORBIDDEN';
  END IF;
  IF _action IS NULL OR _action NOT IN ('read', 'request', 'withdraw') OR (_action <> 'read' AND _request_id IS NULL) THEN
    RAISE EXCEPTION 'INQUIRY_INVALID';
  END IF;

  -- Hold the counselor assignment and room in the same order as inquiry purpose updates.
  SELECT t.user_id INTO assigned FROM public.tarotists t JOIN private.inquiry_rooms r ON r.counselor_id=t.id
    WHERE r.id=_room_id FOR SHARE OF t;
  SELECT * INTO room FROM private.inquiry_rooms WHERE id=_room_id AND actor IN (customer_id,counselor_user_id) FOR SHARE;
  IF NOT FOUND OR assigned IS DISTINCT FROM room.counselor_user_id THEN RAISE EXCEPTION 'INQUIRY_FORBIDDEN'; END IF;
  SELECT * INTO trial FROM private.inquiry_phone_trials
    WHERE room_id=room.id AND customer_id=room.customer_id AND counselor_user_id=assigned AND enabled
    FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PHONE_TRIAL_DISABLED'; END IF;

  SELECT * INTO req FROM private.inquiry_phone_requests
    WHERE trial_id=trial.id AND (_request_id IS NULL OR id=_request_id)
    ORDER BY requested_at DESC, id DESC LIMIT 1;
  IF _action='request' THEN
    IF actor<>room.customer_id THEN RAISE EXCEPTION 'INQUIRY_FORBIDDEN'; END IF;
    -- A retry returns the durable current outcome even after withdrawal or a later restriction.
    IF req.id IS NULL THEN
      IF EXISTS (SELECT 1 FROM private.inquiry_restrictions WHERE room_id=room.id AND active) THEN
        RAISE EXCEPTION 'INQUIRY_SEND_RESTRICTED';
      END IF;
      IF EXISTS (SELECT 1 FROM private.inquiry_phone_requests WHERE trial_id=trial.id AND withdrawn_at IS NULL) THEN
        RAISE EXCEPTION 'PHONE_TRIAL_PENDING';
      END IF;
      INSERT INTO private.inquiry_phone_requests(id,trial_id) VALUES (_request_id,trial.id)
        ON CONFLICT (id) DO NOTHING RETURNING * INTO req;
      IF NOT FOUND THEN RAISE EXCEPTION 'SUPPORT_REQUEST_CONFLICT'; END IF;
    END IF;
  ELSIF _action='withdraw' THEN
    IF req.id IS NULL THEN RAISE EXCEPTION 'INQUIRY_FORBIDDEN'; END IF;
    IF req.withdrawn_at IS NULL THEN
      UPDATE private.inquiry_phone_requests SET withdrawn_at=clock_timestamp(), withdrawn_by=actor
        WHERE id=req.id RETURNING * INTO req;
    END IF;
  END IF;

  RETURN jsonb_build_object('actorId',actor,'roomId',room.id,'provider',trial.provider,'request',
    CASE WHEN req.id IS NOT NULL THEN jsonb_build_object('id',req.id,
      'status',CASE WHEN req.withdrawn_at IS NULL THEN 'requested' ELSE 'withdrawn' END,
      'requestedAt',req.requested_at,'withdrawnAt',req.withdrawn_at) END);
END $$;
REVOKE ALL ON FUNCTION public.inquiry_phone_trial(uuid,uuid,text,uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.inquiry_phone_trial(uuid,uuid,text,uuid) TO authenticated;

-- This field is present only on the authenticated room projection.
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
 'phoneTrialEnabled',t.user_id IS NOT DISTINCT FROM r.counselor_user_id AND EXISTS (
   SELECT 1 FROM private.inquiry_phone_trials e WHERE e.room_id=r.id AND e.enabled AND e.customer_id=r.customer_id AND e.counselor_user_id=r.counselor_user_id),
 'serviceQuotesEnabled',(_actor=r.customer_id OR t.user_id=_actor) AND EXISTS(SELECT 1 FROM private.inquiry_quote_rooms e WHERE e.room_id=r.id))
 FROM private.inquiry_rooms r JOIN public.tarotists t ON t.id=r.counselor_id LEFT JOIN public.profiles p ON p.user_id=r.customer_id
 LEFT JOIN private.inquiry_member_state s ON s.room_id=r.id AND s.user_id=_actor
 LEFT JOIN private.inquiry_member_state peer ON peer.room_id=r.id AND peer.user_id=CASE WHEN r.customer_id=_actor THEN r.counselor_user_id ELSE r.customer_id END
 WHERE r.id=_room_id AND _actor=auth.uid() AND _actor IN(r.customer_id,r.counselor_user_id)
$$;
COMMIT;
