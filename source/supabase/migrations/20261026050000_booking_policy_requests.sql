-- Review requests only: no automatic extra charge, refund transfer or live PG activation.
BEGIN;
CREATE TABLE public.booking_adjustment_requests (
 id uuid PRIMARY KEY, booking_id uuid NOT NULL REFERENCES public.bookings(id),
 requester_id uuid NOT NULL REFERENCES auth.users(id), old_amount integer NOT NULL,
 quoted_amount integer NOT NULL CHECK(quoted_amount>=0), target_duration_min integer NOT NULL,
 target_party_size integer NOT NULL, reason text NOT NULL CHECK(char_length(reason) BETWEEN 2 AND 500),
 state text NOT NULL DEFAULT 'requested' CHECK(state IN ('requested','reviewed','declined')),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(), reviewed_at timestamptz,
 reviewer_id uuid REFERENCES auth.users(id), review_note text,
 payment_environment text NOT NULL
);
CREATE UNIQUE INDEX booking_adjustment_one_pending ON public.booking_adjustment_requests(booking_id) WHERE state='requested';
ALTER TABLE public.booking_adjustment_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.booking_adjustment_requests FROM PUBLIC,anon,authenticated,service_role;
CREATE TABLE private.booking_override_policy (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton), enabled boolean NOT NULL DEFAULT false,
 allowed_reasons text[] NOT NULL DEFAULT '{}', policy_version text NOT NULL DEFAULT 'unapproved'
);
INSERT INTO private.booking_override_policy(singleton) VALUES(true);
CREATE TABLE private.booking_policy_audit (
 id uuid PRIMARY KEY, actor_id uuid NOT NULL, booking_id uuid NOT NULL,
 action text NOT NULL, reason text NOT NULL, reason_code text,
 old_status text NOT NULL, old_amount integer NOT NULL, paid_at timestamptz,
 result jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
REVOKE ALL ON private.booking_override_policy,private.booking_policy_audit FROM PUBLIC,anon,authenticated,service_role;
ALTER TABLE private.booking_override_policy ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.booking_policy_audit ENABLE ROW LEVEL SECURITY;

CREATE FUNCTION public.request_booking_adjustment(_booking_id uuid,_request_id uuid,_duration_min integer,_party_size integer,_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private AS $$
DECLARE actor uuid:=auth.uid(); b public.bookings; r public.booking_adjustment_requests; amount integer;
BEGIN
 IF actor IS NULL THEN RAISE EXCEPTION 'authentication_required' USING ERRCODE='42501'; END IF;
 SELECT * INTO b FROM public.bookings WHERE id=_booking_id FOR UPDATE;
 IF b.id IS NULL OR b.user_id<>actor THEN RAISE EXCEPTION 'booking_not_owned' USING ERRCODE='42501'; END IF;
 IF _request_id IS NULL OR _duration_min NOT BETWEEN 30 AND 240 OR _duration_min%30<>0 OR _party_size NOT BETWEEN 1 AND 6
   OR char_length(btrim(coalesce(_reason,''))) NOT BETWEEN 2 AND 500 THEN RAISE EXCEPTION 'invalid_adjustment'; END IF;
 SELECT * INTO r FROM public.booking_adjustment_requests WHERE id=_request_id;
 IF FOUND THEN
   IF r.booking_id<>b.id OR r.requester_id<>actor OR r.target_duration_min<>_duration_min OR r.target_party_size<>_party_size OR r.reason<>btrim(_reason)
     THEN RAISE EXCEPTION 'idempotency_conflict'; END IF;
   RETURN to_jsonb(r);
 END IF;
 IF b.status NOT IN ('pending_payment','confirmed') THEN RAISE EXCEPTION 'booking_not_adjustable'; END IF;
 SELECT price_30min*(_duration_min/30)*_party_size INTO amount FROM public.tarotists WHERE id=b.tarotist_id AND is_active;
 IF amount IS NULL OR amount<=0 THEN RAISE EXCEPTION 'quote_unavailable'; END IF;
 IF EXISTS(SELECT 1 FROM public.booking_adjustment_requests WHERE booking_id=b.id AND state='requested') THEN RAISE EXCEPTION 'adjustment_already_pending'; END IF;
 INSERT INTO public.booking_adjustment_requests(id,booking_id,requester_id,old_amount,quoted_amount,target_duration_min,target_party_size,reason,payment_environment)
 VALUES(_request_id,b.id,actor,b.price,amount,_duration_min,_party_size,btrim(_reason),b.payment_environment) RETURNING * INTO r;
 RETURN to_jsonb(r);
END $$;

CREATE FUNCTION public.review_booking_adjustment(_request_id uuid,_state text,_note text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private AS $$
DECLARE r public.booking_adjustment_requests;
BEGIN
 IF auth.uid() IS NULL OR NOT private.has_role(auth.uid(),'admin') THEN RAISE EXCEPTION 'admin_required' USING ERRCODE='42501'; END IF;
 IF _state NOT IN ('reviewed','declined') OR char_length(btrim(coalesce(_note,''))) NOT BETWEEN 2 AND 500 THEN RAISE EXCEPTION 'invalid_review'; END IF;
 SELECT * INTO r FROM public.booking_adjustment_requests WHERE id=_request_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'request_not_found'; END IF;
 IF r.state<>'requested' THEN
   IF r.state<>_state OR r.review_note<>btrim(_note) THEN RAISE EXCEPTION 'review_already_recorded'; END IF;
   RETURN to_jsonb(r);
 END IF;
 UPDATE public.booking_adjustment_requests SET state=_state,review_note=btrim(_note),reviewed_at=clock_timestamp(),reviewer_id=auth.uid() WHERE id=r.id RETURNING * INTO r;
 RETURN to_jsonb(r);
END $$;

CREATE FUNCTION public.get_booking_policy_requests(_booking_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private AS $$
DECLARE is_admin boolean:=private.has_role(auth.uid(),'admin'); permitted boolean; p private.booking_override_policy; rows jsonb;
BEGIN
 IF auth.uid() IS NULL THEN RAISE EXCEPTION 'authentication_required' USING ERRCODE='42501'; END IF;
 SELECT * INTO p FROM private.booking_override_policy WHERE singleton;
 permitted:=is_admin AND p.enabled AND EXISTS(SELECT 1 FROM public.role_permissions WHERE role='admin' AND permission='booking.cancel.override');
 SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.created_at DESC),'[]') INTO rows FROM
 (SELECT * FROM public.booking_adjustment_requests WHERE (is_admin OR requester_id=auth.uid()) AND (_booking_id IS NULL OR booking_id=_booking_id) ORDER BY created_at DESC LIMIT 100) r;
 RETURN jsonb_build_object('requests',rows,'canOverride',coalesce(permitted,false),'overrideReasons',CASE WHEN permitted THEN to_jsonb(p.allowed_reasons) ELSE '[]'::jsonb END,'policyVersion',p.policy_version);
END $$;

CREATE FUNCTION public.override_cancel_booking(_booking_id uuid,_request_id uuid,_expected_amount integer,_reason_code text,_reason text,_acknowledge_deadline boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private AS $$
DECLARE b public.bookings; p private.booking_override_policy; a private.booking_policy_audit; result jsonb;
BEGIN
 IF auth.uid() IS NULL OR NOT private.has_role(auth.uid(),'admin') OR NOT EXISTS(SELECT 1 FROM public.role_permissions WHERE role='admin' AND permission='booking.cancel.override')
 THEN RAISE EXCEPTION 'override_permission_required' USING ERRCODE='42501'; END IF;
 SELECT * INTO p FROM private.booking_override_policy WHERE singleton;
 IF NOT p.enabled OR p.policy_version='unapproved' OR NOT(coalesce(_reason_code,'')=ANY(p.allowed_reasons)) THEN RAISE EXCEPTION 'override_policy_not_approved'; END IF;
 IF _request_id IS NULL OR _acknowledge_deadline IS DISTINCT FROM true OR char_length(btrim(coalesce(_reason,''))) NOT BETWEEN 10 AND 500 THEN RAISE EXCEPTION 'override_acknowledgement_required'; END IF;
 SELECT * INTO b FROM public.bookings WHERE id=_booking_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'booking_not_found'; END IF;
 SELECT * INTO a FROM private.booking_policy_audit WHERE id=_request_id;
 IF FOUND THEN
   IF a.actor_id<>auth.uid() OR a.booking_id<>b.id OR a.reason<>btrim(_reason) OR a.reason_code<>_reason_code OR a.old_amount IS DISTINCT FROM _expected_amount THEN RAISE EXCEPTION 'idempotency_conflict'; END IF;
   RETURN a.result;
 END IF;
 IF b.price IS DISTINCT FROM _expected_amount THEN RAISE EXCEPTION 'booking_amount_changed'; END IF;
 IF b.status NOT IN ('pending_payment','confirmed') THEN RAISE EXCEPTION 'booking_not_cancellable'; END IF;
 UPDATE public.bookings SET status='cancelled',cancelled_at=clock_timestamp(),cancel_reason=btrim(_reason),pending_reschedule_date=NULL,pending_reschedule_time=NULL,reschedule_requested_at=NULL,reschedule_status=NULL WHERE id=b.id;
 IF b.payment_environment<>'live' THEN
   UPDATE public.payment_sandbox_orders SET exception_code='booking_cancelled_review',next_retry_at=clock_timestamp() WHERE booking_id=b.id;
   INSERT INTO public.payment_sandbox_audit(order_id,actor_id,action)
   SELECT order_id,auth.uid(),'override_cancelled_refund_review' FROM public.payment_sandbox_orders WHERE booking_id=b.id;
 END IF;
 result:=jsonb_build_object('bookingId',b.id,'status','cancelled','originalAmount',b.price,'paidAt',b.paid_at,'refundState',CASE WHEN b.paid_at IS NULL THEN 'not_paid' ELSE 'review_required' END,'moneyMoved',false,'policyVersion',p.policy_version);
 INSERT INTO private.booking_policy_audit(id,actor_id,booking_id,action,reason,reason_code,old_status,old_amount,paid_at,result)
 VALUES(_request_id,auth.uid(),b.id,'override_cancel',btrim(_reason),_reason_code,b.status,b.price,b.paid_at,result);
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.request_booking_adjustment(uuid,uuid,integer,integer,text),public.review_booking_adjustment(uuid,text,text),public.get_booking_policy_requests(uuid),public.override_cancel_booking(uuid,uuid,integer,text,text,boolean) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.request_booking_adjustment(uuid,uuid,integer,integer,text),public.review_booking_adjustment(uuid,text,text),public.get_booking_policy_requests(uuid),public.override_cancel_booking(uuid,uuid,integer,text,text,boolean) TO authenticated;
COMMIT;
