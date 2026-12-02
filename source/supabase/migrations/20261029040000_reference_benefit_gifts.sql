-- Isolated test coupons only. No message delivery, payment, cash conversion or
-- production reward policy is enabled. Accepted gifts cannot be refunded for
-- points or forwarded; cancelling use restores the coupon's usability only.
BEGIN;
CREATE TABLE private.benefit_gifts(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),coupon_id uuid NOT NULL REFERENCES private.benefit_coupons(id),
 sender_id uuid NOT NULL REFERENCES auth.users(id),recipient_id uuid NOT NULL REFERENCES auth.users(id),
 status text NOT NULL DEFAULT 'pending' CHECK(status IN('pending','accepted','declined','cancelled')),
 revision integer NOT NULL DEFAULT 1,created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK(sender_id<>recipient_id)
);
CREATE UNIQUE INDEX benefit_gift_one_active_coupon ON private.benefit_gifts(coupon_id) WHERE status IN('pending','accepted');
CREATE INDEX ON private.benefit_gifts(sender_id,created_at DESC,id);
CREATE INDEX ON private.benefit_gifts(recipient_id,created_at DESC,id);
CREATE TABLE private.benefit_gift_events(
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,gift_id uuid NOT NULL REFERENCES private.benefit_gifts(id),
 actor_id uuid NOT NULL REFERENCES auth.users(id),action text NOT NULL CHECK(action IN('sent','accepted','declined','cancelled')),
 created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE private.benefit_gifts ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.benefit_gift_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.benefit_gifts,private.benefit_gift_events FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON SEQUENCE private.benefit_gift_events_id_seq FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.benefit_gift_alias(_id uuid) RETURNS text LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT '시험 회원 '||substr(md5(_id::text),1,8)
$$;
CREATE FUNCTION public.benefit_gift_dashboard(_scope text DEFAULT 'received',_page integer DEFAULT 1) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.benefit_actor();items jsonb;recipients jsonb;coupons jsonb;total integer;
BEGIN
 IF _scope IS NULL OR _scope NOT IN('received','sent') OR _page IS NULL OR _page NOT BETWEEN 1 AND 10000 THEN RAISE EXCEPTION 'GIFT_INVALID';END IF;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',p.user_id,'alias',private.benefit_gift_alias(p.user_id)) ORDER BY p.user_id),'[]') INTO recipients FROM private.benefit_test_participants p JOIN auth.users u ON u.id=p.user_id WHERE p.user_id<>actor;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',c.id,'title',p.title,'revision',c.revision,'expiresAt',c.expires_at,'policyVersion',p.version) ORDER BY c.issued_at,c.id),'[]') INTO coupons FROM private.benefit_coupons c JOIN private.benefit_policies p ON p.id=c.policy_id WHERE c.owner_id=actor AND c.status='available' AND c.expires_at>now() AND NOT EXISTS(SELECT 1 FROM private.benefit_gifts g WHERE g.coupon_id=c.id AND g.status IN('pending','accepted'));
 SELECT count(*) INTO total FROM private.benefit_gifts g WHERE CASE WHEN _scope='received' THEN g.recipient_id=actor ELSE g.sender_id=actor END;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',g.id,'couponId',c.id,'title',p.title,'policyVersion',p.version,'senderAlias',private.benefit_gift_alias(g.sender_id),'recipientAlias',private.benefit_gift_alias(g.recipient_id),'direction',CASE WHEN g.sender_id=actor THEN 'sent' ELSE 'received' END,'status',g.status,'revision',g.revision,'couponStatus',CASE WHEN c.status='available' AND c.expires_at<=now() THEN 'expired' ELSE c.status END,'expiresAt',c.expires_at,'createdAt',g.created_at,'updatedAt',g.updated_at,'events',(SELECT COALESCE(jsonb_agg(jsonb_build_object('id',e.id,'action',e.action,'createdAt',e.created_at) ORDER BY e.id),'[]') FROM private.benefit_gift_events e WHERE e.gift_id=g.id)) ORDER BY g.created_at DESC,g.id),'[]') INTO items FROM(SELECT * FROM private.benefit_gifts g WHERE CASE WHEN _scope='received' THEN g.recipient_id=actor ELSE g.sender_id=actor END ORDER BY g.created_at DESC,g.id LIMIT 10 OFFSET (_page-1)*10)g JOIN private.benefit_coupons c ON c.id=g.coupon_id JOIN private.benefit_policies p ON p.id=c.policy_id;
 RETURN jsonb_build_object('testMode',true,'items',items,'recipients',recipients,'sendableCoupons',coupons,'scope',_scope,'page',_page,'total',total,'size',10);
