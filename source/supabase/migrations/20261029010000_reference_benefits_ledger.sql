-- Test-only benefit accounting. Installation enables nothing and issues nothing.
-- A verified isolated environment must explicitly allow tests and list its synthetic users.
-- No balances in this ledger can pay for bookings, be charged, or be transferred.
BEGIN;
CREATE TABLE private.benefit_settings(singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),allow_test boolean NOT NULL DEFAULT false,active_policy uuid,revision integer NOT NULL DEFAULT 1);
INSERT INTO private.benefit_settings(singleton) VALUES(true);
CREATE TABLE private.benefit_test_participants(user_id uuid PRIMARY KEY REFERENCES auth.users(id));
CREATE TABLE private.benefit_policies(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),version integer NOT NULL UNIQUE CHECK(version>0),
 title text NOT NULL CHECK(char_length(btrim(title)) BETWEEN 1 AND 80),
 attendance_points integer NOT NULL CHECK(attendance_points BETWEEN 1 AND 1000),
 coupon_cost integer NOT NULL CHECK(coupon_cost BETWEEN 1 AND 100000),
 total_stock integer NOT NULL CHECK(total_stock BETWEEN 1 AND 10000),
 per_user_limit integer NOT NULL CHECK(per_user_limit BETWEEN 1 AND 20),
 valid_days integer NOT NULL CHECK(valid_days BETWEEN 1 AND 365),
 created_by uuid NOT NULL REFERENCES auth.users(id),created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE private.benefit_settings ADD FOREIGN KEY(active_policy) REFERENCES private.benefit_policies(id);
