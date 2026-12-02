-- Test-only counselor coupons and immutable quotes. No booking/payment mutation.
-- Existing wallets, issued coupons, gifts and policy history remain authoritative.
BEGIN;
CREATE TABLE private.counselor_coupon_offers(
 policy_id uuid PRIMARY KEY REFERENCES private.benefit_policies(id),
 counselor_id uuid NOT NULL REFERENCES public.tarotists(id),product_code text NOT NULL DEFAULT 'booking_30' CHECK(product_code='booking_30'),
 reference_price integer NOT NULL CHECK(reference_price>0),discount_amount integer NOT NULL CHECK(discount_amount>0 AND discount_amount<reference_price),
 starts_at timestamptz NOT NULL,ends_at timestamptz NOT NULL CHECK(ends_at>starts_at),published boolean NOT NULL DEFAULT false,
 revision integer NOT NULL DEFAULT 1,created_by uuid NOT NULL REFERENCES auth.users(id),created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE private.coupon_quotes(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),owner_id uuid NOT NULL REFERENCES auth.users(id),coupon_id uuid NOT NULL REFERENCES private.benefit_coupons(id),
 counselor_id uuid NOT NULL REFERENCES public.tarotists(id),policy_id uuid NOT NULL REFERENCES private.benefit_policies(id),
 product_code text NOT NULL DEFAULT 'booking_30' CHECK(product_code='booking_30'),quantity integer NOT NULL DEFAULT 1 CHECK(quantity=1),
 base_amount integer NOT NULL CHECK(base_amount>0),discount_amount integer NOT NULL CHECK(discount_amount>0 AND discount_amount<base_amount),
 final_amount integer NOT NULL CHECK(final_amount=base_amount-discount_amount),coupon_revision integer NOT NULL,
 status text NOT NULL DEFAULT 'quoted' CHECK(status IN('quoted','accepted','cancelled','expired')),revision integer NOT NULL DEFAULT 1,
 expires_at timestamptz NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),trial_only boolean NOT NULL DEFAULT true CHECK(trial_only)
);
CREATE UNIQUE INDEX coupon_quote_one_open ON private.coupon_quotes(coupon_id) WHERE status IN('quoted','accepted');
CREATE TABLE private.coupon_offer_audit(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,policy_id uuid NOT NULL REFERENCES private.benefit_policies(id),actor_id uuid NOT NULL REFERENCES auth.users(id),action text NOT NULL CHECK(action IN('created','published','unpublished')),revision integer NOT NULL,reason text NOT NULL CHECK(char_length(btrim(reason)) BETWEEN 1 AND 240),created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE private.coupon_quote_audit(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,quote_id uuid NOT NULL REFERENCES private.coupon_quotes(id),actor_id uuid NOT NULL REFERENCES auth.users(id),action text NOT NULL CHECK(action IN('quoted','accepted','cancelled','expired')),revision integer NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE private.counselor_coupon_offers ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.coupon_quotes ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.coupon_offer_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.coupon_quote_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.counselor_coupon_offers,private.coupon_quotes,private.coupon_offer_audit,private.coupon_quote_audit FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON SEQUENCE private.coupon_offer_audit_id_seq,private.coupon_quote_audit_id_seq FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.coupon_offer_visible(o private.counselor_coupon_offers) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT o.published AND statement_timestamp()>=o.starts_at AND statement_timestamp()<o.ends_at
 AND EXISTS(SELECT 1 FROM private.benefit_settings WHERE singleton AND allow_test)
 AND EXISTS(SELECT 1 FROM public.tarotists WHERE id=o.counselor_id AND is_active AND price_30min=o.reference_price)
$$;
CREATE FUNCTION private.coupon_offer_json(o private.counselor_coupon_offers) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT jsonb_build_object('policyId',p.id,'counselorId',o.counselor_id,'counselorName',t.name,'title',p.title,
 'productCode',o.product_code,'referencePrice',o.reference_price,'discountAmount',o.discount_amount,'trialPrice',o.reference_price-o.discount_amount,
 'couponCost',p.coupon_cost,'totalStock',p.total_stock,'stockRemaining',greatest(0,p.total_stock-(SELECT count(*) FROM private.benefit_coupons WHERE policy_id=p.id)),
 'perUserLimit',p.per_user_limit,'validDays',p.valid_days,'startsAt',o.starts_at,'endsAt',o.ends_at,'published',o.published,'revision',o.revision,'testMode',true,
 'available',private.coupon_offer_visible(o)) FROM private.benefit_policies p JOIN public.tarotists t ON t.id=o.counselor_id WHERE p.id=o.policy_id
$$;
CREATE FUNCTION public.counselor_coupon_list(_counselor_id uuid DEFAULT NULL) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT jsonb_build_object('items',coalesce(jsonb_agg(private.coupon_offer_json(o) ORDER BY o.created_at DESC,o.policy_id),'[]'),'serverNow',statement_timestamp())
 FROM private.counselor_coupon_offers o WHERE (_counselor_id IS NULL OR o.counselor_id=_counselor_id) AND private.coupon_offer_visible(o)
$$;
CREATE FUNCTION public.counselor_coupon_admin() RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 PERFORM private.support_require_admin();
 RETURN jsonb_build_object('testMode',true,'available',(SELECT allow_test FROM private.benefit_settings WHERE singleton),
 'items',coalesce((SELECT jsonb_agg(private.coupon_offer_json(o) ORDER BY o.created_at DESC,o.policy_id) FROM private.counselor_coupon_offers o),'[]'),
 'counselors',coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'name',name,'price',price_30min) ORDER BY name,id) FROM public.tarotists WHERE is_active),'[]'),
 'history',coalesce((SELECT jsonb_agg(jsonb_build_object('policyId',a.policy_id,'action',a.action,'revision',a.revision,'reason',a.reason,'createdAt',a.created_at) ORDER BY a.id DESC) FROM(SELECT * FROM private.coupon_offer_audit ORDER BY id DESC LIMIT 30)a),'[]'));