END $$;
CREATE FUNCTION public.benefit_gift_send(_coupon_id uuid,_recipient_id uuid,_expected_revision integer,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.benefit_actor();c private.benefit_coupons;g private.benefit_gifts;cached jsonb;payload jsonb:=jsonb_build_object('couponId',_coupon_id,'recipientId',_recipient_id,'revision',_expected_revision);
BEGIN
 IF _coupon_id IS NULL OR _recipient_id IS NULL OR _expected_revision IS NULL OR _expected_revision<1 THEN RAISE EXCEPTION 'GIFT_INVALID';END IF;
 IF _recipient_id=actor OR NOT EXISTS(SELECT 1 FROM private.benefit_test_participants p JOIN auth.users u ON u.id=p.user_id WHERE p.user_id=_recipient_id) THEN RAISE EXCEPTION 'GIFT_RECIPIENT_UNAVAILABLE';END IF;
 cached:=private.support_cached_request(_request_id,'benefit_gift_send',payload);IF cached IS NOT NULL THEN RETURN cached;END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('benefit-coupon:'||_coupon_id::text,0));
 SELECT * INTO c FROM private.benefit_coupons WHERE id=_coupon_id AND owner_id=actor FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'GIFT_NOT_FOUND';END IF;
 IF c.revision<>_expected_revision THEN RAISE EXCEPTION 'GIFT_CONFLICT';END IF;
 IF c.status<>'available' OR c.expires_at<=now() THEN RAISE EXCEPTION 'GIFT_NOT_USABLE';END IF;
 IF EXISTS(SELECT 1 FROM private.benefit_gifts WHERE coupon_id=c.id AND status IN('pending','accepted')) THEN RAISE EXCEPTION 'GIFT_NOT_SENDABLE';END IF;
 INSERT INTO private.benefit_gifts(coupon_id,sender_id,recipient_id) VALUES(c.id,actor,_recipient_id) RETURNING * INTO g;
 UPDATE private.benefit_coupons SET revision=revision+1,updated_at=now() WHERE id=c.id;
 INSERT INTO private.benefit_gift_events(gift_id,actor_id,action) VALUES(g.id,actor,'sent');
 RETURN private.support_finish_request(_request_id,'benefit_gift_send',payload,jsonb_build_object('id',g.id,'revision',g.revision,'status',g.status));
