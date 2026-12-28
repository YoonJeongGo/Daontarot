-- Warnings and temporary suspension of *new instant intake* only. A profile
-- that changes hands must never expose the previous owner's notices.
BEGIN;

CREATE TABLE private.teacher_discipline_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  counselor uuid NOT NULL REFERENCES public.tarotists(id),
  owner_id uuid NOT NULL REFERENCES auth.users(id),
  actor_id uuid NOT NULL REFERENCES auth.users(id),
  CHECK (actor_id <> owner_id),
  revision integer NOT NULL CHECK (revision > 0),
  action text NOT NULL CHECK (action IN ('warn', 'suspend', 'lift')),
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 5 AND 300 AND reason ~ '[^[:space:]]'),
  created_at timestamptz NOT NULL,
  days integer,
  until_at timestamptz,
  nonce uuid NOT NULL,
  UNIQUE (counselor, owner_id, revision),
  UNIQUE (actor_id, nonce),
  CHECK (CASE WHEN action = 'suspend' THEN
    days IS NOT NULL AND days BETWEEN 1 AND 30 AND until_at IS NOT NULL AND until_at > created_at
    ELSE days IS NULL AND until_at IS NULL END)
);
ALTER TABLE private.teacher_discipline_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.teacher_discipline_events FROM PUBLIC, anon, authenticated, service_role;

-- A suspension may only be followed by an early release or expire by time.
-- Reading the latest event never revives a previously released suspension.
CREATE FUNCTION private.teacher_active_until(_counselor uuid, _owner uuid, _at timestamptz)
RETURNS timestamptz LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT CASE WHEN e.action='suspend' AND e.until_at > _at THEN e.until_at END
  FROM private.teacher_discipline_events e
  WHERE e.counselor=_counselor AND e.owner_id=_owner
  ORDER BY e.revision DESC LIMIT 1
$$;
REVOKE ALL ON FUNCTION private.teacher_active_until(uuid,uuid,timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.teacher_discipline(
  _actor uuid, _counselor uuid, _action text DEFAULT 'list', _reason text DEFAULT NULL,
  _days integer DEFAULT NULL, _expected integer DEFAULT NULL, _nonce uuid DEFAULT NULL,
  _owner uuid DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  caller uuid := auth.uid();
  is_admin boolean := coalesce(private.has_role(caller,'admin'),false);
  teacher uuid;
  point timestamptz;
  active_until timestamptz;
  current_revision integer;
  prev private.teacher_discipline_events;
  closed record;
  msg text := regexp_replace(_reason,'^[[:space:]]+|[[:space:]]+$','','g');
  history jsonb;
  restricted jsonb := '[]'::jsonb;
  num_restricted bigint := 0;
BEGIN
  IF caller IS NULL OR caller IS DISTINCT FROM _actor OR _counselor IS NULL
    OR (NOT is_admin AND _action IS DISTINCT FROM 'list') THEN
    RAISE EXCEPTION 'AUTH' USING ERRCODE='42501';
  END IF;
  IF _action IS NULL OR _action NOT IN ('list','warn','suspend','lift') THEN
    RAISE EXCEPTION 'INVALID';
  END IF;

  IF _action <> 'list' THEN
    IF _nonce IS NULL OR _expected IS NULL OR _expected < 0 OR _owner IS NULL OR _owner=caller
      OR msg IS NULL OR char_length(msg) NOT BETWEEN 5 AND 300
      OR char_length(regexp_replace(msg,'[[:space:]]','','g')) < 3
      OR (_action='suspend' AND (_days IS NULL OR _days NOT BETWEEN 1 AND 30))
      OR (_action<>'suspend' AND _days IS NOT NULL) THEN
      RAISE EXCEPTION 'INVALID';
    END IF;
    -- Same lock order as instant_consult. Either an acceptance wins and its
    -- booking survives, or we close the desk before it can accept anything.
    PERFORM private.lock_tarotist_booking_policy(_counselor);
  END IF;
  SELECT t.user_id INTO teacher FROM public.tarotists t WHERE t.id=_counselor FOR SHARE;
  IF NOT FOUND OR (NOT is_admin AND teacher IS DISTINCT FROM caller) THEN
    RAISE EXCEPTION 'AUTH' USING ERRCODE='42501';
  END IF;
  point := clock_timestamp();
  SELECT coalesce(max(e.revision),0) INTO current_revision FROM private.teacher_discipline_events e
    WHERE e.counselor=_counselor AND e.owner_id=teacher;
  active_until := private.teacher_active_until(_counselor,teacher,point);

  IF _action <> 'list' THEN
    IF _owner IS DISTINCT FROM teacher THEN RAISE EXCEPTION 'CHANGED'; END IF;
    SELECT e.* INTO prev FROM private.teacher_discipline_events e
      WHERE e.actor_id=caller AND e.nonce=_nonce;
    IF FOUND THEN
      -- A lost response can be retried, but a nonce may never change its target,
      -- reason, duration, action, or the state originally approved.
      IF (prev.counselor,prev.owner_id,prev.action,prev.reason,prev.days,prev.revision-1)
          IS DISTINCT FROM (_counselor,teacher,_action,msg,_days,_expected) THEN
        RAISE EXCEPTION 'CHANGED';
      END IF;
    ELSE
      IF current_revision <> _expected OR (_action='lift') <> (active_until IS NOT NULL) THEN
        RAISE EXCEPTION 'CHANGED';
      END IF;
      current_revision := current_revision + 1;
      active_until := CASE WHEN _action='suspend' THEN point + _days * interval '24 hours' END;
      INSERT INTO private.teacher_discipline_events
        (counselor,owner_id,actor_id,revision,action,reason,created_at,days,until_at,nonce)
      VALUES (_counselor,teacher,caller,current_revision,_action,msg,point,_days,active_until,_nonce)
      RETURNING * INTO prev;

      IF _action='suspend' THEN
        UPDATE private.instant_desks SET enabled=false,alive_until=point
          WHERE counselor=_counselor AND owner_id=teacher;
        -- Do not relabel already expired requests, touch accepted bookings or
        -- disclose the disciplinary action to waiting customers.
        FOR closed IN
          UPDATE private.instant_requests
          SET state=CASE WHEN expires_at<=point THEN 'expired' ELSE 'declined' END
          WHERE counselor=_counselor AND owner_id=teacher AND state='queued'
          RETURNING customer,id,state
        LOOP
          IF closed.state='declined' THEN
            PERFORM private.consult_notify(closed.customer,'intake-closed:'||closed.id,'/instant',
              '실시간 접수 종료','이번 요청은 결제 없이 종료되었어요. 다른 선생님이나 예약 상담을 확인해 주세요.');
          END IF;
        END LOOP;
      END IF;
      PERFORM private.consult_notify(teacher,'discipline:'||prev.id,'/counselor-dashboard',
        CASE _action WHEN 'warn' THEN '실시간 상담 운영 경고'
          WHEN 'suspend' THEN '실시간 신규 접수 정지' ELSE '실시간 신규 접수 정지 해제' END,
        '선생님 상담실에서 운영팀의 안내를 확인해 주세요.');
    END IF;
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id',e.id,'action',e.action,'reason',e.reason,'createdAt',e.created_at,
    'until',e.until_at,'actorId',CASE WHEN is_admin THEN e.actor_id END
  ) ORDER BY e.revision DESC),'[]'::jsonb) INTO history
  FROM (
    SELECT * FROM private.teacher_discipline_events
    WHERE counselor=_counselor AND owner_id=teacher ORDER BY revision DESC LIMIT 100
  ) e;
  -- Only the administrator can inspect the teacher's restrictions against
  -- customers. Do not include chat bodies, customer-issued blocks, or admin
  -- report restrictions. This view cannot override a private safety choice.
  IF is_admin THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'customerId',b.customer_id,'label',b.label,'reason',b.reason,'updatedAt',b.updated_at
    ) ORDER BY b.updated_at DESC,b.customer_id),'[]'::jsonb), coalesce(max(b.total),0)
    INTO restricted,num_restricted
    FROM (
      SELECT r.customer_id,coalesce(nullif(left(p.nickname,40),''),'고객 · '||right(r.customer_id::text,6)) label,
        q.reason,q.updated_at,count(*) OVER() total
      FROM private.inquiry_rooms r JOIN private.inquiry_restrictions q
        ON q.room_id=r.id AND q.sender_id=r.customer_id AND q.actor_id=r.counselor_user_id
          AND q.authority='participant' AND q.active
      LEFT JOIN public.profiles p ON p.user_id=r.customer_id
      WHERE r.counselor_id=_counselor AND r.counselor_user_id=teacher
      ORDER BY q.updated_at DESC,r.customer_id LIMIT 100
    ) b;
  END IF;
  RETURN jsonb_build_object('actorId',caller,'counselorId',_counselor,'ownerId',teacher,
    'revision',current_revision,'activeUntil',active_until,'events',history,
    'inquiryBlocks',restricted,'inquiryBlockCount',num_restricted);