END $$;
CREATE FUNCTION public.counselor_coupon_create(_counselor_id uuid,_policy jsonb,_discount_amount integer,_starts_at timestamptz,_ends_at timestamptz,_reason text,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.benefit_actor(true);payload jsonb;cached jsonb;p jsonb;o private.counselor_coupon_offers;price integer;
BEGIN
 IF _counselor_id IS NULL OR _starts_at IS NULL OR _ends_at IS NULL OR NOT isfinite(_starts_at) OR NOT isfinite(_ends_at) OR _ends_at<=_starts_at OR _ends_at>_starts_at+interval '365 days' OR _discount_amount IS NULL OR _discount_amount<1 OR _reason IS NULL OR char_length(btrim(_reason)) NOT BETWEEN 1 AND 240 OR _reason !~ '[^[:space:]]' THEN RAISE EXCEPTION 'COUPON_INVALID';END IF;
 payload:=jsonb_build_array(_counselor_id,_policy,_discount_amount,_starts_at,_ends_at,btrim(_reason));
 cached:=private.support_cached_request(_request_id,'counselor_coupon_create',payload);IF cached IS NOT NULL THEN RETURN cached;END IF;
 SELECT price_30min INTO price FROM public.tarotists WHERE id=_counselor_id AND is_active FOR SHARE;
 IF NOT FOUND OR price<=_discount_amount THEN RAISE EXCEPTION 'COUPON_TARGET_UNAVAILABLE';END IF;
 p:=public.benefit_create_policy(_policy,gen_random_uuid());
 INSERT INTO private.counselor_coupon_offers(policy_id,counselor_id,reference_price,discount_amount,starts_at,ends_at,created_by)
 VALUES((p->>'id')::uuid,_counselor_id,price,_discount_amount,_starts_at,_ends_at,actor) RETURNING * INTO o;
 INSERT INTO private.coupon_offer_audit(policy_id,actor_id,action,revision,reason) VALUES(o.policy_id,actor,'created',o.revision,btrim(_reason));
 RETURN private.support_finish_request(_request_id,'counselor_coupon_create',payload,private.coupon_offer_json(o));
END $$;
CREATE FUNCTION public.counselor_coupon_publish(_policy_id uuid,_publish boolean,_expected_revision integer,_reason text,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.benefit_actor(true);o private.counselor_coupon_offers;payload jsonb;cached jsonb;
BEGIN
 IF _policy_id IS NULL OR _publish IS NULL OR _expected_revision IS NULL OR _expected_revision<1 OR _reason IS NULL OR char_length(btrim(_reason)) NOT BETWEEN 1 AND 240 OR _reason !~ '[^[:space:]]' THEN RAISE EXCEPTION 'COUPON_INVALID';END IF;
 payload:=jsonb_build_array(_policy_id,_publish,_expected_revision,btrim(_reason));cached:=private.support_cached_request(_request_id,'counselor_coupon_publish',payload);IF cached IS NOT NULL THEN RETURN cached;END IF;
 SELECT * INTO o FROM private.counselor_coupon_offers WHERE policy_id=_policy_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'COUPON_NOT_FOUND';END IF;
 IF o.revision<>_expected_revision THEN RAISE EXCEPTION 'COUPON_CONFLICT';END IF;
 IF _publish AND (o.ends_at<=clock_timestamp() OR NOT EXISTS(SELECT 1 FROM public.tarotists WHERE id=o.counselor_id AND is_active AND price_30min=o.reference_price)) THEN RAISE EXCEPTION 'COUPON_TARGET_UNAVAILABLE';END IF;
 UPDATE private.counselor_coupon_offers SET published=_publish,revision=revision+1 WHERE policy_id=o.policy_id RETURNING * INTO o;
 INSERT INTO private.coupon_offer_audit(policy_id,actor_id,action,revision,reason) VALUES(o.policy_id,actor,CASE WHEN _publish THEN 'published' ELSE 'unpublished' END,o.revision,btrim(_reason));
 RETURN private.support_finish_request(_request_id,'counselor_coupon_publish',payload,private.coupon_offer_json(o));
END $$;

-- Existing exchange uses the same actor, wallet, inventory locks and immutable issue
-- event. Bound policies additionally require a current published counselor target.
CREATE OR REPLACE FUNCTION public.benefit_exchange(_policy_id uuid,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.benefit_actor();p private.benefit_policies;c private.benefit_coupons;o private.counselor_coupon_offers;payload jsonb:=jsonb_build_object('policyId',_policy_id);cached jsonb;balance integer;
BEGIN
 IF _policy_id IS NULL THEN RAISE EXCEPTION 'BENEFIT_INVALID';END IF;
 cached:=private.support_cached_request(_request_id,'benefit_exchange',payload);IF cached IS NOT NULL THEN RETURN cached;END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('benefit-wallet:'||actor::text,0));
 PERFORM pg_advisory_xact_lock(hashtextextended('benefit-stock:'||_policy_id::text,0));
 SELECT * INTO o FROM private.counselor_coupon_offers WHERE policy_id=_policy_id FOR SHARE;
 IF o.policy_id IS NOT NULL THEN
  PERFORM 1 FROM public.tarotists WHERE id=o.counselor_id FOR SHARE;
  IF NOT private.coupon_offer_visible(o) OR clock_timestamp()<o.starts_at OR clock_timestamp()>=o.ends_at THEN RAISE EXCEPTION 'COUPON_TARGET_UNAVAILABLE';END IF;
  SELECT * INTO p FROM private.benefit_policies WHERE id=_policy_id;
 ELSE SELECT v.* INTO p FROM private.benefit_policies v JOIN private.benefit_settings s ON s.active_policy=v.id WHERE s.singleton AND v.id=_policy_id;END IF;
 IF p.id IS NULL THEN RAISE EXCEPTION 'BENEFIT_POLICY_CHANGED';END IF;
 IF (SELECT count(*) FROM private.benefit_coupons WHERE policy_id=p.id)>=p.total_stock THEN RAISE EXCEPTION 'BENEFIT_SOLD_OUT';END IF;
 IF (SELECT count(*) FROM private.benefit_events WHERE policy_id=p.id AND owner_id=actor AND kind='exchange')>=p.per_user_limit THEN RAISE EXCEPTION 'BENEFIT_LIMIT';END IF;
 SELECT w.balance INTO balance FROM private.benefit_wallets w WHERE user_id=actor;
 IF balance IS NULL OR balance<p.coupon_cost THEN RAISE EXCEPTION 'BENEFIT_BALANCE';END IF;
 UPDATE private.benefit_wallets w SET balance=w.balance-p.coupon_cost WHERE user_id=actor RETURNING w.balance INTO balance;
 INSERT INTO private.benefit_coupons(owner_id,policy_id,cost,expires_at) VALUES(actor,p.id,p.coupon_cost,CASE WHEN o.policy_id IS NULL THEN now()+make_interval(days=>p.valid_days) ELSE least(now()+make_interval(days=>p.valid_days),o.ends_at) END) RETURNING * INTO c;
 INSERT INTO private.benefit_events(actor_id,owner_id,kind,policy_id,coupon_id,points,balance_after) VALUES(actor,actor,'exchange',p.id,c.id,-p.coupon_cost,balance);
 RETURN private.support_finish_request(_request_id,'benefit_exchange',payload,jsonb_build_object('id',c.id,'revision',c.revision,'balance',balance));
END $$;

CREATE FUNCTION private.coupon_quote_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM private.counselor_coupon_offers WHERE policy_id=OLD.policy_id) THEN RETURN NEW;END IF;
 IF NEW.status='used' AND OLD.status<>'used' AND NOT EXISTS(SELECT 1 FROM private.coupon_quotes WHERE coupon_id=OLD.id AND owner_id=OLD.owner_id AND status='accepted' AND coupon_revision=OLD.revision) THEN RAISE EXCEPTION 'COUPON_QUOTE_REQUIRED';END IF;
 IF OLD.status='used' AND (NEW.status<>OLD.status OR NEW.owner_id<>OLD.owner_id) AND EXISTS(SELECT 1 FROM private.coupon_quotes WHERE coupon_id=OLD.id AND status='accepted') THEN RAISE EXCEPTION 'COUPON_QUOTE_REQUIRED';END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER coupon_quote_state_guard BEFORE UPDATE ON private.benefit_coupons FOR EACH ROW EXECUTE FUNCTION private.coupon_quote_guard();
CREATE FUNCTION private.coupon_quote_json(q private.coupon_quotes) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT jsonb_build_object('id',q.id,'couponId',q.coupon_id,'counselorId',q.counselor_id,'policyId',q.policy_id,'productCode',q.product_code,'quantity',q.quantity,
 'baseAmount',q.base_amount,'discountAmount',q.discount_amount,'finalAmount',q.final_amount,'status',CASE WHEN q.status='quoted' AND q.expires_at<=statement_timestamp() THEN 'expired' ELSE q.status END,
 'revision',q.revision,'expiresAt',q.expires_at,'createdAt',q.created_at,'testMode',true)
$$;
CREATE FUNCTION public.coupon_quote_create(_coupon_id uuid,_counselor_id uuid,_product_code text,_quantity integer,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.benefit_actor();c private.benefit_coupons;o private.counselor_coupon_offers;q private.coupon_quotes;cached jsonb;payload jsonb;
BEGIN
 IF _coupon_id IS NULL OR _counselor_id IS NULL OR _product_code IS DISTINCT FROM 'booking_30' OR _quantity IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'COUPON_INVALID';END IF;
 payload:=jsonb_build_array(_coupon_id,_counselor_id,_product_code,_quantity);cached:=private.support_cached_request(_request_id,'coupon_quote_create',payload);IF cached IS NOT NULL THEN RETURN cached;END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('benefit-coupon:'||_coupon_id::text,0));
 SELECT * INTO c FROM private.benefit_coupons WHERE id=_coupon_id AND owner_id=actor FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'COUPON_NOT_FOUND';END IF;
 IF c.status<>'available' OR c.expires_at<=clock_timestamp() OR EXISTS(SELECT 1 FROM private.benefit_gifts WHERE coupon_id=c.id AND status='pending') THEN RAISE EXCEPTION 'COUPON_UNUSABLE';END IF;
 SELECT * INTO o FROM private.counselor_coupon_offers WHERE policy_id=c.policy_id AND counselor_id=_counselor_id FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'COUPON_TARGET_UNAVAILABLE';END IF;
 PERFORM 1 FROM public.tarotists WHERE id=o.counselor_id FOR SHARE;
 IF NOT private.coupon_offer_visible(o) OR clock_timestamp()<o.starts_at OR clock_timestamp()>=o.ends_at THEN RAISE EXCEPTION 'COUPON_TARGET_UNAVAILABLE';END IF;
 FOR q IN SELECT * FROM private.coupon_quotes WHERE coupon_id=c.id AND status='quoted' AND (expires_at<=clock_timestamp() OR owner_id<>actor OR coupon_revision<>c.revision) FOR UPDATE LOOP
  UPDATE private.coupon_quotes SET status='expired',revision=revision+1,updated_at=clock_timestamp() WHERE id=q.id RETURNING * INTO q;
  INSERT INTO private.coupon_quote_audit(quote_id,actor_id,action,revision) VALUES(q.id,actor,'expired',q.revision);
 END LOOP;
 SELECT * INTO q FROM private.coupon_quotes WHERE coupon_id=c.id AND status IN('quoted','accepted');
 IF q.id IS NOT NULL THEN
  IF q.owner_id<>actor OR q.status<>'quoted' THEN RAISE EXCEPTION 'COUPON_CONFLICT';END IF;
  RETURN private.support_finish_request(_request_id,'coupon_quote_create',payload,private.coupon_quote_json(q));
 END IF;
 INSERT INTO private.coupon_quotes(owner_id,coupon_id,counselor_id,policy_id,base_amount,discount_amount,final_amount,coupon_revision,expires_at)
 VALUES(actor,c.id,o.counselor_id,o.policy_id,o.reference_price,o.discount_amount,o.reference_price-o.discount_amount,c.revision,least(c.expires_at,clock_timestamp()+interval '5 minutes')) RETURNING * INTO q;
 INSERT INTO private.coupon_quote_audit(quote_id,actor_id,action,revision) VALUES(q.id,actor,'quoted',q.revision);
 RETURN private.support_finish_request(_request_id,'coupon_quote_create',payload,private.coupon_quote_json(q));
END $$;
CREATE FUNCTION public.coupon_quote_action(_id uuid,_action text,_expected_revision integer,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.benefit_actor();c private.benefit_coupons;o private.counselor_coupon_offers;q private.coupon_quotes;cached jsonb;payload jsonb;old_status text;
BEGIN
 IF _id IS NULL OR _action IS NULL OR _action NOT IN('accept','cancel') OR _expected_revision IS NULL OR _expected_revision<1 THEN RAISE EXCEPTION 'COUPON_INVALID';END IF;
 SELECT * INTO q FROM private.coupon_quotes WHERE id=_id AND owner_id=actor;
 IF NOT FOUND THEN RAISE EXCEPTION 'COUPON_NOT_FOUND';END IF;
 payload:=jsonb_build_array(_id,_action,_expected_revision);cached:=private.support_cached_request(_request_id,'coupon_quote_action',payload);IF cached IS NOT NULL THEN RETURN cached;END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('benefit-coupon:'||q.coupon_id::text,0));
 SELECT * INTO q FROM private.coupon_quotes WHERE id=_id FOR UPDATE;
 SELECT * INTO c FROM private.benefit_coupons WHERE id=q.coupon_id AND owner_id=actor FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'COUPON_NOT_FOUND';END IF;
 IF q.revision<>_expected_revision THEN RAISE EXCEPTION 'COUPON_CONFLICT';END IF;
 old_status:=q.status;
 IF _action='accept' THEN
  IF q.status<>'quoted' OR q.expires_at<=clock_timestamp() OR c.status<>'available' OR c.expires_at<=clock_timestamp() OR c.revision<>q.coupon_revision THEN RAISE EXCEPTION 'COUPON_UNUSABLE';END IF;
  SELECT * INTO o FROM private.counselor_coupon_offers WHERE policy_id=q.policy_id FOR SHARE;
  PERFORM 1 FROM public.tarotists WHERE id=o.counselor_id FOR SHARE;
  IF NOT private.coupon_offer_visible(o) OR clock_timestamp()<o.starts_at OR clock_timestamp()>=o.ends_at THEN RAISE EXCEPTION 'COUPON_TARGET_UNAVAILABLE';END IF;
  UPDATE private.coupon_quotes SET status='accepted',revision=revision+1,updated_at=clock_timestamp() WHERE id=q.id RETURNING * INTO q;
  PERFORM public.benefit_coupon_action(c.id,'use',c.revision,gen_random_uuid());
 ELSE
  IF q.status NOT IN('quoted','accepted') THEN RAISE EXCEPTION 'COUPON_UNUSABLE';END IF;
  UPDATE private.coupon_quotes SET status='cancelled',revision=revision+1,updated_at=clock_timestamp() WHERE id=q.id RETURNING * INTO q;
  IF old_status='accepted' THEN PERFORM public.benefit_coupon_action(c.id,'undo_use',c.revision,gen_random_uuid());END IF;
 END IF;
 INSERT INTO private.coupon_quote_audit(quote_id,actor_id,action,revision) VALUES(q.id,actor,q.status,q.revision);
 RETURN private.support_finish_request(_request_id,'coupon_quote_action',payload,private.coupon_quote_json(q));
END $$;
CREATE FUNCTION public.coupon_quote_dashboard() RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.benefit_actor();
BEGIN
 RETURN jsonb_build_object('testMode',true,'offers',coalesce((SELECT jsonb_agg(private.coupon_offer_json(o) ORDER BY o.created_at DESC) FROM private.counselor_coupon_offers o WHERE EXISTS(SELECT 1 FROM private.benefit_coupons c WHERE c.owner_id=actor AND c.policy_id=o.policy_id)),'[]'),
 'quotes',coalesce((SELECT jsonb_agg(private.coupon_quote_json(q) ORDER BY q.created_at DESC,q.id) FROM private.coupon_quotes q WHERE q.owner_id=actor),'[]'));
END $$;
REVOKE ALL ON FUNCTION private.coupon_offer_visible(private.counselor_coupon_offers),private.coupon_offer_json(private.counselor_coupon_offers),private.coupon_quote_guard(),private.coupon_quote_json(private.coupon_quotes) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.counselor_coupon_list(uuid),public.counselor_coupon_admin(),public.counselor_coupon_create(uuid,jsonb,integer,timestamptz,timestamptz,text,uuid),public.counselor_coupon_publish(uuid,boolean,integer,text,uuid),public.coupon_quote_create(uuid,uuid,text,integer,uuid),public.coupon_quote_action(uuid,text,integer,uuid),public.coupon_quote_dashboard() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.counselor_coupon_list(uuid) TO anon,authenticated;
GRANT EXECUTE ON FUNCTION public.counselor_coupon_admin(),public.counselor_coupon_create(uuid,jsonb,integer,timestamptz,timestamptz,text,uuid),public.counselor_coupon_publish(uuid,boolean,integer,text,uuid),public.coupon_quote_create(uuid,uuid,text,integer,uuid),public.coupon_quote_action(uuid,text,integer,uuid),public.coupon_quote_dashboard() TO authenticated;


-- Catalog and existing wallet retain prior public projections and gift flags.
CREATE OR REPLACE FUNCTION private.catalog_card(_counselor_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
 SELECT jsonb_build_object(
  'id',t.id,'name',t.name,'title',t.title,'specialty',t.specialty,
  'photoUrl',CASE WHEN p.counselor_id IS NOT NULL THEN
      CASE WHEN p.photo_url<>'' AND private.catalog_safe_url(p.photo_url) THEN p.photo_url ELSE NULL END
    WHEN t.public_photo_url<>'' AND private.catalog_safe_url(t.public_photo_url) THEN t.public_photo_url ELSE NULL END,
  'price30min',t.price_30min,'region',COALESCE(p.region,''),'fields',COALESCE(p.fields,ARRAY['tarot']),
  'methods',COALESCE(p.methods,ARRAY['booking']),'concernTags',COALESCE(p.concern_tags,'{}'),
  'styleTags',COALESCE(p.style_tags,'{}'),'presence',private.public_presence_state(t.id),
  'todayAvailable',EXISTS(SELECT 1 FROM public.get_available_booking_slots(t.id,(now() AT TIME ZONE 'Asia/Seoul')::date,30) s WHERE s.available),
  'reviewCount',(SELECT count(*) FROM private.consultation_reviews r JOIN public.bookings b ON b.id=r.booking_id
    WHERE r.tarotist_id=t.id AND r.deleted_at IS NULL AND r.hidden_at IS NULL AND b.payment_environment='live'),
  'averageRating',(SELECT avg(r.rating) FROM private.consultation_reviews r JOIN public.bookings b ON b.id=r.booking_id
    WHERE r.tarotist_id=t.id AND r.deleted_at IS NULL AND r.hidden_at IS NULL AND b.payment_environment='live'),
  'createdAt',t.created_at,
  'coupon',(SELECT private.coupon_offer_json(o) FROM private.counselor_coupon_offers o WHERE o.counselor_id=t.id AND private.coupon_offer_visible(o) ORDER BY o.discount_amount DESC,o.policy_id LIMIT 1),
  'trialFlash',(SELECT f.card||jsonb_build_object('serverTime',statement_timestamp()) FROM private.trial_flash_public_rows(t.id) f
    WHERE f.phase IN('available','sold_out','scheduled')
    ORDER BY CASE f.phase WHEN 'available' THEN 1 WHEN 'sold_out' THEN 2 ELSE 3 END,f.ends_at,f.id LIMIT 1))
 FROM public.tarotists t LEFT JOIN private.catalog_profiles p ON p.counselor_id=t.id WHERE t.id=_counselor_id
$$;
CREATE OR REPLACE FUNCTION public.list_catalog_counselors(_query jsonb DEFAULT '{}') RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE q text; region_filter text; concern_filter text; field_filter text; method_filter text;
 sorting text; pg integer; sz integer; only_online boolean; only_today boolean; only_coupons boolean; result jsonb;
BEGIN
 IF _query IS NULL OR jsonb_typeof(_query)<>'object' OR EXISTS(SELECT 1 FROM jsonb_object_keys(_query) k
  WHERE k NOT IN ('query','region','concern','field','method','online','today','coupons','sort','page','size')) THEN RAISE EXCEPTION 'Invalid catalog query'; END IF;
 q:=btrim(COALESCE(_query->>'query','')); region_filter:=btrim(COALESCE(_query->>'region','')); concern_filter:=btrim(COALESCE(_query->>'concern',''));
 field_filter:=COALESCE(_query->>'field','all'); method_filter:=COALESCE(_query->>'method','all'); sorting:=COALESCE(_query->>'sort','name');
 pg:=COALESCE((_query->>'page')::integer,1); sz:=COALESCE((_query->>'size')::integer,12);
 only_coupons:=COALESCE((_query->>'coupons')::boolean,false);
 only_online:=COALESCE((_query->>'online')::boolean,false); only_today:=COALESCE((_query->>'today')::boolean,false);
 IF char_length(q)>80 OR char_length(region_filter)>40 OR char_length(concern_filter)>30 OR field_filter NOT IN ('all','tarot')
  OR method_filter NOT IN ('all','booking') OR sorting NOT IN ('name','newest','price_asc','reviews','rating')
  OR pg NOT BETWEEN 1 AND 1000 OR sz NOT BETWEEN 1 AND 24 THEN RAISE EXCEPTION 'Unsupported catalog query'; END IF;
 WITH cards AS MATERIALIZED (SELECT private.catalog_card(t.id) card FROM public.tarotists t WHERE t.is_active),
 filtered AS (SELECT card FROM cards WHERE
  (q='' OR position(lower(q) in lower((card->>'name')||' '||(card->>'title')||' '||(card->>'specialty')||' '||(card->>'region')||' '||(card->'concernTags')::text))>0)
  AND (region_filter='' OR card->>'region'=region_filter)
  AND (concern_filter='' OR card->'concernTags' ? concern_filter)
  AND (NOT only_online OR card->>'presence'='online')
  AND (NOT only_coupons OR card->'coupon' IS DISTINCT FROM 'null'::jsonb AND card ? 'coupon')
  AND (NOT only_today OR (card->>'todayAvailable')::boolean)),
 ordered AS (SELECT card,row_number() OVER(ORDER BY
  CASE WHEN sorting='newest' THEN card->>'createdAt' END DESC,
  CASE WHEN sorting='price_asc' THEN (card->>'price30min')::integer END ASC,
  CASE WHEN sorting='reviews' THEN (card->>'reviewCount')::integer END DESC,
  CASE WHEN sorting='rating' THEN (card->>'averageRating')::numeric END DESC NULLS LAST,
  card->>'name',card->>'id') position FROM filtered)
 SELECT jsonb_build_object('items',COALESCE((SELECT jsonb_agg(card ORDER BY position) FROM ordered WHERE position>(pg-1)*sz AND position<=pg*sz),'[]'),
  'total',(SELECT count(*) FROM filtered),'page',pg,'size',sz,
  'regions',COALESCE((SELECT jsonb_agg(region ORDER BY region) FROM (SELECT DISTINCT card->>'region' region FROM cards WHERE card->>'region'<>'') r),'[]'),
  'concerns',COALESCE((SELECT jsonb_agg(tag ORDER BY tag) FROM (SELECT DISTINCT jsonb_array_elements_text(card->'concernTags') tag FROM cards) c),'[]')) INTO result;
 RETURN result;
END $$;
CREATE OR REPLACE FUNCTION public.benefit_dashboard(_page integer DEFAULT 1) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.support_require_user();p private.benefit_policies;coupons jsonb;events jsonb;total integer;balance integer;
BEGIN
 IF _page IS NULL OR _page NOT BETWEEN 1 AND 10000 THEN RAISE EXCEPTION 'BENEFIT_INVALID';END IF;
 IF NOT EXISTS(SELECT 1 FROM private.benefit_settings WHERE singleton AND allow_test) OR NOT EXISTS(SELECT 1 FROM private.benefit_test_participants WHERE user_id=actor) THEN RETURN jsonb_build_object('available',false,'testMode',true);END IF;
 SELECT v.* INTO p FROM private.benefit_policies v JOIN private.benefit_settings s ON s.active_policy=v.id WHERE s.singleton;
 SELECT w.balance INTO balance FROM private.benefit_wallets w WHERE user_id=actor;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',c.id,'policyId',c.policy_id,'targeted',EXISTS(SELECT 1 FROM private.counselor_coupon_offers o WHERE o.policy_id=c.policy_id),'title',v.title,'policyVersion',v.version,'cost',c.cost,'status',CASE WHEN c.status='available' AND c.expires_at<=now() THEN 'expired' ELSE c.status END,'revision',c.revision,'expiresAt',c.expires_at,'issuedAt',c.issued_at,'giftPending',EXISTS(SELECT 1 FROM private.benefit_gifts g WHERE g.coupon_id=c.id AND g.status='pending'),'giftReceived',EXISTS(SELECT 1 FROM private.benefit_gifts g WHERE g.coupon_id=c.id AND g.status='accepted'),'canReturn',NOT EXISTS(SELECT 1 FROM private.benefit_gifts g WHERE g.coupon_id=c.id AND g.status IN('pending','accepted'))) ORDER BY c.issued_at DESC,c.id),'[]') INTO coupons FROM private.benefit_coupons c JOIN private.benefit_policies v ON v.id=c.policy_id WHERE c.owner_id=actor;
 SELECT count(*) INTO total FROM private.benefit_events WHERE owner_id=actor;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',e.id,'kind',e.kind,'points',e.points,'balanceAfter',e.balance_after,'createdAt',e.created_at,'policyVersion',v.version) ORDER BY e.id DESC),'[]') INTO events FROM(SELECT * FROM private.benefit_events WHERE owner_id=actor ORDER BY id DESC LIMIT 20 OFFSET (_page-1)*20)e LEFT JOIN private.benefit_policies v ON v.id=e.policy_id;
 RETURN jsonb_build_object('available',true,'testMode',true,'policy',CASE WHEN p.id IS NOT NULL THEN private.benefit_policy_json(p) END,'balance',COALESCE(balance,0),'attendedToday',EXISTS(SELECT 1 FROM private.benefit_attendance WHERE user_id=actor AND day=(now() AT TIME ZONE 'Asia/Seoul')::date),'day',(now() AT TIME ZONE 'Asia/Seoul')::date,'coupons',coupons,'events',events,'total',total,'page',_page,'size',20,'stockRemaining',CASE WHEN p.id IS NOT NULL THEN greatest(0,p.total_stock-(SELECT count(*) FROM private.benefit_coupons WHERE policy_id=p.id)) END,'myPolicyIssued',CASE WHEN p.id IS NOT NULL THEN (SELECT count(*) FROM private.benefit_events WHERE policy_id=p.id AND owner_id=actor AND kind='exchange') ELSE 0 END);
END $$;
COMMIT;