CREATE TABLE private.benefit_wallets(user_id uuid PRIMARY KEY REFERENCES auth.users(id),balance integer NOT NULL DEFAULT 0 CHECK(balance BETWEEN 0 AND 100000000));
CREATE TABLE private.benefit_attendance(user_id uuid NOT NULL REFERENCES auth.users(id),day date NOT NULL,policy_id uuid NOT NULL REFERENCES private.benefit_policies(id),points integer NOT NULL CHECK(points>0),created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(user_id,day));
CREATE TABLE private.benefit_coupons(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),owner_id uuid NOT NULL REFERENCES auth.users(id),policy_id uuid NOT NULL REFERENCES private.benefit_policies(id),
 cost integer NOT NULL CHECK(cost>0),status text NOT NULL DEFAULT 'available' CHECK(status IN('available','used','returned')),
 revision integer NOT NULL DEFAULT 1,issued_at timestamptz NOT NULL DEFAULT now(),expires_at timestamptz NOT NULL,updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE private.benefit_events(
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,actor_id uuid NOT NULL REFERENCES auth.users(id),owner_id uuid REFERENCES auth.users(id),
 kind text NOT NULL CHECK(kind IN('policy_created','policy_selected','policy_paused','attendance','exchange','use','undo_use','return')),
 policy_id uuid REFERENCES private.benefit_policies(id),coupon_id uuid REFERENCES private.benefit_coupons(id),
 points integer NOT NULL DEFAULT 0,balance_after integer,created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON private.benefit_events(owner_id,id DESC);
CREATE INDEX ON private.benefit_coupons(owner_id,issued_at DESC);
ALTER TABLE private.benefit_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.benefit_test_participants ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.benefit_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.benefit_wallets ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.benefit_attendance ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.benefit_coupons ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.benefit_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.benefit_settings,private.benefit_test_participants,private.benefit_policies,private.benefit_wallets,private.benefit_attendance,private.benefit_coupons,private.benefit_events FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON SEQUENCE private.benefit_events_id_seq FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.benefit_actor(_admin boolean DEFAULT false) RETURNS uuid LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.support_require_user();
BEGIN
 IF _admin THEN PERFORM private.support_require_admin();END IF;
 IF NOT EXISTS(SELECT 1 FROM private.benefit_settings WHERE singleton AND allow_test) THEN RAISE EXCEPTION 'BENEFIT_UNAVAILABLE';END IF;
 IF NOT _admin AND NOT EXISTS(SELECT 1 FROM private.benefit_test_participants WHERE user_id=actor) THEN RAISE EXCEPTION 'BENEFIT_UNAVAILABLE';END IF;
 RETURN actor;
END $$;
CREATE FUNCTION private.benefit_policy_json(p private.benefit_policies) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('id',p.id,'version',p.version,'title',p.title,'attendancePoints',p.attendance_points,'couponCost',p.coupon_cost,'totalStock',p.total_stock,'perUserLimit',p.per_user_limit,'validDays',p.valid_days,'createdAt',p.created_at)
$$;
CREATE FUNCTION public.benefit_dashboard(_page integer DEFAULT 1) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.support_require_user();p private.benefit_policies;coupons jsonb;events jsonb;total integer;balance integer;
BEGIN
 IF _page IS NULL OR _page NOT BETWEEN 1 AND 10000 THEN RAISE EXCEPTION 'BENEFIT_INVALID';END IF;
 IF NOT EXISTS(SELECT 1 FROM private.benefit_settings WHERE singleton AND allow_test) OR NOT EXISTS(SELECT 1 FROM private.benefit_test_participants WHERE user_id=actor) THEN RETURN jsonb_build_object('available',false,'testMode',true);END IF;
 SELECT v.* INTO p FROM private.benefit_policies v JOIN private.benefit_settings s ON s.active_policy=v.id WHERE s.singleton;
 SELECT w.balance INTO balance FROM private.benefit_wallets w WHERE user_id=actor;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',c.id,'title',v.title,'policyVersion',v.version,'cost',c.cost,'status',CASE WHEN c.status='available' AND c.expires_at<=now() THEN 'expired' ELSE c.status END,'revision',c.revision,'expiresAt',c.expires_at,'issuedAt',c.issued_at) ORDER BY c.issued_at DESC,c.id),'[]') INTO coupons FROM private.benefit_coupons c JOIN private.benefit_policies v ON v.id=c.policy_id WHERE c.owner_id=actor;
 SELECT count(*) INTO total FROM private.benefit_events WHERE owner_id=actor;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',e.id,'kind',e.kind,'points',e.points,'balanceAfter',e.balance_after,'createdAt',e.created_at,'policyVersion',v.version) ORDER BY e.id DESC),'[]') INTO events FROM(SELECT * FROM private.benefit_events WHERE owner_id=actor ORDER BY id DESC LIMIT 20 OFFSET (_page-1)*20)e LEFT JOIN private.benefit_policies v ON v.id=e.policy_id;
 RETURN jsonb_build_object('available',true,'testMode',true,'policy',CASE WHEN p.id IS NOT NULL THEN private.benefit_policy_json(p) END,'balance',COALESCE(balance,0),'attendedToday',EXISTS(SELECT 1 FROM private.benefit_attendance WHERE user_id=actor AND day=(now() AT TIME ZONE 'Asia/Seoul')::date),'day',(now() AT TIME ZONE 'Asia/Seoul')::date,'coupons',coupons,'events',events,'total',total,'page',_page,'size',20,'stockRemaining',CASE WHEN p.id IS NOT NULL THEN greatest(0,p.total_stock-(SELECT count(*) FROM private.benefit_coupons WHERE policy_id=p.id)) END,'myPolicyIssued',CASE WHEN p.id IS NOT NULL THEN (SELECT count(*) FROM private.benefit_coupons WHERE policy_id=p.id AND owner_id=actor) ELSE 0 END);
END $$;
CREATE FUNCTION public.benefit_attend(_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.benefit_actor();p private.benefit_policies;cached jsonb;balance integer;v_day date:=(now() AT TIME ZONE 'Asia/Seoul')::date;
BEGIN
 cached:=private.support_cached_request(_request_id,'benefit_attend','{}');IF cached IS NOT NULL THEN RETURN cached;END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('benefit-wallet:'||actor::text,0));
 IF EXISTS(SELECT 1 FROM private.benefit_attendance a WHERE a.user_id=actor AND a.day=v_day) THEN RAISE EXCEPTION 'BENEFIT_ALREADY_ATTENDED';END IF;
 SELECT v.* INTO p FROM private.benefit_policies v JOIN private.benefit_settings s ON s.active_policy=v.id WHERE s.singleton;
 IF p.id IS NULL THEN RAISE EXCEPTION 'BENEFIT_PAUSED';END IF;
 INSERT INTO private.benefit_wallets(user_id) VALUES(actor) ON CONFLICT DO NOTHING;
 UPDATE private.benefit_wallets w SET balance=w.balance+p.attendance_points WHERE user_id=actor RETURNING w.balance INTO balance;
 INSERT INTO private.benefit_attendance(user_id,day,policy_id,points) VALUES(actor,v_day,p.id,p.attendance_points);
 INSERT INTO private.benefit_events(actor_id,owner_id,kind,policy_id,points,balance_after) VALUES(actor,actor,'attendance',p.id,p.attendance_points,balance);
 RETURN private.support_finish_request(_request_id,'benefit_attend','{}',jsonb_build_object('balance',balance,'day',v_day));
END $$;
CREATE FUNCTION public.benefit_exchange(_policy_id uuid,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.benefit_actor();p private.benefit_policies;c private.benefit_coupons;payload jsonb:=jsonb_build_object('policyId',_policy_id);cached jsonb;balance integer;
BEGIN
 IF _policy_id IS NULL THEN RAISE EXCEPTION 'BENEFIT_INVALID';END IF;
 cached:=private.support_cached_request(_request_id,'benefit_exchange',payload);IF cached IS NOT NULL THEN RETURN cached;END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('benefit-wallet:'||actor::text,0));
 PERFORM pg_advisory_xact_lock(hashtextextended('benefit-stock:'||_policy_id::text,0));
 SELECT v.* INTO p FROM private.benefit_policies v JOIN private.benefit_settings s ON s.active_policy=v.id WHERE s.singleton AND v.id=_policy_id;
 IF p.id IS NULL THEN RAISE EXCEPTION 'BENEFIT_POLICY_CHANGED';END IF;
 IF (SELECT count(*) FROM private.benefit_coupons WHERE policy_id=p.id)>=p.total_stock THEN RAISE EXCEPTION 'BENEFIT_SOLD_OUT';END IF;
 IF (SELECT count(*) FROM private.benefit_coupons WHERE policy_id=p.id AND owner_id=actor)>=p.per_user_limit THEN RAISE EXCEPTION 'BENEFIT_LIMIT';END IF;
 SELECT w.balance INTO balance FROM private.benefit_wallets w WHERE user_id=actor;
 IF balance IS NULL OR balance<p.coupon_cost THEN RAISE EXCEPTION 'BENEFIT_BALANCE';END IF;
 UPDATE private.benefit_wallets w SET balance=w.balance-p.coupon_cost WHERE user_id=actor RETURNING w.balance INTO balance;
 INSERT INTO private.benefit_coupons(owner_id,policy_id,cost,expires_at) VALUES(actor,p.id,p.coupon_cost,now()+make_interval(days=>p.valid_days)) RETURNING * INTO c;
 INSERT INTO private.benefit_events(actor_id,owner_id,kind,policy_id,coupon_id,points,balance_after) VALUES(actor,actor,'exchange',p.id,c.id,-p.coupon_cost,balance);
 RETURN private.support_finish_request(_request_id,'benefit_exchange',payload,jsonb_build_object('id',c.id,'revision',c.revision,'balance',balance));
END $$;
CREATE FUNCTION public.benefit_coupon_action(_id uuid,_action text,_expected_revision integer,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.benefit_actor();c private.benefit_coupons;payload jsonb:=jsonb_build_object('id',_id,'action',_action,'revision',_expected_revision);cached jsonb;delta integer:=0;balance integer;
BEGIN
 IF _id IS NULL OR _action IS NULL OR _action NOT IN('use','undo_use','return') OR _expected_revision IS NULL OR _expected_revision<1 THEN RAISE EXCEPTION 'BENEFIT_INVALID';END IF;
 cached:=private.support_cached_request(_request_id,'benefit_coupon_action',payload);IF cached IS NOT NULL THEN RETURN cached;END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('benefit-wallet:'||actor::text,0));
 SELECT * INTO c FROM private.benefit_coupons WHERE id=_id AND owner_id=actor FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'BENEFIT_NOT_FOUND';END IF;
 IF c.revision<>_expected_revision THEN RAISE EXCEPTION 'BENEFIT_CONFLICT';END IF;
 IF _action='use' THEN
  IF c.status<>'available' OR c.expires_at<=now() THEN RAISE EXCEPTION 'BENEFIT_NOT_USABLE';END IF;
  UPDATE private.benefit_coupons SET status='used' WHERE id=c.id;
 ELSIF _action='undo_use' THEN
  IF c.status<>'used' THEN RAISE EXCEPTION 'BENEFIT_NOT_USABLE';END IF;
  UPDATE private.benefit_coupons SET status='available' WHERE id=c.id;
 ELSE
  IF c.status<>'available' THEN RAISE EXCEPTION 'BENEFIT_NOT_USABLE';END IF;
  delta:=c.cost;
  UPDATE private.benefit_coupons SET status='returned' WHERE id=c.id;
  UPDATE private.benefit_wallets w SET balance=w.balance+delta WHERE user_id=actor;
 END IF;
 UPDATE private.benefit_coupons SET revision=revision+1,updated_at=now() WHERE id=c.id RETURNING * INTO c;
 SELECT w.balance INTO balance FROM private.benefit_wallets w WHERE user_id=actor;
 INSERT INTO private.benefit_events(actor_id,owner_id,kind,policy_id,coupon_id,points,balance_after) VALUES(actor,actor,_action,c.policy_id,c.id,delta,balance);
 RETURN private.support_finish_request(_request_id,'benefit_coupon_action',payload,jsonb_build_object('id',c.id,'revision',c.revision,'status',c.status,'balance',balance));
END $$;
CREATE FUNCTION public.benefit_admin_dashboard(_page integer DEFAULT 1) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.support_require_admin();policies jsonb;events jsonb;total integer;s private.benefit_settings;
BEGIN
 IF _page IS NULL OR _page NOT BETWEEN 1 AND 10000 THEN RAISE EXCEPTION 'BENEFIT_INVALID';END IF;
 SELECT * INTO s FROM private.benefit_settings WHERE singleton;
 SELECT COALESCE(jsonb_agg(private.benefit_policy_json(p)||jsonb_build_object('issued',(SELECT count(*) FROM private.benefit_coupons WHERE policy_id=p.id)) ORDER BY p.version DESC),'[]') INTO policies FROM private.benefit_policies p;
 SELECT count(*) INTO total FROM private.benefit_events;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',e.id,'kind',e.kind,'points',e.points,'balanceAfter',e.balance_after,'createdAt',e.created_at,'policyVersion',p.version,'ownerId',e.owner_id,'actorId',e.actor_id,'couponId',e.coupon_id) ORDER BY e.id DESC),'[]') INTO events FROM(SELECT * FROM private.benefit_events ORDER BY id DESC LIMIT 20 OFFSET (_page-1)*20)e LEFT JOIN private.benefit_policies p ON p.id=e.policy_id;
 RETURN jsonb_build_object('available',s.allow_test,'testMode',true,'activePolicyId',s.active_policy,'revision',s.revision,'policies',policies,'events',events,'page',_page,'size',20,'total',total,'participants',(SELECT count(*) FROM private.benefit_test_participants));
END $$;
CREATE FUNCTION public.benefit_create_policy(_policy jsonb,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.benefit_actor(true);cached jsonb;p private.benefit_policies;v integer;k text;
BEGIN
 IF _policy IS NULL OR jsonb_typeof(_policy)<>'object' THEN RAISE EXCEPTION 'BENEFIT_INVALID';END IF;
 FOR k IN SELECT jsonb_object_keys(_policy) LOOP IF k NOT IN('title','attendancePoints','couponCost','totalStock','perUserLimit','validDays') THEN RAISE EXCEPTION 'BENEFIT_INVALID';END IF;END LOOP;
 IF jsonb_typeof(_policy->'title') IS DISTINCT FROM 'string' OR char_length(btrim(_policy->>'title')) NOT BETWEEN 1 AND 80 OR (_policy->>'title')!~'[^[:space:]]' THEN RAISE EXCEPTION 'BENEFIT_INVALID';END IF;
 FOREACH k IN ARRAY ARRAY['attendancePoints','couponCost','totalStock','perUserLimit','validDays'] LOOP IF jsonb_typeof(_policy->k) IS DISTINCT FROM 'number' OR (_policy->>k)!~'^[0-9]{1,6}$' THEN RAISE EXCEPTION 'BENEFIT_INVALID';END IF;END LOOP;
 IF (_policy->>'attendancePoints')::integer NOT BETWEEN 1 AND 1000 OR (_policy->>'couponCost')::integer NOT BETWEEN 1 AND 100000 OR (_policy->>'totalStock')::integer NOT BETWEEN 1 AND 10000 OR (_policy->>'perUserLimit')::integer NOT BETWEEN 1 AND 20 OR (_policy->>'validDays')::integer NOT BETWEEN 1 AND 365 THEN RAISE EXCEPTION 'BENEFIT_INVALID';END IF;
 cached:=private.support_cached_request(_request_id,'benefit_create_policy',_policy);IF cached IS NOT NULL THEN RETURN cached;END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('benefit-policies',0));
 SELECT COALESCE(max(version),0)+1 INTO v FROM private.benefit_policies;
 INSERT INTO private.benefit_policies(version,title,attendance_points,coupon_cost,total_stock,per_user_limit,valid_days,created_by) VALUES(v,btrim(_policy->>'title'),(_policy->>'attendancePoints')::integer,(_policy->>'couponCost')::integer,(_policy->>'totalStock')::integer,(_policy->>'perUserLimit')::integer,(_policy->>'validDays')::integer,actor) RETURNING * INTO p;
 INSERT INTO private.benefit_events(actor_id,kind,policy_id) VALUES(actor,'policy_created',p.id);
 RETURN private.support_finish_request(_request_id,'benefit_create_policy',_policy,private.benefit_policy_json(p));
END $$;
CREATE FUNCTION public.benefit_select_policy(_policy_id uuid,_expected_revision integer,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.benefit_actor(true);payload jsonb:=jsonb_build_object('id',_policy_id,'revision',_expected_revision);cached jsonb;s private.benefit_settings;
BEGIN
 IF _expected_revision IS NULL OR _expected_revision<1 THEN RAISE EXCEPTION 'BENEFIT_INVALID';END IF;
 cached:=private.support_cached_request(_request_id,'benefit_select_policy',payload);IF cached IS NOT NULL THEN RETURN cached;END IF;
 SELECT * INTO s FROM private.benefit_settings WHERE singleton FOR UPDATE;
 IF s.revision<>_expected_revision THEN RAISE EXCEPTION 'BENEFIT_CONFLICT';END IF;
 IF _policy_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM private.benefit_policies WHERE id=_policy_id) THEN RAISE EXCEPTION 'BENEFIT_NOT_FOUND';END IF;
 UPDATE private.benefit_settings SET active_policy=_policy_id,revision=revision+1 WHERE singleton;
 INSERT INTO private.benefit_events(actor_id,kind,policy_id) VALUES(actor,CASE WHEN _policy_id IS NULL THEN 'policy_paused' ELSE 'policy_selected' END,_policy_id);
 RETURN private.support_finish_request(_request_id,'benefit_select_policy',payload,jsonb_build_object('activePolicyId',_policy_id,'revision',s.revision+1));
END $$;
REVOKE ALL ON FUNCTION private.benefit_actor(boolean),private.benefit_policy_json(private.benefit_policies) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.benefit_dashboard(integer),public.benefit_attend(uuid),public.benefit_exchange(uuid,uuid),public.benefit_coupon_action(uuid,text,integer,uuid),public.benefit_admin_dashboard(integer),public.benefit_create_policy(jsonb,uuid),public.benefit_select_policy(uuid,integer,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.benefit_dashboard(integer),public.benefit_attend(uuid),public.benefit_exchange(uuid,uuid),public.benefit_coupon_action(uuid,text,integer,uuid),public.benefit_admin_dashboard(integer),public.benefit_create_policy(jsonb,uuid),public.benefit_select_policy(uuid,integer,uuid) TO authenticated;
COMMIT;