END $$;
CREATE FUNCTION public.benefit_gift_respond(_id uuid,_action text,_expected_revision integer,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.benefit_actor();g private.benefit_gifts;c private.benefit_coupons;cached jsonb;payload jsonb:=jsonb_build_object('id',_id,'action',_action,'revision',_expected_revision);new_status text;
BEGIN
 IF _id IS NULL OR _action IS NULL OR _action NOT IN('accept','decline','cancel') OR _expected_revision IS NULL OR _expected_revision<1 THEN RAISE EXCEPTION 'GIFT_INVALID';END IF;
 SELECT * INTO g FROM private.benefit_gifts WHERE id=_id AND ((sender_id=actor AND _action='cancel') OR (recipient_id=actor AND _action IN('accept','decline')));
 IF NOT FOUND THEN RAISE EXCEPTION 'GIFT_NOT_FOUND';END IF;
 cached:=private.support_cached_request(_request_id,'benefit_gift_respond',payload);IF cached IS NOT NULL THEN RETURN cached;END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('benefit-coupon:'||g.coupon_id::text,0));
 SELECT * INTO g FROM private.benefit_gifts WHERE id=_id FOR UPDATE;
 SELECT * INTO c FROM private.benefit_coupons WHERE id=g.coupon_id FOR UPDATE;
 IF g.revision<>_expected_revision OR g.status<>'pending' THEN RAISE EXCEPTION 'GIFT_CONFLICT';END IF;
 IF c.owner_id<>g.sender_id OR c.status<>'available' THEN RAISE EXCEPTION 'GIFT_CONFLICT';END IF;
 IF _action='accept' THEN
  IF c.expires_at<=now() THEN RAISE EXCEPTION 'GIFT_EXPIRED';END IF;
  IF NOT EXISTS(SELECT 1 FROM private.benefit_test_participants WHERE user_id=g.sender_id) OR NOT EXISTS(SELECT 1 FROM private.benefit_test_participants WHERE user_id=g.recipient_id) THEN RAISE EXCEPTION 'GIFT_RECIPIENT_UNAVAILABLE';END IF;
  UPDATE private.benefit_coupons SET owner_id=g.recipient_id,revision=revision+1,updated_at=now() WHERE id=c.id;
  new_status:='accepted';
 ELSE
  UPDATE private.benefit_coupons SET revision=revision+1,updated_at=now() WHERE id=c.id;
  new_status:=CASE WHEN _action='decline' THEN 'declined' ELSE 'cancelled' END;
 END IF;
 UPDATE private.benefit_gifts SET status=new_status,revision=revision+1,updated_at=now() WHERE id=g.id RETURNING * INTO g;
 INSERT INTO private.benefit_gift_events(gift_id,actor_id,action) VALUES(g.id,actor,new_status);
 RETURN private.support_finish_request(_request_id,'benefit_gift_respond',payload,jsonb_build_object('id',g.id,'revision',g.revision,'status',g.status));
END $$;
CREATE FUNCTION public.benefit_gift_admin_dashboard(_page integer DEFAULT 1) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.support_require_admin();items jsonb;total integer;
BEGIN
 IF _page IS NULL OR _page NOT BETWEEN 1 AND 10000 THEN RAISE EXCEPTION 'GIFT_INVALID';END IF;
 SELECT count(*) INTO total FROM private.benefit_gift_events;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',e.id,'giftId',g.id,'couponId',g.coupon_id,'senderId',g.sender_id,'recipientId',g.recipient_id,'actorId',e.actor_id,'action',e.action,'status',g.status,'createdAt',e.created_at,'policyVersion',p.version,'title',p.title) ORDER BY e.id DESC),'[]') INTO items FROM(SELECT * FROM private.benefit_gift_events ORDER BY id DESC LIMIT 20 OFFSET (_page-1)*20)e JOIN private.benefit_gifts g ON g.id=e.gift_id JOIN private.benefit_coupons c ON c.id=g.coupon_id JOIN private.benefit_policies p ON p.id=c.policy_id;
 RETURN jsonb_build_object('items',items,'page',_page,'size',20,'total',total,'testMode',true);