END $$;
REVOKE ALL ON FUNCTION public.teacher_discipline(uuid,uuid,text,text,integer,integer,uuid,uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.teacher_discipline(uuid,uuid,text,text,integer,integer,uuid,uuid) TO authenticated;

-- Keep the existing consultation state machine intact. Its privileged
-- implementation is no longer directly callable by any app role.
ALTER FUNCTION public.instant_consult(uuid,text,uuid,uuid,uuid,integer) SET SCHEMA private;
ALTER FUNCTION private.instant_consult(uuid,text,uuid,uuid,uuid,integer) RENAME TO instant_consult_base;
REVOKE ALL ON FUNCTION private.instant_consult_base(uuid,text,uuid,uuid,uuid,integer)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.instant_consult(_actor uuid,_action text,_counselor uuid DEFAULT NULL,
  _request uuid DEFAULT NULL,_lease uuid DEFAULT NULL,_price integer DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  result jsonb;
  active_until timestamptz;
  latest jsonb;
BEGIN
  -- The original RPC authenticates the actor, validates profile ownership and
  -- holds the profile policy lock through transaction end. Recheck under that
  -- same lock so any forbidden desk change rolls back atomically.
  result := private.instant_consult_base(_actor,_action,_counselor,_request,_lease,_price);
  IF _action IN ('desk','open','close','pulse','accept','decline') THEN
    active_until := private.teacher_active_until(_counselor,_actor,clock_timestamp());
    IF active_until IS NOT NULL AND _action IN ('open','accept') THEN
      RAISE EXCEPTION 'SUSPENDED';
    END IF;
    SELECT jsonb_build_object('action',action,'reason',reason,'createdAt',created_at,'until',until_at)
      INTO latest FROM private.teacher_discipline_events
      WHERE counselor=_counselor AND owner_id=_actor ORDER BY revision DESC LIMIT 1;
    result := result || jsonb_build_object('discipline',
      jsonb_build_object('activeUntil',active_until,'latest',latest));
  END IF;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.instant_consult(uuid,text,uuid,uuid,uuid,integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.instant_consult(uuid,text,uuid,uuid,uuid,integer) TO authenticated;
COMMIT;
