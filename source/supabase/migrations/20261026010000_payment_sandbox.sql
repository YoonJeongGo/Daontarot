-- NOT APPLIED TO HOSTED DB. Requires 20261025010000_booking_integrity.sql and
-- historical Supabase + Drizzle migrations. Defaults DISABLED; provision only an
-- independently verified isolated database with synthetic auth identities.
BEGIN;
ALTER TABLE public.bookings
  ADD COLUMN payment_environment text NOT NULL DEFAULT 'live' CHECK(payment_environment IN ('live','simulation','provider_test')),
  ADD COLUMN payment_route text NOT NULL DEFAULT 'self_report' CHECK(payment_route IN ('self_report','legacy_unknown','simulator','toss')),
  ADD COLUMN confirmation_basis text NOT NULL DEFAULT 'unverified_legacy' CHECK(confirmation_basis IN ('unverified_legacy','self_report','simulator_verified','provider_verified'));
UPDATE public.bookings SET payment_route='legacy_unknown' WHERE payment_provider IS NOT NULL;

CREATE TABLE private.payment_sandbox_config (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton), enabled boolean NOT NULL DEFAULT false,
 environment text NOT NULL DEFAULT 'simulation' CHECK(environment IN ('simulation','provider_test')),
 project_ref text NOT NULL DEFAULT '', merchant_id text NOT NULL DEFAULT 'local-simulator'
);
INSERT INTO private.payment_sandbox_config(singleton) VALUES(true);
CREATE TABLE private.payment_sandbox_users(user_id uuid PRIMARY KEY REFERENCES auth.users(id));
-- Private transaction capability, inaccessible even to service_role. Unlike a
-- client-set GUC, this cannot be forged by calling set_config through a client.
CREATE TABLE private.payment_sandbox_write_context(backend integer, transaction_id bigint, PRIMARY KEY(backend,transaction_id));
CREATE TABLE public.payment_sandbox_orders (
 order_id text PRIMARY KEY, booking_id uuid NOT NULL UNIQUE REFERENCES public.bookings(id), user_id uuid NOT NULL REFERENCES auth.users(id),
 environment text NOT NULL CHECK(environment IN ('simulation','provider_test')), provider text NOT NULL CHECK(provider IN ('simulator','toss')),
 expected_amount integer NOT NULL CHECK(expected_amount>0), currency text NOT NULL DEFAULT 'KRW' CHECK(currency='KRW'), merchant_id text NOT NULL,
 payment_key text UNIQUE, issue_state text NOT NULL DEFAULT 'new' CHECK(issue_state IN ('new','requested','uncertain','issued')),
 provider_status text, balance_amount integer, refund_status text, version integer NOT NULL DEFAULT 0, snapshot_hash text,
 account_label text, exception_code text, first_deposit_at timestamptz, last_received_at timestamptz,
 last_verified_at timestamptz, last_processed_at timestamptz, last_checked_at timestamptz,
 last_error_code text, next_retry_at timestamptz NOT NULL DEFAULT now(), lease_token uuid, lease_until timestamptz, lease_event_ids uuid[] NOT NULL DEFAULT '{}',
 created_at timestamptz NOT NULL DEFAULT now(), CHECK((environment='simulation')=(provider='simulator')),
 CHECK((environment='simulation' AND order_id LIKE 'sim_%') OR (environment='provider_test' AND order_id LIKE 'tst_%'))
);
CREATE TABLE private.payment_sandbox_secrets(order_id text PRIMARY KEY REFERENCES public.payment_sandbox_orders(order_id), secret_hash text NOT NULL);
CREATE TABLE public.payment_sandbox_events (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), order_id text NOT NULL REFERENCES public.payment_sandbox_orders(order_id),
 fingerprint text NOT NULL UNIQUE, event_type text NOT NULL, transaction_key text,
 state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','processed')), attempts integer NOT NULL DEFAULT 0,
 received_at timestamptz NOT NULL DEFAULT now(), processed_at timestamptz, error_code text
);
CREATE TABLE public.payment_sandbox_audit (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, order_id text NOT NULL REFERENCES public.payment_sandbox_orders(order_id),
 actor_id uuid, action text NOT NULL, detail jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE private.payment_simulator_ledger(order_id text PRIMARY KEY REFERENCES public.payment_sandbox_orders(order_id), payment jsonb NOT NULL,
 fail_lookup boolean NOT NULL DEFAULT false, fail_apply boolean NOT NULL DEFAULT false);
CREATE TABLE public.payment_sandbox_cancellations (
 request_id uuid PRIMARY KEY, order_id text NOT NULL REFERENCES public.payment_sandbox_orders(order_id), actor_id uuid NOT NULL REFERENCES auth.users(id),
 amount integer NOT NULL CHECK(amount>0), expected_balance integer NOT NULL, was_waiting boolean NOT NULL,
 state text NOT NULL DEFAULT 'prepared' CHECK(state IN ('prepared','requested','uncertain','succeeded')),
 request_binding text, requested_at timestamptz, last_attempt_at timestamptz, lease_until timestamptz,
 attempts integer NOT NULL DEFAULT 0, transaction_key text, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX payment_sandbox_one_pending_cancel ON public.payment_sandbox_cancellations(order_id) WHERE state<>'succeeded';
ALTER TABLE public.payment_sandbox_cancellations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.payment_sandbox_cancellations FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON private.payment_sandbox_config,private.payment_sandbox_users,private.payment_sandbox_write_context,
 private.payment_sandbox_secrets,private.payment_simulator_ledger FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON public.payment_sandbox_orders,public.payment_sandbox_events,public.payment_sandbox_audit FROM PUBLIC,anon,authenticated,service_role;
ALTER TABLE public.payment_sandbox_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_sandbox_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_sandbox_audit ENABLE ROW LEVEL SECURITY;
-- All browser reads go through a minimal caller-authorized projection. In
-- particular, no SELECT * API accidentally exposes leases or verification data.

CREATE FUNCTION private.guard_sandbox_booking() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE trusted boolean; old_sandbox boolean:=false;
BEGIN
 SELECT EXISTS(SELECT 1 FROM private.payment_sandbox_write_context WHERE backend=pg_backend_pid() AND transaction_id=txid_current()) INTO trusted;
 IF TG_OP='UPDATE' THEN old_sandbox:=OLD.payment_environment<>'live'; END IF;
 IF NOT trusted THEN
  IF TG_OP='INSERT' AND (NEW.payment_environment<>'live' OR NEW.payment_route<>'self_report' OR NEW.confirmation_basis<>'unverified_legacy') THEN
   RAISE EXCEPTION 'Sandbox payment fields require verified backend';
  END IF;
  IF TG_OP='UPDATE' AND (ROW(NEW.payment_environment,NEW.payment_route) IS DISTINCT FROM ROW(OLD.payment_environment,OLD.payment_route)) THEN
   RAISE EXCEPTION 'Payment route is server controlled';
  END IF;
  IF TG_OP='UPDATE' AND NEW.confirmation_basis IN ('provider_verified','simulator_verified') AND NEW.confirmation_basis IS DISTINCT FROM OLD.confirmation_basis THEN RAISE EXCEPTION 'Verified confirmation requires backend'; END IF;
  IF old_sandbox AND (ROW(NEW.price,NEW.paid_at,NEW.payment_status,NEW.refund_amount,NEW.refunded_at,NEW.confirmation_basis,NEW.payment_key,NEW.payment_order_id,NEW.payment_provider)
    IS DISTINCT FROM ROW(OLD.price,OLD.paid_at,OLD.payment_status,OLD.refund_amount,OLD.refunded_at,OLD.confirmation_basis,OLD.payment_key,OLD.payment_order_id,OLD.payment_provider)
    OR (NEW.status IN ('confirmed','completed') AND NEW.status IS DISTINCT FROM OLD.status)) THEN
   RAISE EXCEPTION 'Sandbox payment requires provider verification';
  END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER b_guard_sandbox_booking BEFORE INSERT OR UPDATE ON public.bookings FOR EACH ROW EXECUTE FUNCTION private.guard_sandbox_booking();
REVOKE ALL ON FUNCTION private.guard_sandbox_booking() FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.check_sandbox_booking_binding() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF NEW.payment_environment<>'live' AND NOT EXISTS(SELECT 1 FROM public.payment_sandbox_orders o WHERE o.booking_id=NEW.id AND o.user_id=NEW.user_id
  AND o.environment=NEW.payment_environment AND o.provider=NEW.payment_route AND o.order_id=NEW.payment_order_id AND o.expected_amount=NEW.price) THEN
  RAISE EXCEPTION 'Immutable sandbox order binding mismatch';
 END IF; RETURN NEW;
END $$;
CREATE TRIGGER z_check_sandbox_booking_binding AFTER INSERT OR UPDATE ON public.bookings FOR EACH ROW EXECUTE FUNCTION private.check_sandbox_booking_binding();
REVOKE ALL ON FUNCTION private.check_sandbox_booking_binding() FROM PUBLIC,anon,authenticated,service_role;

-- Legacy synchronization inferred 'paid' from paid_at. A provider deposit can
-- be reversed while its historical observation must remain; sandbox snapshots
-- therefore own current payment_status independently of the original timestamp.
CREATE OR REPLACE FUNCTION public.sync_booking_payment_status() RETURNS trigger LANGUAGE plpgsql SET search_path=public AS $$
BEGIN
 IF NEW.payment_environment<>'live' THEN RETURN NEW; END IF;
 IF NEW.payment_status='refunded' THEN IF NEW.refunded_at IS NULL THEN NEW.refunded_at:=now(); END IF; RETURN NEW; END IF;
 NEW.payment_status:=CASE WHEN NEW.paid_at IS NOT NULL THEN 'paid'::public.payment_status ELSE 'unpaid'::public.payment_status END;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.notify_booking_paid() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE _tarotist text; _body text; _contact text;
BEGIN
 IF NEW.payment_status='paid' AND OLD.payment_status IS DISTINCT FROM 'paid' THEN
  IF NEW.payment_environment<>'live' THEN
   INSERT INTO public.notifications(user_id,title,body,type,booking_id)
   VALUES(NEW.user_id,'테스트 입금 반영','실제 결제가 아닌 테스트 예약의 결제 상태가 반영됐습니다.','payment_sandbox',NEW.id);
   RETURN NEW;
  END IF;
  SELECT name INTO _tarotist FROM public.tarotists WHERE id=NEW.tarotist_id;
  _contact:=coalesce(NEW.contact_phone,(SELECT phone FROM public.profiles WHERE user_id=NEW.user_id));
  _body:=to_char(NEW.booking_date,'YYYY-MM-DD')||' '||to_char(NEW.booking_time,'HH24:MI')||' · '||coalesce(_tarotist,'상담사')||' · '||NEW.party_size||'명 · '||NEW.duration_min||'분 · '||NEW.price||'원';
  INSERT INTO public.ops_dashboard_events(event_type,occurred_at) VALUES('booking_paid',now());
  INSERT INTO public.notifications(user_id,title,body,type,booking_id)
  SELECT DISTINCT ur.user_id,'결제 완료 상담 일정',_body||CASE WHEN _contact IS NOT NULL THEN ' · 연락처 '||_contact ELSE '' END,'booking',NEW.id FROM public.user_roles ur WHERE ur.role IN ('admin','ops_viewer');
  INSERT INTO public.notifications(user_id,title,body,type,booking_id) VALUES(NEW.user_id,'결제가 완료됐어요',_body,'booking',NEW.id);
 END IF; RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.report_booking_deposit(_booking_id uuid,_depositor_name text,_memo text DEFAULT NULL)
RETURNS TABLE(id uuid,status text,payment_status text,paid_at timestamptz,depositor_name text,already_reported boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE b public.bookings; name_clean text:=NULLIF(btrim(coalesce(_depositor_name,'')),'');
BEGIN
 IF auth.uid() IS NULL THEN RAISE EXCEPTION '본인 예약만 입금 보고할 수 있습니다'; END IF;
 SELECT * INTO b FROM public.bookings x WHERE x.id=_booking_id FOR UPDATE;
 IF b.id IS NULL OR b.user_id IS DISTINCT FROM auth.uid() THEN RAISE EXCEPTION '본인 예약만 입금 보고할 수 있습니다'; END IF;
 IF b.payment_environment<>'live' OR b.payment_route NOT IN ('self_report','legacy_unknown') OR EXISTS(SELECT 1 FROM public.payment_sandbox_orders o WHERE o.booking_id=b.id) THEN RAISE EXCEPTION 'PG 주문은 고객 입금 보고로 확정할 수 없습니다'; END IF;
 IF b.status='cancelled' THEN RAISE EXCEPTION '취소된 예약에는 입금 보고를 할 수 없습니다'; END IF;
 IF name_clean IS NULL OR char_length(name_clean)>30 THEN RAISE EXCEPTION '입금자명을 1~30자로 입력해주세요'; END IF;
 IF char_length(coalesce(_memo,''))>500 THEN RAISE EXCEPTION '메모는 500자 이내로 입력해주세요'; END IF;
 IF b.paid_at IS NOT NULL AND b.payment_status='paid' THEN
  IF b.status='pending_payment' THEN UPDATE public.bookings x SET status='confirmed' WHERE x.id=b.id RETURNING x.* INTO b; END IF;
  RETURN QUERY SELECT b.id,b.status::text,b.payment_status::text,b.paid_at,b.depositor_name,true; RETURN;
 END IF;
 IF b.status NOT IN ('pending_payment','confirmed') OR b.payment_status='refunded' THEN RAISE EXCEPTION '현재 예약 상태에서는 입금 보고를 할 수 없습니다'; END IF;
 UPDATE public.bookings x SET depositor_name=name_clean,memo=coalesce(nullif(btrim(coalesce(_memo,'')),''),x.memo),paid_at=coalesce(x.paid_at,now()),
  payment_status='paid',status='confirmed',confirmation_basis='self_report' WHERE x.id=b.id RETURNING x.* INTO b;
 RETURN QUERY SELECT b.id,b.status::text,b.payment_status::text,b.paid_at,b.depositor_name,false;
END $$;
REVOKE ALL ON FUNCTION public.report_booking_deposit(uuid,text,text) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.report_booking_deposit(uuid,text,text) TO authenticated;

CREATE OR REPLACE FUNCTION public.cancel_booking(_booking_id uuid)
RETURNS TABLE(id uuid,status text,refund_amount integer,refund_policy_applied text,cancelled_at timestamptz,hours_until_start numeric,already_cancelled boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE b public.bookings; hours numeric; policy text; amount integer; was_cancelled boolean;
BEGIN
 IF auth.uid() IS NULL THEN RAISE EXCEPTION '본인 예약만 취소할 수 있습니다'; END IF;
 SELECT * INTO b FROM public.bookings x WHERE x.id=_booking_id FOR UPDATE;
 IF b.id IS NULL OR (b.user_id IS DISTINCT FROM auth.uid() AND NOT private.has_role(auth.uid(),'admin')) THEN RAISE EXCEPTION '본인 예약만 취소할 수 있습니다'; END IF;
 hours:=extract(epoch FROM ((b.booking_date+b.booking_time) AT TIME ZONE 'Asia/Seoul'-now()))/3600;
 was_cancelled:=b.status='cancelled';
 IF NOT was_cancelled THEN
  IF b.status='completed' THEN RAISE EXCEPTION '이미 완료된 예약은 취소할 수 없습니다'; END IF;
  IF hours<24 THEN RAISE EXCEPTION '상담 시작 24시간 이내 예약은 취소할 수 없습니다.'; END IF;
  policy:=CASE WHEN b.paid_at IS NULL THEN 'not_paid' ELSE 'full' END;
  amount:=CASE WHEN b.paid_at IS NULL THEN 0 ELSE b.price END;
  -- Service cancellation is not a provider refund. Preserve verified monetary
  -- fields and place the sandbox order in review; later provider lookup records
  -- actual (test) cancellation separately.
  UPDATE public.bookings x SET status='cancelled',cancelled_at=now(),
   refund_amount=CASE WHEN b.payment_environment='live' THEN amount ELSE x.refund_amount END,
   refund_policy_applied=CASE WHEN b.payment_environment='live' THEN policy ELSE 'provider_review' END,
   pending_reschedule_date=NULL,pending_reschedule_time=NULL,reschedule_requested_at=NULL,reschedule_status=NULL
   WHERE x.id=b.id RETURNING x.* INTO b;
  IF b.payment_environment<>'live' THEN
   UPDATE public.payment_sandbox_orders SET exception_code='booking_cancelled_review',next_retry_at=now() WHERE booking_id=b.id;
   INSERT INTO public.payment_sandbox_audit(order_id,actor_id,action) SELECT order_id,auth.uid(),'booking_cancelled_refund_review' FROM public.payment_sandbox_orders WHERE booking_id=b.id;
  END IF;
 END IF;
 RETURN QUERY SELECT b.id,b.status::text,coalesce(b.refund_amount,0),coalesce(b.refund_policy_applied,CASE WHEN b.paid_at IS NULL THEN 'not_paid' ELSE 'none' END),b.cancelled_at,hours,was_cancelled;
END $$;
REVOKE ALL ON FUNCTION public.cancel_booking(uuid) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.cancel_booking(uuid) TO authenticated;

CREATE FUNCTION public.payment_sandbox_begin(_booking_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE b public.bookings; o public.payment_sandbox_orders; c private.payment_sandbox_config;
BEGIN
 SELECT * INTO c FROM private.payment_sandbox_config WHERE singleton;
 IF NOT c.enabled OR c.project_ref='' OR auth.uid() IS NULL THEN RAISE EXCEPTION 'Sandbox is disabled'; END IF;
 SELECT * INTO b FROM public.bookings WHERE id=_booking_id FOR UPDATE;
 IF b.id IS NULL OR (b.user_id<>auth.uid() AND NOT private.has_role(auth.uid(),'admin')) THEN RAISE EXCEPTION 'Booking owner required'; END IF;
 IF NOT EXISTS(SELECT 1 FROM private.payment_sandbox_users WHERE user_id=b.user_id) THEN RAISE EXCEPTION 'Synthetic account allowlist required'; END IF;
 SELECT * INTO o FROM public.payment_sandbox_orders WHERE booking_id=b.id;
 IF o.order_id IS NOT NULL THEN RETURN to_jsonb(o); END IF;
 IF b.status<>'pending_payment' OR b.payment_status<>'unpaid' OR b.paid_at IS NOT NULL OR b.payment_provider IS NOT NULL OR b.payment_environment<>'live' THEN RAISE EXCEPTION 'Unpaid synthetic booking required'; END IF;
 INSERT INTO public.payment_sandbox_orders(order_id,booking_id,user_id,environment,provider,expected_amount,merchant_id)
 VALUES((CASE c.environment WHEN 'simulation' THEN 'sim_' ELSE 'tst_' END)||gen_random_uuid(),b.id,b.user_id,c.environment,
 CASE c.environment WHEN 'simulation' THEN 'simulator' ELSE 'toss' END,b.price,c.merchant_id) RETURNING * INTO o;
 INSERT INTO private.payment_sandbox_write_context VALUES(pg_backend_pid(),txid_current()) ON CONFLICT DO NOTHING;
 UPDATE public.bookings SET payment_environment=o.environment,payment_route=o.provider,payment_provider=o.provider,payment_order_id=o.order_id WHERE id=b.id;
 DELETE FROM private.payment_sandbox_write_context WHERE backend=pg_backend_pid() AND transaction_id=txid_current();
 INSERT INTO public.payment_sandbox_audit(order_id,actor_id,action) VALUES(o.order_id,auth.uid(),'order_created');
 RETURN to_jsonb(o);
END $$;
REVOKE ALL ON FUNCTION public.payment_sandbox_begin(uuid) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.payment_sandbox_begin(uuid) TO authenticated;

CREATE FUNCTION public.payment_sandbox_access(_action text,_order_id text DEFAULT NULL) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE o public.payment_sandbox_orders; result jsonb; is_admin boolean;
BEGIN
 IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
 is_admin:=private.has_role(auth.uid(),'admin');
 IF _action='list' THEN
  SELECT coalesce(jsonb_agg(x),'[]') INTO result FROM (
   SELECT p.order_id,p.booking_id,p.environment,p.provider,p.expected_amount,p.currency,p.issue_state,p.provider_status,p.balance_amount,p.refund_status,
    p.account_label,p.exception_code,p.last_received_at,p.last_verified_at,p.last_processed_at,p.last_checked_at,p.last_error_code,
    b.status AS booking_status,b.payment_status,b.confirmation_basis,
    (SELECT jsonb_build_object('request_id',pc.request_id,'amount',pc.amount,'state',pc.state) FROM public.payment_sandbox_cancellations pc WHERE pc.order_id=p.order_id AND pc.state<>'succeeded' LIMIT 1) AS pending_cancellation,
    (SELECT coalesce(jsonb_agg(a),'[]') FROM (SELECT action,detail,created_at FROM public.payment_sandbox_audit WHERE order_id=p.order_id ORDER BY id DESC LIMIT 20) a) AS history
   FROM public.payment_sandbox_orders p JOIN public.bookings b ON b.id=p.booking_id
   WHERE p.user_id=auth.uid() OR is_admin OR private.owns_tarotist(b.tarotist_id,auth.uid()) ORDER BY p.created_at DESC LIMIT 100
  ) x; RETURN result;
 END IF;
 SELECT * INTO o FROM public.payment_sandbox_orders WHERE order_id=_order_id;
 IF o.order_id IS NULL OR (o.user_id<>auth.uid() AND NOT is_admin) THEN RAISE EXCEPTION 'Order access denied'; END IF;
 IF _action='simulate' AND (NOT is_admin OR o.environment<>'simulation') THEN RAISE EXCEPTION 'Simulator admin required'; END IF;
 IF _action NOT IN ('simulate','reconcile') THEN RAISE EXCEPTION 'Unsupported action'; END IF;
 INSERT INTO public.payment_sandbox_audit(order_id,actor_id,action) VALUES(o.order_id,auth.uid(),'request_'||_action);
 RETURN jsonb_build_object('authorized',true,'order_id',o.order_id);
END $$;
REVOKE ALL ON FUNCTION public.payment_sandbox_access(text,text) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.payment_sandbox_access(text,text) TO authenticated;

CREATE FUNCTION public.payment_sandbox_cancel_begin(_order_id text,_request_id uuid,_amount integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE o public.payment_sandbox_orders; c public.payment_sandbox_cancellations;
BEGIN
 IF auth.uid() IS NULL OR NOT private.has_role(auth.uid(),'admin') THEN RAISE EXCEPTION 'Test cancellation administrator required'; END IF;
 IF NOT EXISTS(SELECT 1 FROM private.payment_sandbox_config WHERE enabled AND environment='provider_test') THEN RAISE EXCEPTION 'Provider test only'; END IF;
 PERFORM 1 FROM public.bookings WHERE id=(SELECT booking_id FROM public.payment_sandbox_orders WHERE order_id=_order_id) FOR UPDATE;
 SELECT * INTO o FROM public.payment_sandbox_orders WHERE order_id=_order_id FOR UPDATE;
 IF o.order_id IS NULL OR o.environment<>'provider_test' THEN RAISE EXCEPTION 'Test order required'; END IF;
 SELECT * INTO c FROM public.payment_sandbox_cancellations WHERE request_id=_request_id;
 IF FOUND THEN
  IF c.order_id<>o.order_id OR c.amount<>_amount OR c.actor_id<>auth.uid() THEN RAISE EXCEPTION 'Cancel idempotency conflict'; END IF;
  RETURN jsonb_build_object('requestId',c.request_id,'state',c.state);
 END IF;
 IF _request_id IS NULL OR _amount IS NULL OR _amount<=0 OR _amount>o.balance_amount OR o.balance_amount IS NULL OR o.payment_key IS NULL
  OR o.provider_status NOT IN ('DONE','PARTIAL_CANCELED','WAITING_FOR_DEPOSIT') THEN RAISE EXCEPTION 'Invalid test cancellation amount/state'; END IF;
 IF o.provider_status='WAITING_FOR_DEPOSIT' AND _amount<>o.expected_amount THEN RAISE EXCEPTION 'Waiting deposit permits full cancellation only'; END IF;
 IF EXISTS(SELECT 1 FROM public.payment_sandbox_cancellations WHERE order_id=o.order_id AND state<>'succeeded') THEN RAISE EXCEPTION 'Resolve existing cancellation before another attempt'; END IF;
 INSERT INTO public.payment_sandbox_cancellations(request_id,order_id,actor_id,amount,expected_balance,was_waiting)
 VALUES(_request_id,o.order_id,auth.uid(),_amount,o.balance_amount,o.provider_status='WAITING_FOR_DEPOSIT');
 INSERT INTO public.payment_sandbox_audit(order_id,actor_id,action,detail) VALUES(o.order_id,auth.uid(),'cancel_requested',jsonb_build_object('requestId',_request_id,'amount',_amount));
 RETURN jsonb_build_object('requestId',_request_id,'state','prepared');
END $$;
REVOKE ALL ON FUNCTION public.payment_sandbox_cancel_begin(text,uuid,integer) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.payment_sandbox_cancel_begin(text,uuid,integer) TO authenticated;

-- Server-internal API only. Every invocation validates the independently
-- provisioned DB identity and mode, not just an application environment flag.
CREATE FUNCTION public.payment_sandbox_backend(_action text,_order_id text,_payload jsonb DEFAULT '{}') RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE c private.payment_sandbox_config; o public.payment_sandbox_orders; b public.bookings;
 result jsonb; p jsonb; token uuid; status_value text; balance integer; changed boolean; exc text; event_id uuid; n integer; cancellation public.payment_sandbox_cancellations;
BEGIN
 SELECT * INTO c FROM private.payment_sandbox_config WHERE singleton;
 IF NOT c.enabled OR c.project_ref='' OR _payload->>'projectRef' IS DISTINCT FROM c.project_ref
  OR _payload->>'environment' IS DISTINCT FROM c.environment OR _payload->>'merchantId' IS DISTINCT FROM c.merchant_id THEN RAISE EXCEPTION 'Sandbox database/environment mismatch'; END IF;
 IF _action='config' THEN RETURN jsonb_build_object('environment',c.environment,'enabled',true); END IF;
 IF _action='pending' THEN
  SELECT coalesce(jsonb_agg(x),'[]') INTO result FROM (SELECT order_id FROM public.payment_sandbox_orders WHERE next_retry_at<=now() AND (lease_until IS NULL OR lease_until<now()) ORDER BY next_retry_at LIMIT 10) x;
  RETURN result;
 END IF;
 -- Always booking -> order; external requests execute after this transaction.
 SELECT * INTO b FROM public.bookings WHERE id=(SELECT booking_id FROM public.payment_sandbox_orders WHERE order_id=_order_id) FOR UPDATE;
 SELECT * INTO o FROM public.payment_sandbox_orders WHERE order_id=_order_id FOR UPDATE;
 IF o.order_id IS NULL OR o.environment<>c.environment OR o.merchant_id<>c.merchant_id OR b.user_id<>o.user_id OR b.payment_order_id<>o.order_id OR b.payment_environment<>o.environment OR b.payment_route<>o.provider THEN RAISE EXCEPTION 'Sandbox order mismatch'; END IF;
 IF _action='get' THEN RETURN to_jsonb(o)||jsonb_build_object('secret_hash',(SELECT secret_hash FROM private.payment_sandbox_secrets WHERE order_id=o.order_id)); END IF;
 IF _action IN ('cancel_get','cancel_claim','cancel_result') THEN
  SELECT * INTO cancellation FROM public.payment_sandbox_cancellations WHERE request_id=(_payload->>'requestId')::uuid AND order_id=o.order_id FOR UPDATE;
  IF NOT FOUND OR o.environment<>'provider_test' THEN RAISE EXCEPTION 'Test cancellation not found'; END IF;
  IF _action='cancel_get' THEN RETURN to_jsonb(cancellation); END IF;
  IF _action='cancel_claim' THEN
   IF cancellation.state='succeeded' OR cancellation.lease_until>now() THEN RETURN '{"acquired":false}'; END IF;
   IF cancellation.requested_at<now()-interval '14 days' THEN RAISE EXCEPTION 'Cancellation idempotency window requires manual review'; END IF;
   IF (_payload->>'binding')!~'^[a-f0-9]{64}$' OR (cancellation.request_binding IS NOT NULL AND cancellation.request_binding IS DISTINCT FROM _payload->>'binding') THEN RAISE EXCEPTION 'Cancellation credential/destination changed'; END IF;
   UPDATE public.payment_sandbox_cancellations SET state='requested',request_binding=_payload->>'binding',requested_at=coalesce(requested_at,now()),last_attempt_at=now(),lease_until=now()+interval '30 seconds',attempts=attempts+1 WHERE request_id=cancellation.request_id;
   RETURN '{"acquired":true}';
  END IF;
  IF _payload->>'state' NOT IN ('uncertain','succeeded') THEN RAISE EXCEPTION 'Invalid cancellation outcome'; END IF;
  IF cancellation.state<>'succeeded' THEN
   UPDATE public.payment_sandbox_cancellations SET state=_payload->>'state',transaction_key=coalesce(_payload->>'transactionKey',transaction_key),lease_until=NULL WHERE request_id=cancellation.request_id;
   UPDATE public.payment_sandbox_orders SET last_checked_at=NULL,next_retry_at=now() WHERE order_id=o.order_id;
   INSERT INTO public.payment_sandbox_audit(order_id,action,detail) VALUES(o.order_id,'cancel_'||(_payload->>'state'),jsonb_build_object('requestId',cancellation.request_id,'amount',cancellation.amount));
  END IF; RETURN '{}';
 END IF;
 IF _action='issue_claim' THEN
  IF o.issue_state='new' THEN UPDATE public.payment_sandbox_orders SET issue_state='requested' WHERE order_id=o.order_id; RETURN '{"acquired":true}'; END IF;
  RETURN '{"acquired":false}';
 ELSIF _action='issue_uncertain' THEN
  UPDATE public.payment_sandbox_orders SET issue_state=CASE WHEN payment_key IS NULL THEN 'uncertain' ELSE issue_state END,last_error_code='issuance_uncertain',next_retry_at=now()+interval '30 seconds' WHERE order_id=o.order_id;
  RETURN '{}';
 ELSIF _action='issue_save' THEN
  IF (_payload->>'secretHash')!~'^[a-f0-9]{64}$' OR (_payload->>'paymentKey') IS NULL OR (o.payment_key IS NOT NULL AND o.payment_key<>_payload->>'paymentKey') THEN RAISE EXCEPTION 'Invalid issuance'; END IF;
  INSERT INTO private.payment_sandbox_secrets VALUES(o.order_id,_payload->>'secretHash') ON CONFLICT(order_id) DO UPDATE SET secret_hash=EXCLUDED.secret_hash;
  UPDATE public.payment_sandbox_orders SET payment_key=_payload->>'paymentKey',issue_state='issued',account_label=_payload->>'accountLabel',last_error_code=NULL WHERE order_id=o.order_id;
  INSERT INTO public.payment_sandbox_audit(order_id,action) VALUES(o.order_id,'account_issued');
  RETURN '{}';
 ELSIF _action='receive' THEN
  INSERT INTO public.payment_sandbox_events(order_id,fingerprint,event_type,transaction_key) VALUES(o.order_id,_payload->>'fingerprint',_payload->>'eventType',_payload->>'transactionKey')
   ON CONFLICT(fingerprint) DO UPDATE SET fingerprint=EXCLUDED.fingerprint RETURNING id INTO event_id;
  UPDATE public.payment_sandbox_orders SET last_received_at=now() WHERE order_id=o.order_id;
  RETURN jsonb_build_object('id',event_id);
 ELSIF _action='claim' THEN
  IF EXISTS(SELECT 1 FROM public.payment_sandbox_events WHERE id=nullif(_payload->>'eventId','')::uuid AND order_id=o.order_id AND state='processed') THEN RETURN NULL; END IF;
  IF o.lease_until>now() OR (o.last_checked_at>now()-interval '5 seconds' AND coalesce(_payload->>'eventId','')='') THEN RETURN NULL; END IF;
  token:=gen_random_uuid(); UPDATE public.payment_sandbox_orders SET lease_token=token,lease_until=now()+interval '30 seconds',
   lease_event_ids=ARRAY(SELECT id FROM public.payment_sandbox_events WHERE order_id=o.order_id AND state='pending') WHERE order_id=o.order_id;
  RETURN jsonb_build_object('order',to_jsonb(o),'token',token);
 ELSIF _action='fail' THEN
  IF o.lease_token::text IS DISTINCT FROM _payload->>'token' THEN RETURN '{}'; END IF;
  UPDATE public.payment_sandbox_orders SET lease_token=NULL,lease_until=NULL,last_error_code=left(_payload->>'code',80),next_retry_at=now()+interval '30 seconds' WHERE order_id=o.order_id;
  UPDATE public.payment_sandbox_events SET attempts=attempts+1,error_code=left(_payload->>'code',80) WHERE order_id=o.order_id AND state='pending';
  INSERT INTO public.payment_sandbox_audit(order_id,action,detail) VALUES(o.order_id,'retry_required',jsonb_build_object('code',left(_payload->>'code',80)));
  RETURN '{}';
 ELSIF _action='apply' THEN
  IF o.lease_token::text IS DISTINCT FROM _payload->>'token' OR o.version<>(_payload->>'version')::integer OR o.lease_until<now() THEN RAISE EXCEPTION 'Stale verification lease'; END IF;
  IF EXISTS(SELECT 1 FROM private.payment_simulator_ledger WHERE order_id=o.order_id AND fail_apply) THEN RAISE EXCEPTION 'Simulated database failure'; END IF;
  IF o.payment_key IS NULL THEN
   IF (_payload->>'secretHash')!~'^[a-f0-9]{64}$' THEN RAISE EXCEPTION 'Missing callback secret'; END IF;
   INSERT INTO private.payment_sandbox_secrets VALUES(o.order_id,_payload->>'secretHash') ON CONFLICT DO NOTHING;
  ELSIF o.payment_key<>_payload->>'paymentKey' THEN RAISE EXCEPTION 'Payment key mismatch'; END IF;
  IF (_payload->>'totalAmount')::integer<>o.expected_amount THEN RAISE EXCEPTION 'Amount mismatch'; END IF;
  status_value:=_payload->>'status'; balance:=(_payload->>'balanceAmount')::integer;
  IF status_value NOT IN ('WAITING_FOR_DEPOSIT','DONE','PARTIAL_CANCELED','CANCELED','ABORTED','EXPIRED') OR balance<0 OR balance>o.expected_amount THEN RAISE EXCEPTION 'Invalid verified snapshot'; END IF;
  changed:=o.snapshot_hash IS DISTINCT FROM _payload->>'snapshotHash'; exc:=NULL;
  INSERT INTO private.payment_sandbox_write_context VALUES(pg_backend_pid(),txid_current()) ON CONFLICT DO NOTHING;
  IF changed THEN
   IF status_value='DONE' THEN
    IF b.status='cancelled' OR b.payment_due_at<=now() OR (b.booking_date+b.booking_time) AT TIME ZONE 'Asia/Seoul'<=now() THEN
     exc:='late_deposit_review';
    ELSE
     UPDATE public.bookings SET paid_at=coalesce(paid_at,(_payload->>'approvedAt')::timestamptz),payment_status='paid',status=CASE WHEN status='completed' THEN status ELSE 'confirmed'::public.booking_status END,
      confirmation_basis=CASE WHEN o.environment='simulation' THEN 'simulator_verified' ELSE 'provider_verified' END,payment_key=_payload->>'paymentKey' WHERE id=b.id;
    END IF;
   ELSIF status_value IN ('PARTIAL_CANCELED','CANCELED') THEN
    UPDATE public.bookings SET payment_status=CASE WHEN status_value='CANCELED' THEN CASE WHEN paid_at IS NULL THEN 'unpaid'::public.payment_status ELSE 'refunded'::public.payment_status END ELSE payment_status END,
     refund_amount=(_payload->>'canceledAmount')::integer,refunded_at=CASE WHEN status_value='CANCELED' AND paid_at IS NOT NULL AND _payload->>'refundStatus'='COMPLETED' THEN coalesce(refunded_at,now()) ELSE refunded_at END,
     status=CASE WHEN status_value='CANCELED' AND status<>'completed' THEN 'cancelled'::public.booking_status ELSE status END,
     cancelled_at=CASE WHEN status_value='CANCELED' AND status<>'completed' THEN coalesce(cancelled_at,now()) ELSE cancelled_at END WHERE id=b.id;
    IF status_value='PARTIAL_CANCELED' THEN exc:='partial_cancel_review'; END IF;
   ELSIF status_value='WAITING_FOR_DEPOSIT' AND o.first_deposit_at IS NOT NULL THEN
    exc:='deposit_reversed_review';
    UPDATE public.bookings SET payment_status='unpaid',status=CASE WHEN status='confirmed' THEN 'pending_payment'::public.booking_status ELSE status END WHERE id=b.id;
   END IF;
  END IF;
  DELETE FROM private.payment_sandbox_write_context WHERE backend=pg_backend_pid() AND transaction_id=txid_current();
  UPDATE public.payment_sandbox_orders SET payment_key=_payload->>'paymentKey',issue_state='issued',provider_status=status_value,balance_amount=balance,refund_status=_payload->>'refundStatus',
   snapshot_hash=_payload->>'snapshotHash',version=version+1,first_deposit_at=CASE WHEN status_value IN ('DONE','PARTIAL_CANCELED') THEN coalesce(first_deposit_at,(_payload->>'approvedAt')::timestamptz) ELSE first_deposit_at END,
   exception_code=CASE WHEN changed THEN exc ELSE exception_code END,last_verified_at=now(),last_checked_at=now(),last_processed_at=now(),last_error_code=NULL,
   account_label=coalesce(_payload->>'accountLabel',account_label),lease_token=NULL,lease_until=NULL,next_retry_at=now()+interval '5 minutes' WHERE order_id=o.order_id;
  -- A receipt arriving while the provider GET is in flight was not covered by
  -- that snapshot. Leave it durable/pending rather than incorrectly consuming
  -- a newer deposit event with an older WAITING_FOR_DEPOSIT response.
  UPDATE public.payment_sandbox_events SET state='processed',processed_at=now(),error_code=NULL WHERE order_id=o.order_id AND state='pending' AND id=ANY(o.lease_event_ids);
  IF EXISTS(SELECT 1 FROM public.payment_sandbox_events WHERE order_id=o.order_id AND state='pending') THEN
   UPDATE public.payment_sandbox_orders SET next_retry_at=now() WHERE order_id=o.order_id;
  END IF;
  INSERT INTO public.payment_sandbox_audit(order_id,action,detail) VALUES(o.order_id,CASE WHEN changed THEN 'verified_state_applied' ELSE 'verified_duplicate' END,jsonb_build_object('status',status_value,'balance',balance,'exception',exc));
  RETURN jsonb_build_object('changed',changed,'exception',exc);
 ELSIF _action='sim_issue' AND o.environment='simulation' THEN
  p:=jsonb_build_object('orderId',o.order_id,'paymentKey','simkey_'||o.order_id,'mId',o.merchant_id,'currency','KRW','totalAmount',o.expected_amount,'balanceAmount',o.expected_amount,
   'status','WAITING_FOR_DEPOSIT','method','가상계좌','approvedAt',NULL,'lastTransactionKey','issue_'||o.order_id,'secret',gen_random_uuid()::text,
   'virtualAccount',jsonb_build_object('accountNumber','LOCAL-SIM-'||right(o.order_id,8),'bankCode','LOCAL','dueDate',now()+interval '24 hours'),'cancels','[]'::jsonb);
  INSERT INTO private.payment_simulator_ledger(order_id,payment) VALUES(o.order_id,p) ON CONFLICT DO NOTHING;
  RETURN (SELECT payment FROM private.payment_simulator_ledger WHERE order_id=o.order_id);
 ELSIF _action='sim_get' AND o.environment='simulation' THEN
  IF EXISTS(SELECT 1 FROM private.payment_simulator_ledger WHERE order_id=o.order_id AND fail_lookup) THEN RAISE EXCEPTION 'Simulated provider failure'; END IF;
  SELECT payment INTO p FROM private.payment_simulator_ledger WHERE order_id=o.order_id;
  IF p IS NULL THEN RAISE EXCEPTION 'Simulated provider order missing'; END IF; RETURN p;
 ELSIF _action='sim_inject' AND o.environment='simulation' THEN
  SELECT payment INTO p FROM private.payment_simulator_ledger WHERE order_id=o.order_id FOR UPDATE;
  IF p IS NULL THEN RAISE EXCEPTION 'Issue an account first'; END IF;
  IF _payload->>'scenario' IN ('provider_failure','db_failure','clear_faults') THEN
   UPDATE private.payment_simulator_ledger SET fail_lookup=(_payload->>'scenario'='provider_failure'),fail_apply=(_payload->>'scenario'='db_failure') WHERE order_id=o.order_id;
  ELSIF _payload->>'scenario' IN ('deposit','missing_webhook') THEN
   IF p->>'status'<>'WAITING_FOR_DEPOSIT' THEN RAISE EXCEPTION 'Simulator deposit requires waiting account'; END IF;
   p:=p||jsonb_build_object('status','DONE','approvedAt',now(),'lastTransactionKey',gen_random_uuid()::text);
  ELSIF _payload->>'scenario' IN ('cancel','partial_cancel') THEN
   balance:=(p->>'balanceAmount')::integer; n:=CASE WHEN _payload->>'scenario'='cancel' THEN balance ELSE (_payload->>'amount')::integer END;
   IF p->>'status' NOT IN ('DONE','PARTIAL_CANCELED') OR n IS NULL OR n<=0 OR n>balance OR (_payload->>'scenario'='partial_cancel' AND n=balance) THEN RAISE EXCEPTION 'Invalid simulated cancellation'; END IF;
   token:=gen_random_uuid(); p:=p||jsonb_build_object('status',CASE WHEN n=balance THEN 'CANCELED' ELSE 'PARTIAL_CANCELED' END,'balanceAmount',balance-n,'lastTransactionKey',token,
    'cancels',coalesce(p->'cancels','[]')||jsonb_build_array(jsonb_build_object('transactionKey',token,'cancelAmount',n,'cancelStatus','DONE')));
  ELSIF _payload->>'scenario'='deposit_error' THEN
   IF p->>'status'<>'DONE' THEN RAISE EXCEPTION 'Deposit error requires DONE'; END IF;
   p:=p||jsonb_build_object('status','WAITING_FOR_DEPOSIT','lastTransactionKey',gen_random_uuid()::text);
  ELSE RAISE EXCEPTION 'Unsupported simulator scenario'; END IF;
  UPDATE private.payment_simulator_ledger SET payment=p WHERE order_id=o.order_id;
  INSERT INTO public.payment_sandbox_audit(order_id,action,detail) VALUES(o.order_id,'simulated_provider_event',jsonb_build_object('scenario',_payload->>'scenario'));
  RETURN jsonb_build_object('orderId',o.order_id,'transactionKey',p->>'lastTransactionKey','status',p->>'status','createdAt',now(),'secret',p->>'secret');
 END IF;
 RAISE EXCEPTION 'Unsupported internal action';
END $$;
REVOKE ALL ON FUNCTION public.payment_sandbox_backend(text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.payment_sandbox_backend(text,text,jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.get_booking_ops_stats(_from date,_to date,_statuses text[] DEFAULT NULL)
RETURNS TABLE(total_bookings bigint,total_guests bigint,confirmed_bookings bigint,completed_bookings bigint,cancelled_bookings bigint,pending_bookings bigint,
 unpaid_bookings bigint,unpaid_amount bigint,paid_amount bigint,confirm_rate numeric,refunded_bookings bigint,refunded_amount bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 WITH scoped AS (SELECT b.* FROM public.bookings b WHERE (public.has_role(auth.uid(),'admin') OR public.has_role(auth.uid(),'ops_viewer'))
  AND b.payment_environment='live' AND b.booking_date>=_from AND b.booking_date<=_to AND (_statuses IS NULL OR b.status::text=ANY(_statuses)))
 SELECT count(*)::bigint,coalesce(sum(party_size),0)::bigint,count(*) FILTER(WHERE status='confirmed')::bigint,count(*) FILTER(WHERE status='completed')::bigint,
 count(*) FILTER(WHERE status='cancelled')::bigint,count(*) FILTER(WHERE status='pending_payment')::bigint,
 count(*) FILTER(WHERE payment_status='unpaid' AND status<>'cancelled')::bigint,coalesce(sum(price) FILTER(WHERE payment_status='unpaid' AND status<>'cancelled'),0)::bigint,
 coalesce(sum(price) FILTER(WHERE payment_status='paid'),0)::bigint,CASE WHEN count(*) FILTER(WHERE status<>'cancelled')=0 THEN 0 ELSE round(100.0*count(*) FILTER(WHERE status IN ('confirmed','completed'))/count(*) FILTER(WHERE status<>'cancelled'),1) END,
 count(*) FILTER(WHERE payment_status='refunded')::bigint,coalesce(sum(coalesce(refund_amount,0)) FILTER(WHERE payment_status='refunded'),0)::bigint FROM scoped;
$$;
CREATE OR REPLACE FUNCTION public.list_booking_ops_rows(_from date,_to date,_statuses text[] DEFAULT NULL,_limit integer DEFAULT 200)
RETURNS TABLE(id uuid,booking_date date,booking_time time,duration_min integer,party_size integer,price integer,status text,paid_at timestamptz,depositor_name text,
 tarotist_name text,created_at timestamptz,payment_status text,refund_amount integer,refunded_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT b.id,b.booking_date,b.booking_time,b.duration_min,b.party_size,b.price,b.status::text,b.paid_at,b.depositor_name,t.name,b.created_at,b.payment_status::text,b.refund_amount,b.refunded_at
 FROM public.bookings b LEFT JOIN public.tarotists t ON t.id=b.tarotist_id
 WHERE (public.has_role(auth.uid(),'admin') OR public.has_role(auth.uid(),'ops_viewer')) AND b.payment_environment='live'
 AND b.booking_date>=_from AND b.booking_date<=_to AND (_statuses IS NULL OR b.status::text=ANY(_statuses))
 ORDER BY b.booking_date DESC,b.booking_time DESC LIMIT greatest(1,least(coalesce(_limit,200),1000));
$$;
CREATE OR REPLACE FUNCTION public.list_unpaid_aging(_days integer DEFAULT 30)
RETURNS TABLE(id uuid,booking_date date,booking_time time,price integer,status text,payment_status text,created_at timestamptz,payment_due_at timestamptz,
 paid_at timestamptz,auto_cancelled_at timestamptz,cancel_reason text,depositor_name text,tarotist_name text,hours_to_resolution numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT b.id,b.booking_date,b.booking_time,b.price,b.status::text,b.payment_status::text,b.created_at,b.payment_due_at,b.paid_at,b.auto_cancelled_at,b.cancel_reason,b.depositor_name,t.name,
 round(extract(epoch FROM (coalesce(b.auto_cancelled_at,b.cancelled_at,b.paid_at,now())-b.created_at))/3600.0,2)
 FROM public.bookings b LEFT JOIN public.tarotists t ON t.id=b.tarotist_id
 WHERE (public.has_role(auth.uid(),'admin') OR public.has_role(auth.uid(),'ops_viewer')) AND b.payment_environment='live'
 AND b.created_at>=now()-make_interval(days=>greatest(1,least(coalesce(_days,30),365))) AND (b.payment_due_at IS NOT NULL OR b.payment_status='unpaid')
 ORDER BY b.created_at DESC LIMIT 500;
$$;
REVOKE ALL ON FUNCTION public.get_booking_ops_stats(date,date,text[]),public.list_booking_ops_rows(date,date,text[],integer),public.list_unpaid_aging(integer) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.get_booking_ops_stats(date,date,text[]),public.list_booking_ops_rows(date,date,text[],integer),public.list_unpaid_aging(integer) TO authenticated;

-- Keep synthetic creation, reversals and expiry out of legacy operational events.
CREATE OR REPLACE FUNCTION public.notify_booking_created()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _due timestamptz;
  _pay record;
  _body text;
  _tname text;
  _admin_body text;
  _contact text;
BEGIN
  -- A synthetic booking is created before its immutable payment order. Prevent
  -- the existing main-account instruction and live ops event at that point.
  IF NEW.payment_environment <> 'live' OR (
    EXISTS(SELECT 1 FROM private.payment_sandbox_config WHERE enabled)
    AND EXISTS(SELECT 1 FROM private.payment_sandbox_users WHERE user_id=NEW.user_id)
  ) THEN
    INSERT INTO public.notifications(user_id,title,body,type,booking_id)
    VALUES(NEW.user_id,'테스트 예약 접수','격리된 테스트 예약입니다. 실제 돈을 송금하지 마세요.','payment_sandbox_booking',NEW.id);
    RETURN NEW;
  END IF;
  INSERT INTO public.ops_dashboard_events (event_type, occurred_at)
  VALUES ('booking_created', now());

  _due := COALESCE(NEW.payment_due_at, NEW.created_at + interval '24 hours');

  SELECT bank_name, account_number, account_holder
    INTO _pay
  FROM public.payment_settings
  WHERE is_active = true
  ORDER BY updated_at DESC
  LIMIT 1;

  SELECT name INTO _tname FROM public.tarotists WHERE id = NEW.tarotist_id;

  _contact := COALESCE(NEW.contact_phone, (SELECT phone FROM public.profiles WHERE user_id = NEW.user_id));

  _body := to_char(NEW.booking_date, 'YYYY-MM-DD') || ' ' || to_char(NEW.booking_time, 'HH24:MI')
    || ' · ' || NEW.party_size || '명 · ' || NEW.price || '원';

  INSERT INTO public.notifications (user_id, title, body, type, booking_id)
  VALUES (NEW.user_id, '예약이 접수됐어요', _body, 'booking', NEW.id);

  IF NEW.payment_status IS DISTINCT FROM 'paid'::payment_status THEN
    INSERT INTO public.notifications (user_id, title, body, type, booking_id)
    VALUES (
      NEW.user_id,
      '입금 안내',
      NEW.price || '원을 '
        || to_char(_due AT TIME ZONE 'Asia/Seoul', 'YYYY-MM-DD HH24:MI')
        || '까지 입금해 주세요.'
        || CASE WHEN _pay.account_number IS NOT NULL
             THEN ' 입금 계좌: ' || _pay.bank_name || ' ' || _pay.account_number
                  || ' (예금주 ' || _pay.account_holder || ')'
             ELSE '' END
        || CASE WHEN _contact IS NOT NULL
             THEN ' 안내 연락처: ' || _contact || '.'
             ELSE ' 연락처가 등록되지 않았어요. 마이페이지에서 연락처를 저장해 주세요.' END
        || ' 기한이 지나면 예약이 자동으로 확정되지 않을 수 있어요.',
      'payment',
      NEW.id
    );
  END IF;

  _admin_body := COALESCE(_tname || ' · ', '') || _body
    || CASE WHEN _contact IS NOT NULL THEN ' · 연락처 ' || _contact ELSE '' END
    || CASE WHEN NEW.payment_status IS DISTINCT FROM 'paid'::payment_status
         THEN ' · 입금 기한 ' || to_char(_due AT TIME ZONE 'Asia/Seoul', 'MM-DD HH24:MI')
         ELSE '' END;

  INSERT INTO public.notifications (user_id, title, body, type, booking_id)
  SELECT DISTINCT ur.user_id, '새 예약이 접수됐어요', _admin_body, 'ops_booking', NEW.id
  FROM public.user_roles ur
  WHERE ur.role IN ('admin'::app_role, 'ops_viewer'::app_role)
    AND ur.user_id IS DISTINCT FROM NEW.user_id;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.notify_booking_pending_payment()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _due timestamptz;
  _tname text;
  _body text;
BEGIN
  IF NEW.payment_environment <> 'live' THEN RETURN NEW; END IF;
  IF NEW.payment_status <> 'unpaid'::payment_status
     OR OLD.payment_status IS NOT DISTINCT FROM NEW.payment_status THEN
    RETURN NEW;
  END IF;

  INSERT INTO public.ops_dashboard_events (event_type, occurred_at)
  VALUES ('booking_pending_payment', now());

  _due := COALESCE(NEW.payment_due_at, NEW.created_at + interval '24 hours');
  SELECT name INTO _tname FROM public.tarotists WHERE id = NEW.tarotist_id;

  _body := COALESCE(_tname || ' · ', '')
    || to_char(NEW.booking_date, 'YYYY-MM-DD') || ' ' || to_char(NEW.booking_time, 'HH24:MI')
    || ' · ' || NEW.party_size || '명 · ' || NEW.price || '원 · 입금 기한 '
    || to_char(_due AT TIME ZONE 'Asia/Seoul', 'MM-DD HH24:MI');

  INSERT INTO public.notifications (user_id, title, body, type, booking_id)
  SELECT DISTINCT ur.user_id, '입금 대기 예약이 있어요', _body, 'ops_booking', NEW.id
  FROM public.user_roles ur
  WHERE ur.role IN ('admin'::app_role, 'ops_viewer'::app_role);

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.notify_overdue_unpaid_bookings()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  r record;
  t_name text;
  notified_count integer := 0;
  warn_window interval := interval '6 hours';
BEGIN
  FOR r IN
    SELECT b.id, b.user_id, b.tarotist_id, b.booking_date, b.booking_time,
           b.party_size, b.price, b.payment_due_at
    FROM public.bookings b
    WHERE b.payment_environment = 'live' AND b.payment_status = 'unpaid'
      AND b.status <> 'cancelled'
      AND b.payment_due_at IS NOT NULL
      AND b.payment_due_at > now()
      AND b.payment_due_at <= now() + warn_window
      AND b.due_soon_notified_at IS NULL
    FOR UPDATE SKIP LOCKED
  LOOP
    SELECT name INTO t_name FROM public.tarotists WHERE id = r.tarotist_id;

    INSERT INTO public.ops_dashboard_events (event_type, occurred_at)
    VALUES ('booking_due_soon', now());

    INSERT INTO public.notifications (user_id, title, body, type, booking_id)
    SELECT DISTINCT ur.user_id,
           '입금 기한 임박 예약',
           format('%s %s · %s · %s명 · %s원 — 입금 기한 %s (약 %s시간 남음)',
                  r.booking_date, to_char(r.booking_time, 'HH24:MI'),
                  coalesce(t_name, '상담사'), r.party_size,
                  to_char(r.price, 'FM999,999,999'),
                  to_char(r.payment_due_at, 'MM-DD HH24:MI'),
                  greatest(0, round(extract(epoch from (r.payment_due_at - now())) / 3600.0))),
           'ops_booking',
           r.id
    FROM public.user_roles ur
    WHERE ur.role IN ('admin', 'ops_viewer');

    INSERT INTO public.notifications (user_id, title, body, type, booking_id)
    VALUES (r.user_id,
            '입금 기한이 곧 마감됩니다',
            format('%s %s 예약(%s원)의 입금 기한은 %s까지입니다. 기한 내 입금하지 않으면 예약이 취소될 수 있어요.',
                   r.booking_date, to_char(r.booking_time, 'HH24:MI'),
                   to_char(r.price, 'FM999,999,999'),
                   to_char(r.payment_due_at, 'MM-DD HH24:MI')),
            'booking_due_soon',
            r.id);

    UPDATE public.bookings SET due_soon_notified_at = now() WHERE id = r.id;
    notified_count := notified_count + 1;
  END LOOP;

  FOR r IN
    SELECT b.id, b.user_id, b.tarotist_id, b.booking_date, b.booking_time,
           b.party_size, b.price, b.payment_due_at
    FROM public.bookings b
    WHERE b.payment_environment = 'live' AND b.payment_status = 'unpaid'
      AND b.status <> 'cancelled'
      AND b.payment_due_at IS NOT NULL
      AND b.payment_due_at < now()
      AND b.overdue_notified_at IS NULL
    FOR UPDATE SKIP LOCKED
  LOOP
    SELECT name INTO t_name FROM public.tarotists WHERE id = r.tarotist_id;

    INSERT INTO public.ops_dashboard_events (event_type, occurred_at)
    VALUES ('booking_overdue', now());

    INSERT INTO public.notifications (user_id, title, body, type, booking_id)
    SELECT DISTINCT ur.user_id,
           '입금 기한 경과 예약',
           format('%s %s · %s · %s명 · %s원 — 입금 기한(%s)이 지났습니다.',
                  r.booking_date, to_char(r.booking_time, 'HH24:MI'),
                  coalesce(t_name, '상담사'), r.party_size,
                  to_char(r.price, 'FM999,999,999'),
                  to_char(r.payment_due_at, 'MM-DD HH24:MI')),
           'ops_booking',
           r.id
    FROM public.user_roles ur
    WHERE ur.role IN ('admin', 'ops_viewer');

    INSERT INTO public.notifications (user_id, title, body, type, booking_id)
    VALUES (r.user_id,
            '입금 기한이 지났습니다',
            format('%s %s 예약(%s원)의 입금 기한이 지났습니다. 입금 후 상담이 확정됩니다. 문의가 필요하면 연락 주세요.',
                   r.booking_date, to_char(r.booking_time, 'HH24:MI'),
                   to_char(r.price, 'FM999,999,999')),
            'booking_overdue',
            r.id);

    UPDATE public.bookings SET overdue_notified_at = now() WHERE id = r.id;
    notified_count := notified_count + 1;
  END LOOP;

  RETURN notified_count;
END;
$function$;

CREATE OR REPLACE FUNCTION public.cancel_overdue_unpaid_bookings(_grace_hours integer DEFAULT 24)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  r record;
  t_name text;
  cancelled_count integer := 0;
  grace interval := make_interval(hours => GREATEST(COALESCE(_grace_hours, 0), 0));
BEGIN
  FOR r IN
    SELECT b.id, b.user_id, b.tarotist_id, b.booking_date, b.booking_time,
           b.party_size, b.price, b.payment_due_at, b.payment_environment
    FROM public.bookings b
    WHERE b.payment_status = 'unpaid'
      AND b.status <> 'cancelled'
      AND COALESCE(b.payment_due_at, b.created_at + interval '24 hours') + grace < now()
    FOR UPDATE SKIP LOCKED
  LOOP
    SELECT name INTO t_name FROM public.tarotists WHERE id = r.tarotist_id;

    UPDATE public.bookings
    SET status = 'cancelled',
        cancelled_at = now(),
        pending_reschedule_date = NULL, pending_reschedule_time = NULL,
        reschedule_requested_at = NULL, reschedule_status = NULL,
        auto_cancelled_at = now(),
        refund_policy_applied = COALESCE(refund_policy_applied, 'auto_cancel_unpaid')
    WHERE id = r.id;

    IF r.payment_environment <> 'live' THEN
      INSERT INTO public.notifications(user_id,title,body,type,booking_id)
      VALUES(r.user_id,'테스트 예약 자동 취소','테스트 예약의 입금 기한이 지났습니다. 실제 환불이 실행된 것은 아닙니다.','payment_sandbox_booking',r.id);
      cancelled_count := cancelled_count + 1;
      CONTINUE;
    END IF;
    INSERT INTO public.ops_dashboard_events (event_type, occurred_at)
    VALUES ('booking_auto_cancelled', now());

    INSERT INTO public.notifications (user_id, title, body, type, booking_id)
    SELECT DISTINCT ur.user_id,
           '미결제 예약 자동 취소',
           format('%s %s · %s · %s명 · %s원 — 입금 기한 경과로 자동 취소되었습니다.',
                  r.booking_date, to_char(r.booking_time, 'HH24:MI'),
                  coalesce(t_name, '상담사'), r.party_size,
                  to_char(r.price, 'FM999,999,999')),
           'ops_booking',
           r.id
    FROM public.user_roles ur
    WHERE ur.role IN ('admin', 'ops_viewer');

    INSERT INTO public.notifications (user_id, title, body, type, booking_id)
    VALUES (r.user_id,
            '예약이 자동 취소되었습니다',
            format('%s %s 예약(%s원)이 입금 기한 경과로 자동 취소되었습니다. 다시 예약하시려면 예약 화면에서 새로 신청해 주세요.',
                   r.booking_date, to_char(r.booking_time, 'HH24:MI'),
                   to_char(r.price, 'FM999,999,999')),
            'booking_cancelled',
            r.id);

    cancelled_count := cancelled_count + 1;
  END LOOP;
  RETURN cancelled_count;
END;
$$;
COMMIT;