END $$;
REVOKE ALL ON FUNCTION private.benefit_gift_alias(uuid) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.benefit_gift_dashboard(text,integer),public.benefit_gift_send(uuid,uuid,integer,uuid),public.benefit_gift_respond(uuid,text,integer,uuid),public.benefit_gift_admin_dashboard(integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.benefit_gift_dashboard(text,integer),public.benefit_gift_send(uuid,uuid,integer,uuid),public.benefit_gift_respond(uuid,text,integer,uuid),public.benefit_gift_admin_dashboard(integer) TO authenticated;

-- Updated existing functions are appended below; SQL131 remains byte-preserved.
CREATE OR REPLACE FUNCTION public.benefit_dashboard(_page integer DEFAULT 1) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.support_require_user();p private.benefit_policies;coupons jsonb;events jsonb;total integer;balance integer;
BEGIN
 IF _page IS NULL OR _page NOT BETWEEN 1 AND 10000 THEN RAISE EXCEPTION 'BENEFIT_INVALID';END IF;
 IF NOT EXISTS(SELECT 1 FROM private.benefit_settings WHERE singleton AND allow_test) OR NOT EXISTS(SELECT 1 FROM private.benefit_test_participants WHERE user_id=actor) THEN RETURN jsonb_build_object('available',false,'testMode',true);END IF;
 SELECT v.* INTO p FROM private.benefit_policies v JOIN private.benefit_settings s ON s.active_policy=v.id WHERE s.singleton;
 SELECT w.balance INTO balance FROM private.benefit_wallets w WHERE user_id=actor;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',c.id,'title',v.title,'policyVersion',v.version,'cost',c.cost,'status',CASE WHEN c.status='available' AND c.expires_at<=now() THEN 'expired' ELSE c.status END,'revision',c.revision,'expiresAt',c.expires_at,'issuedAt',c.issued_at,'giftPending',EXISTS(SELECT 1 FROM private.benefit_gifts g WHERE g.coupon_id=c.id AND g.status='pending'),'giftReceived',EXISTS(SELECT 1 FROM private.benefit_gifts g WHERE g.coupon_id=c.id AND g.status='accepted'),'canReturn',NOT EXISTS(SELECT 1 FROM private.benefit_gifts g WHERE g.coupon_id=c.id AND g.status IN('pending','accepted'))) ORDER BY c.issued_at DESC,c.id),'[]') INTO coupons FROM private.benefit_coupons c JOIN private.benefit_policies v ON v.id=c.policy_id WHERE c.owner_id=actor;
 SELECT count(*) INTO total FROM private.benefit_events WHERE owner_id=actor;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',e.id,'kind',e.kind,'points',e.points,'balanceAfter',e.balance_after,'createdAt',e.created_at,'policyVersion',v.version) ORDER BY e.id DESC),'[]') INTO events FROM(SELECT * FROM private.benefit_events WHERE owner_id=actor ORDER BY id DESC LIMIT 20 OFFSET (_page-1)*20)e LEFT JOIN private.benefit_policies v ON v.id=e.policy_id;
 RETURN jsonb_build_object('available',true,'testMode',true,'policy',CASE WHEN p.id IS NOT NULL THEN private.benefit_policy_json(p) END,'balance',COALESCE(balance,0),'attendedToday',EXISTS(SELECT 1 FROM private.benefit_attendance WHERE user_id=actor AND day=(now() AT TIME ZONE 'Asia/Seoul')::date),'day',(now() AT TIME ZONE 'Asia/Seoul')::date,'coupons',coupons,'events',events,'total',total,'page',_page,'size',20,'stockRemaining',CASE WHEN p.id IS NOT NULL THEN greatest(0,p.total_stock-(SELECT count(*) FROM private.benefit_coupons WHERE policy_id=p.id)) END,'myPolicyIssued',CASE WHEN p.id IS NOT NULL THEN (SELECT count(*) FROM private.benefit_events WHERE policy_id=p.id AND owner_id=actor AND kind='exchange') ELSE 0 END);
END $$;
CREATE OR REPLACE FUNCTION public.benefit_coupon_action(_id uuid,_action text,_expected_revision integer,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.benefit_actor();c private.benefit_coupons;payload jsonb:=jsonb_build_object('id',_id,'action',_action,'revision',_expected_revision);cached jsonb;delta integer:=0;balance integer;
BEGIN
 IF _id IS NULL OR _action IS NULL OR _action NOT IN('use','undo_use','return') OR _expected_revision IS NULL OR _expected_revision<1 THEN RAISE EXCEPTION 'BENEFIT_INVALID';END IF;
 cached:=private.support_cached_request(_request_id,'benefit_coupon_action',payload);IF cached IS NOT NULL THEN RETURN cached;END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('benefit-coupon:'||_id::text,0));
 PERFORM pg_advisory_xact_lock(hashtextextended('benefit-wallet:'||actor::text,0));
 SELECT * INTO c FROM private.benefit_coupons WHERE id=_id AND owner_id=actor FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'BENEFIT_NOT_FOUND';END IF;
 IF c.revision<>_expected_revision THEN RAISE EXCEPTION 'BENEFIT_CONFLICT';END IF;
 IF EXISTS(SELECT 1 FROM private.benefit_gifts WHERE coupon_id=c.id AND status='pending') THEN RAISE EXCEPTION 'GIFT_PENDING';END IF;
 IF _action='return' AND EXISTS(SELECT 1 FROM private.benefit_gifts WHERE coupon_id=c.id AND status='accepted') THEN RAISE EXCEPTION 'GIFT_NO_POINT_RETURN';END IF;
 INSERT INTO private.benefit_wallets(user_id) VALUES(actor) ON CONFLICT DO NOTHING;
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
-- Issuance limits follow immutable original exchange events, not transferable ownership.
CREATE OR REPLACE FUNCTION public.benefit_exchange(_policy_id uuid,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.benefit_actor();p private.benefit_policies;c private.benefit_coupons;payload jsonb:=jsonb_build_object('policyId',_policy_id);cached jsonb;balance integer;
BEGIN
 IF _policy_id IS NULL THEN RAISE EXCEPTION 'BENEFIT_INVALID';END IF;
 cached:=private.support_cached_request(_request_id,'benefit_exchange',payload);IF cached IS NOT NULL THEN RETURN cached;END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('benefit-wallet:'||actor::text,0));
 PERFORM pg_advisory_xact_lock(hashtextextended('benefit-stock:'||_policy_id::text,0));
 SELECT v.* INTO p FROM private.benefit_policies v JOIN private.benefit_settings s ON s.active_policy=v.id WHERE s.singleton AND v.id=_policy_id;
 IF p.id IS NULL THEN RAISE EXCEPTION 'BENEFIT_POLICY_CHANGED';END IF;
 IF (SELECT count(*) FROM private.benefit_coupons WHERE policy_id=p.id)>=p.total_stock THEN RAISE EXCEPTION 'BENEFIT_SOLD_OUT';END IF;
 IF (SELECT count(*) FROM private.benefit_events WHERE policy_id=p.id AND owner_id=actor AND kind='exchange')>=p.per_user_limit THEN RAISE EXCEPTION 'BENEFIT_LIMIT';END IF;
 SELECT w.balance INTO balance FROM private.benefit_wallets w WHERE user_id=actor;
 IF balance IS NULL OR balance<p.coupon_cost THEN RAISE EXCEPTION 'BENEFIT_BALANCE';END IF;
 UPDATE private.benefit_wallets w SET balance=w.balance-p.coupon_cost WHERE user_id=actor RETURNING w.balance INTO balance;
 INSERT INTO private.benefit_coupons(owner_id,policy_id,cost,expires_at) VALUES(actor,p.id,p.coupon_cost,now()+make_interval(days=>p.valid_days)) RETURNING * INTO c;
 INSERT INTO private.benefit_events(actor_id,owner_id,kind,policy_id,coupon_id,points,balance_after) VALUES(actor,actor,'exchange',p.id,c.id,-p.coupon_cost,balance);
 RETURN private.support_finish_request(_request_id,'benefit_exchange',payload,jsonb_build_object('id',c.id,'revision',c.revision,'balance',balance));
END $$;
COMMIT;
