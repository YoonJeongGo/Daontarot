-- 143. Isolated trial inventory for the existing booking/30-minute product.
-- No booking confirmation, money, coupon/point movement, external transport, or old SQL edits.
-- Eligibility/expiry uses live time after locks; transaction timestamps remain audit identities only.
BEGIN;
CREATE TABLE private.trial_flash_settings(singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),allow_test boolean NOT NULL DEFAULT false);
INSERT INTO private.trial_flash_settings VALUES(true,false);
CREATE TABLE private.trial_flash_sales(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),series_id uuid NOT NULL,round_no integer NOT NULL CHECK(round_no>0),
 previous_id uuid REFERENCES private.trial_flash_sales(id),counselor_id uuid NOT NULL REFERENCES public.tarotists(id),
 title text NOT NULL CHECK(char_length(btrim(title)) BETWEEN 1 AND 80),product_code text NOT NULL DEFAULT 'booking_30' CHECK(product_code='booking_30'),
 starts_at timestamptz NOT NULL,ends_at timestamptz NOT NULL,reference_price integer NOT NULL CHECK(reference_price>0),
 trial_price integer NOT NULL CHECK(trial_price>0 AND trial_price<=reference_price),total_stock integer NOT NULL CHECK(total_stock BETWEEN 1 AND 10000),
 held_stock integer NOT NULL DEFAULT 0 CHECK(held_stock>=0 AND held_stock<=total_stock),per_user_limit integer NOT NULL CHECK(per_user_limit BETWEEN 1 AND 20),
 hold_minutes integer NOT NULL CHECK(hold_minutes BETWEEN 1 AND 1440),published boolean NOT NULL DEFAULT false,
 revision integer NOT NULL DEFAULT 1 CHECK(revision>0),last_phase text NOT NULL DEFAULT 'hidden',ever_sold_out boolean NOT NULL DEFAULT false,
 reopen_sequence integer NOT NULL DEFAULT 0,created_by uuid NOT NULL REFERENCES auth.users(id),created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK(ends_at>starts_at AND ends_at<=starts_at+interval '90 days'),UNIQUE(series_id,round_no)
);
CREATE TABLE private.trial_flash_versions(sale_id uuid NOT NULL REFERENCES private.trial_flash_sales(id),revision integer NOT NULL,snapshot jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(sale_id,revision));
CREATE TABLE private.trial_flash_claims(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),sale_id uuid NOT NULL REFERENCES private.trial_flash_sales(id),owner_id uuid NOT NULL REFERENCES auth.users(id),
 quantity integer NOT NULL CHECK(quantity BETWEEN 1 AND 20),status text NOT NULL DEFAULT 'held' CHECK(status IN('held','cancelled','expired')),
 snapshot jsonb NOT NULL,expires_at timestamptz NOT NULL,revision integer NOT NULL DEFAULT 1,created_at timestamptz NOT NULL DEFAULT now(),ended_at timestamptz
);
CREATE INDEX trial_flash_claim_expiry ON private.trial_flash_claims(expires_at) WHERE status='held';
CREATE TABLE private.trial_flash_requests(actor_id uuid NOT NULL REFERENCES auth.users(id),request_id uuid NOT NULL,payload jsonb NOT NULL,target_id uuid NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(actor_id,request_id));
CREATE TABLE private.trial_flash_audit(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,sale_id uuid NOT NULL REFERENCES private.trial_flash_sales(id),claim_id uuid,actor_id uuid,action text NOT NULL CHECK(action IN('create','edit','publish','stop','claim','cancel','expire','reopen','dispatch','suppress')),revision integer NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE private.trial_flash_reopen_events(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),sale_id uuid NOT NULL REFERENCES private.trial_flash_sales(id),series_id uuid NOT NULL,round_no integer NOT NULL,sequence integer NOT NULL,reason text NOT NULL CHECK(reason IN('stock_restored','new_round')),created_at timestamptz NOT NULL DEFAULT now(),processed_at timestamptz,suppressed boolean NOT NULL DEFAULT false,UNIQUE(series_id,round_no,sequence));
CREATE TABLE private.trial_flash_deliveries(event_id uuid NOT NULL REFERENCES private.trial_flash_reopen_events(id),owner_id uuid NOT NULL REFERENCES auth.users(id),notification_id uuid NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(event_id,owner_id));
CREATE TABLE private.trial_flash_runs(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),started_at timestamptz NOT NULL DEFAULT now(),finished_at timestamptz,processed integer NOT NULL DEFAULT 0,delivered integer NOT NULL DEFAULT 0,execution_role text NOT NULL);
ALTER TABLE private.trial_flash_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.trial_flash_sales ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.trial_flash_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.trial_flash_claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.trial_flash_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.trial_flash_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.trial_flash_reopen_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.trial_flash_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.trial_flash_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.trial_flash_settings,private.trial_flash_sales,private.trial_flash_versions,private.trial_flash_claims,private.trial_flash_requests,private.trial_flash_audit,private.trial_flash_reopen_events,private.trial_flash_deliveries,private.trial_flash_runs FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON SEQUENCE private.trial_flash_audit_id_seq FROM PUBLIC,anon,authenticated,service_role;

ALTER TABLE public.notifications DROP CONSTRAINT notifications_internal_destination;
ALTER TABLE public.notifications ADD CONSTRAINT notifications_internal_destination CHECK(destination IS NULL OR
 (event_key IS NOT NULL AND (destination IN('/counselor-apply','/counselor-profile') OR
 destination ~ '^/(news|questions|community/post|counselor-events|trial-deals)/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')));

CREATE FUNCTION private.trial_flash_actor() RETURNS uuid LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE a uuid:=auth.uid();BEGIN
 IF a IS NULL THEN RAISE EXCEPTION 'FLASH_AUTH_REQUIRED';END IF;
 IF NOT EXISTS(SELECT 1 FROM private.trial_flash_settings WHERE singleton AND allow_test) OR NOT EXISTS(SELECT 1 FROM private.benefit_test_participants WHERE user_id=a) THEN RAISE EXCEPTION 'FLASH_UNAVAILABLE';END IF;
 RETURN a;END $$;
CREATE FUNCTION private.trial_flash_phase(s private.trial_flash_sales) RETURNS text LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
 SELECT CASE WHEN NOT s.published OR NOT EXISTS(SELECT 1 FROM public.tarotists WHERE id=s.counselor_id AND is_active) THEN 'hidden'
 WHEN clock_timestamp()<s.starts_at THEN 'scheduled' WHEN clock_timestamp()>=s.ends_at THEN 'ended' WHEN s.held_stock>=s.total_stock THEN 'sold_out' ELSE 'available' END $$;
CREATE FUNCTION private.trial_flash_sync(_id uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE s private.trial_flash_sales;c record;phase text;reason text;checked_at timestamptz;BEGIN
 SELECT * INTO s FROM private.trial_flash_sales WHERE id=_id FOR UPDATE;IF NOT FOUND THEN RETURN;END IF;
 checked_at:=clock_timestamp();
 FOR c IN UPDATE private.trial_flash_claims SET status='expired',revision=revision+1,ended_at=checked_at WHERE sale_id=_id AND status='held' AND expires_at<=checked_at RETURNING id,quantity LOOP
  UPDATE private.trial_flash_sales SET held_stock=held_stock-c.quantity,updated_at=now() WHERE id=_id;
  INSERT INTO private.trial_flash_audit(sale_id,claim_id,action,revision) VALUES(_id,c.id,'expire',s.revision);
 END LOOP;
 SELECT * INTO s FROM private.trial_flash_sales WHERE id=_id;phase:=private.trial_flash_phase(s);
 IF phase='available' AND s.last_phase='sold_out' THEN reason:='stock_restored';
 ELSIF phase='available' AND s.reopen_sequence=0 AND s.previous_id IS NOT NULL AND s.last_phase IN('hidden','scheduled') AND EXISTS(SELECT 1 FROM private.trial_flash_sales WHERE id=s.previous_id AND ever_sold_out) THEN reason:='new_round';END IF;
 UPDATE private.trial_flash_sales SET last_phase=phase,ever_sold_out=ever_sold_out OR phase='sold_out' WHERE id=_id;
 IF reason IS NOT NULL THEN
  UPDATE private.trial_flash_sales SET reopen_sequence=reopen_sequence+1 WHERE id=_id RETURNING * INTO s;
  INSERT INTO private.trial_flash_reopen_events(sale_id,series_id,round_no,sequence,reason,created_at) VALUES(_id,s.series_id,s.round_no,s.reopen_sequence,reason,clock_timestamp());
  INSERT INTO private.trial_flash_audit(sale_id,action,revision) VALUES(_id,'reopen',s.revision);
 END IF;
END $$;
CREATE FUNCTION private.trial_flash_json(_id uuid) RETURNS jsonb LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
 SELECT jsonb_build_object('id',s.id,'seriesId',s.series_id,'round',s.round_no,'counselorId',s.counselor_id,'counselorName',t.name,'title',s.title,
 'productCode',s.product_code,'method','booking','durationMin',30,'startsAt',s.starts_at,'endsAt',s.ends_at,'referencePrice',s.reference_price,'trialPrice',s.trial_price,
 'totalStock',s.total_stock,'remaining',s.total_stock-s.held_stock,'perUserLimit',s.per_user_limit,'holdMinutes',s.hold_minutes,'published',s.published,
 'revision',s.revision,'phase',private.trial_flash_phase(s),'testMode',true)
 FROM private.trial_flash_sales s JOIN public.tarotists t ON t.id=s.counselor_id WHERE s.id=_id $$;
CREATE FUNCTION private.trial_flash_claim_json(_id uuid,_actor uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
 SELECT jsonb_build_object('id',c.id,'saleId',c.sale_id,'quantity',c.quantity,'status',c.status,'snapshot',c.snapshot,'expiresAt',c.expires_at,'revision',c.revision,'createdAt',c.created_at,
 'saleAvailable',EXISTS(SELECT 1 FROM private.trial_flash_sales s JOIN public.tarotists t ON t.id=s.counselor_id WHERE s.id=c.sale_id AND s.published AND t.is_active))
 FROM private.trial_flash_claims c WHERE c.id=_id AND c.owner_id=_actor $$;
CREATE FUNCTION private.trial_flash_cached(_actor uuid,_request uuid,_payload jsonb) RETURNS uuid LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE r private.trial_flash_requests;BEGIN
 IF _request IS NULL THEN RAISE EXCEPTION 'FLASH_INVALID';END IF;
 SELECT * INTO r FROM private.trial_flash_requests WHERE actor_id=_actor AND request_id=_request;
 IF FOUND AND r.payload IS DISTINCT FROM _payload THEN RAISE EXCEPTION 'FLASH_REQUEST_CONFLICT';END IF;RETURN r.target_id;END $$;

CREATE FUNCTION public.trial_flash_list(_page integer DEFAULT 1,_mine boolean DEFAULT false) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE a uuid:=private.trial_flash_actor();s record;items jsonb;total integer;pg integer;BEGIN
 IF _page IS NULL OR _page<1 OR _page>10000 OR _mine IS NULL THEN RAISE EXCEPTION 'FLASH_INVALID';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('trial-flash-inventory',0));
 FOR s IN SELECT id FROM private.trial_flash_sales WHERE published OR id IN(SELECT sale_id FROM private.trial_flash_claims WHERE owner_id=a) ORDER BY id LOOP PERFORM private.trial_flash_sync(s.id);END LOOP;
 IF _mine THEN
  SELECT count(*) INTO total FROM private.trial_flash_claims WHERE owner_id=a;pg:=least(_page,greatest(1,(total+19)/20));
  SELECT COALESCE(jsonb_agg(private.trial_flash_claim_json(id,a) ORDER BY created_at DESC,id),'[]') INTO items FROM(SELECT id,created_at FROM private.trial_flash_claims WHERE owner_id=a ORDER BY created_at DESC,id LIMIT 20 OFFSET(pg-1)*20)c;
 ELSE
  SELECT count(*) INTO total FROM private.trial_flash_sales s JOIN public.tarotists t ON t.id=s.counselor_id WHERE s.published AND t.is_active;pg:=least(_page,greatest(1,(total+19)/20));
  SELECT COALESCE(jsonb_agg(private.trial_flash_json(id) ORDER BY created_at DESC,id),'[]') INTO items FROM(SELECT s.id,s.created_at FROM private.trial_flash_sales s JOIN public.tarotists t ON t.id=s.counselor_id WHERE s.published AND t.is_active ORDER BY s.created_at DESC,s.id LIMIT 20 OFFSET(pg-1)*20)c;
 END IF;
 RETURN jsonb_build_object('actorId',a,'items',items,'total',total,'page',pg,'size',20,'serverTime',clock_timestamp(),'testMode',true);END $$;
CREATE FUNCTION public.trial_flash_get(_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE a uuid:=private.trial_flash_actor();s private.trial_flash_sales;BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('trial-flash-inventory',0));PERFORM private.trial_flash_sync(_id);
 SELECT * INTO s FROM private.trial_flash_sales WHERE id=_id;
 IF NOT FOUND OR NOT s.published OR NOT EXISTS(SELECT 1 FROM public.tarotists WHERE id=s.counselor_id AND is_active) THEN RAISE EXCEPTION 'FLASH_UNAVAILABLE';END IF;
 RETURN jsonb_build_object('actorId',a,'sale',private.trial_flash_json(_id),'myHeld',COALESCE((SELECT sum(quantity) FROM private.trial_flash_claims WHERE sale_id=_id AND owner_id=a AND status='held'),0),'serverTime',clock_timestamp());END $$;
CREATE FUNCTION public.trial_flash_management() RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE a uuid:=private.trial_flash_actor();isadmin boolean:=private.has_role(a,'admin');s record;BEGIN
 IF NOT isadmin AND NOT EXISTS(SELECT 1 FROM public.tarotists WHERE user_id=a) THEN RAISE EXCEPTION 'FLASH_FORBIDDEN';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('trial-flash-inventory',0));
 FOR s IN SELECT id FROM private.trial_flash_sales WHERE private.can_manage_tarotist(counselor_id) ORDER BY id LOOP PERFORM private.trial_flash_sync(s.id);END LOOP;
 RETURN jsonb_build_object('actorId',a,'serverTime',clock_timestamp(),'counselors',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',id,'name',name,'price',price_30min,'active',is_active) ORDER BY name,id) FROM public.tarotists WHERE isadmin OR user_id=a),'[]'),
 'items',COALESCE((SELECT jsonb_agg(private.trial_flash_json(id) ORDER BY created_at DESC,id) FROM private.trial_flash_sales WHERE private.can_manage_tarotist(counselor_id)),'[]'));END $$;
CREATE FUNCTION public.trial_flash_save(_sale_id uuid,_previous_id uuid,_counselor_id uuid,_title text,_starts_at timestamptz,_ends_at timestamptz,_trial_price integer,_total_stock integer,_per_user_limit integer,_hold_minutes integer,_expected_revision integer,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE a uuid:=private.trial_flash_actor();s private.trial_flash_sales;prev private.trial_flash_sales;target uuid;price integer;payload jsonb;result jsonb;BEGIN
 IF _counselor_id IS NULL OR _title IS NULL OR char_length(btrim(_title)) NOT BETWEEN 1 AND 80 OR _starts_at IS NULL OR _ends_at IS NULL OR _ends_at<=_starts_at OR _ends_at>_starts_at+interval '90 days' OR _trial_price IS NULL OR _trial_price<1 OR _total_stock IS NULL OR _total_stock NOT BETWEEN 1 AND 10000 OR _per_user_limit IS NULL OR _per_user_limit NOT BETWEEN 1 AND 20 OR _hold_minutes IS NULL OR _hold_minutes NOT BETWEEN 1 AND 1440 OR _expected_revision IS NULL THEN RAISE EXCEPTION 'FLASH_INVALID';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('trial-flash-inventory',0));
 SELECT price_30min INTO price FROM public.tarotists WHERE id=_counselor_id AND is_active FOR SHARE;
 IF NOT FOUND OR NOT private.can_manage_tarotist(_counselor_id) THEN RAISE EXCEPTION 'FLASH_FORBIDDEN';END IF;
 payload:=jsonb_build_array('save',_sale_id,_previous_id,_counselor_id,btrim(_title),_starts_at,_ends_at,_trial_price,_total_stock,_per_user_limit,_hold_minutes,_expected_revision);
 target:=private.trial_flash_cached(a,_request_id,payload);
 IF target IS NOT NULL THEN
  IF NOT EXISTS(SELECT 1 FROM private.trial_flash_sales WHERE id=target AND counselor_id=_counselor_id AND private.can_manage_tarotist(counselor_id)) THEN RAISE EXCEPTION 'FLASH_FORBIDDEN';END IF;
  RETURN jsonb_build_object('actorId',a,'sale',private.trial_flash_json(target));END IF;
 IF _trial_price>price THEN RAISE EXCEPTION 'FLASH_INVALID_PRICE';END IF;
 IF _ends_at<=clock_timestamp() THEN RAISE EXCEPTION 'FLASH_FUTURE_REQUIRED';END IF;
 IF _sale_id IS NULL THEN
  IF _expected_revision<>0 OR _starts_at<clock_timestamp() THEN RAISE EXCEPTION 'FLASH_FUTURE_REQUIRED';END IF;
  target:=gen_random_uuid();
  IF _previous_id IS NOT NULL THEN
   SELECT * INTO prev FROM private.trial_flash_sales WHERE id=_previous_id AND counselor_id=_counselor_id FOR UPDATE;
   IF NOT FOUND OR (prev.published AND prev.ends_at>clock_timestamp()) OR EXISTS(SELECT 1 FROM private.trial_flash_sales WHERE series_id=prev.series_id AND round_no>prev.round_no) THEN RAISE EXCEPTION 'FLASH_ROUND_CONFLICT';END IF;
  END IF;
  INSERT INTO private.trial_flash_sales(id,series_id,round_no,previous_id,counselor_id,title,starts_at,ends_at,reference_price,trial_price,total_stock,per_user_limit,hold_minutes,created_by)
  VALUES(target,COALESCE(prev.series_id,target),COALESCE(prev.round_no,0)+1,_previous_id,_counselor_id,btrim(_title),_starts_at,_ends_at,price,_trial_price,_total_stock,_per_user_limit,_hold_minutes,a);
 ELSE
  PERFORM private.trial_flash_sync(_sale_id);SELECT * INTO s FROM private.trial_flash_sales WHERE id=_sale_id FOR UPDATE;
  IF NOT FOUND OR s.counselor_id<>_counselor_id OR _previous_id IS NOT NULL THEN RAISE EXCEPTION 'FLASH_FORBIDDEN';END IF;
  IF s.revision<>_expected_revision THEN RAISE EXCEPTION 'FLASH_CONFLICT';END IF;
  IF _total_stock<s.held_stock THEN RAISE EXCEPTION 'FLASH_STOCK_BELOW_HELD';END IF;
  UPDATE private.trial_flash_sales SET title=btrim(_title),starts_at=_starts_at,ends_at=_ends_at,reference_price=price,trial_price=_trial_price,total_stock=_total_stock,per_user_limit=_per_user_limit,hold_minutes=_hold_minutes,revision=revision+1,updated_at=now() WHERE id=_sale_id;target:=_sale_id;
 END IF;
 PERFORM private.trial_flash_sync(target);result:=private.trial_flash_json(target);
 INSERT INTO private.trial_flash_versions VALUES(target,(result->>'revision')::integer,result,now());
 INSERT INTO private.trial_flash_audit(sale_id,actor_id,action,revision) VALUES(target,a,CASE WHEN _sale_id IS NULL THEN 'create' ELSE 'edit' END,(result->>'revision')::integer);
 INSERT INTO private.trial_flash_requests VALUES(a,_request_id,payload,target,now());
 RETURN jsonb_build_object('actorId',a,'sale',result);END $$;
CREATE FUNCTION public.trial_flash_publish(_id uuid,_publish boolean,_expected_revision integer,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE a uuid:=private.trial_flash_actor();s private.trial_flash_sales;payload jsonb;cached uuid;BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('trial-flash-inventory',0));SELECT * INTO s FROM private.trial_flash_sales WHERE id=_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'FLASH_FORBIDDEN';END IF;
 PERFORM 1 FROM public.tarotists WHERE id=s.counselor_id FOR SHARE;
 IF NOT private.can_manage_tarotist(s.counselor_id) THEN RAISE EXCEPTION 'FLASH_FORBIDDEN';END IF;
 payload:=jsonb_build_array('publish',_id,_publish,_expected_revision);cached:=private.trial_flash_cached(a,_request_id,payload);
 IF cached IS NOT NULL THEN RETURN jsonb_build_object('actorId',a,'sale',private.trial_flash_json(_id));END IF;
 IF _publish IS NULL OR _expected_revision IS NULL OR s.revision<>_expected_revision THEN RAISE EXCEPTION 'FLASH_CONFLICT';END IF;
 IF _publish AND (s.ends_at<=clock_timestamp() OR NOT EXISTS(SELECT 1 FROM public.tarotists WHERE id=s.counselor_id AND is_active)) THEN RAISE EXCEPTION 'FLASH_UNAVAILABLE';END IF;
 UPDATE private.trial_flash_sales SET published=_publish,revision=revision+1,updated_at=now() WHERE id=_id;
 PERFORM private.trial_flash_sync(_id);
 INSERT INTO private.trial_flash_versions VALUES(_id,s.revision+1,private.trial_flash_json(_id),now());
 INSERT INTO private.trial_flash_audit(sale_id,actor_id,action,revision) VALUES(_id,a,CASE WHEN _publish THEN 'publish' ELSE 'stop' END,s.revision+1);
 INSERT INTO private.trial_flash_requests VALUES(a,_request_id,payload,_id,now());RETURN jsonb_build_object('actorId',a,'sale',private.trial_flash_json(_id));END $$;
CREATE FUNCTION public.trial_flash_claim(_sale_id uuid,_quantity integer,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE a uuid:=private.trial_flash_actor();s private.trial_flash_sales;payload jsonb;cached uuid;claimid uuid;owner uuid;held integer;snapshot jsonb;checked_at timestamptz;BEGIN
 IF _quantity IS NULL OR _quantity NOT BETWEEN 1 AND 20 THEN RAISE EXCEPTION 'FLASH_INVALID';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('trial-flash-inventory',0));payload:=jsonb_build_array('claim',_sale_id,_quantity);cached:=private.trial_flash_cached(a,_request_id,payload);
 IF cached IS NOT NULL THEN PERFORM private.trial_flash_sync(_sale_id);RETURN jsonb_build_object('actorId',a,'claim',private.trial_flash_claim_json(cached,a));END IF;
 SELECT * INTO s FROM private.trial_flash_sales WHERE id=_sale_id;IF NOT FOUND THEN RAISE EXCEPTION 'FLASH_UNAVAILABLE';END IF;
 SELECT user_id INTO owner FROM public.tarotists WHERE id=s.counselor_id FOR SHARE;
 IF owner=a THEN RAISE EXCEPTION 'FLASH_SELF_CLAIM';END IF;
 PERFORM private.trial_flash_sync(_sale_id);SELECT * INTO s FROM private.trial_flash_sales WHERE id=_sale_id FOR UPDATE;
 checked_at:=clock_timestamp();
 IF checked_at<s.starts_at OR checked_at>=s.ends_at OR private.trial_flash_phase(s)<>'available' THEN RAISE EXCEPTION 'FLASH_UNAVAILABLE';END IF;
 SELECT COALESCE(sum(quantity),0) INTO held FROM private.trial_flash_claims WHERE sale_id=_sale_id AND owner_id=a AND status='held';
 IF held+_quantity>s.per_user_limit THEN RAISE EXCEPTION 'FLASH_USER_LIMIT';END IF;
 IF s.total_stock-s.held_stock<_quantity THEN RAISE EXCEPTION 'FLASH_SOLD_OUT';END IF;
 snapshot:=private.trial_flash_json(_sale_id);
 INSERT INTO private.trial_flash_claims(sale_id,owner_id,quantity,snapshot,expires_at) VALUES(_sale_id,a,_quantity,snapshot,least(s.ends_at,checked_at+make_interval(mins=>s.hold_minutes))) RETURNING id INTO claimid;
 UPDATE private.trial_flash_sales SET held_stock=held_stock+_quantity,updated_at=now() WHERE id=_sale_id;
 INSERT INTO private.trial_flash_audit(sale_id,claim_id,actor_id,action,revision) VALUES(_sale_id,claimid,a,'claim',s.revision);
 INSERT INTO private.trial_flash_requests VALUES(a,_request_id,payload,claimid,now());PERFORM private.trial_flash_sync(_sale_id);
 RETURN jsonb_build_object('actorId',a,'claim',private.trial_flash_claim_json(claimid,a));END $$;
CREATE FUNCTION public.trial_flash_cancel(_claim_id uuid,_expected_revision integer,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE a uuid:=private.trial_flash_actor();c private.trial_flash_claims;payload jsonb;cached uuid;BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('trial-flash-inventory',0));SELECT * INTO c FROM private.trial_flash_claims WHERE id=_claim_id AND owner_id=a FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'FLASH_FORBIDDEN';END IF;
 payload:=jsonb_build_array('cancel',_claim_id,_expected_revision);cached:=private.trial_flash_cached(a,_request_id,payload);
 IF cached IS NOT NULL THEN RETURN jsonb_build_object('actorId',a,'claim',private.trial_flash_claim_json(_claim_id,a));END IF;
 PERFORM private.trial_flash_sync(c.sale_id);SELECT * INTO c FROM private.trial_flash_claims WHERE id=_claim_id;
 IF _expected_revision IS NULL OR c.revision<>_expected_revision THEN RAISE EXCEPTION 'FLASH_CONFLICT';END IF;
 IF c.status<>'held' THEN RAISE EXCEPTION 'FLASH_ENDED';END IF;
 UPDATE private.trial_flash_claims SET status='cancelled',revision=revision+1,ended_at=clock_timestamp() WHERE id=c.id;
 UPDATE private.trial_flash_sales SET held_stock=held_stock-c.quantity,updated_at=now() WHERE id=c.sale_id;
 INSERT INTO private.trial_flash_audit(sale_id,claim_id,actor_id,action,revision) VALUES(c.sale_id,c.id,a,'cancel',c.revision+1);
 INSERT INTO private.trial_flash_requests VALUES(a,_request_id,payload,c.id,now());PERFORM private.trial_flash_sync(c.sale_id);
 RETURN jsonb_build_object('actorId',a,'claim',private.trial_flash_claim_json(c.id,a));END $$;
CREATE FUNCTION public.trial_flash_audit(_sale_id uuid) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE a uuid:=private.trial_flash_actor();BEGIN
 IF NOT EXISTS(SELECT 1 FROM private.trial_flash_sales WHERE id=_sale_id AND private.can_manage_tarotist(counselor_id)) THEN RAISE EXCEPTION 'FLASH_FORBIDDEN';END IF;
 RETURN jsonb_build_object('actorId',a,'items',COALESCE((SELECT jsonb_agg(jsonb_build_object('action',action,'revision',revision,'createdAt',created_at) ORDER BY id DESC) FROM private.trial_flash_audit WHERE sale_id=_sale_id),'[]'));END $$;
CREATE FUNCTION private.process_trial_flash_sales() RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE runid uuid;s record;e private.trial_flash_reopen_events;sub record;nid uuid;processed_count integer:=0;delivered_count integer:=0;BEGIN
 INSERT INTO private.trial_flash_runs(execution_role) VALUES(session_user) RETURNING id INTO runid;
 IF EXISTS(SELECT 1 FROM private.trial_flash_settings WHERE singleton AND allow_test) THEN
  PERFORM pg_advisory_xact_lock(hashtextextended('trial-flash-inventory',0));
  FOR s IN SELECT id FROM private.trial_flash_sales WHERE published OR id IN(SELECT sale_id FROM private.trial_flash_claims WHERE status='held') ORDER BY id LOOP PERFORM private.trial_flash_sync(s.id);END LOOP;
  FOR e IN SELECT * FROM private.trial_flash_reopen_events WHERE processed_at IS NULL ORDER BY created_at,id FOR UPDATE LOOP
   PERFORM 1 FROM public.tarotists t JOIN private.trial_flash_sales f ON f.counselor_id=t.id WHERE f.id=e.sale_id FOR SHARE OF t;
   IF NOT EXISTS(SELECT 1 FROM private.trial_flash_sales f WHERE f.id=e.sale_id AND private.trial_flash_phase(f)='available') THEN
    UPDATE private.trial_flash_reopen_events SET processed_at=now(),suppressed=true WHERE id=e.id;
    INSERT INTO private.trial_flash_audit(sale_id,action,revision) SELECT e.sale_id,'suppress',revision FROM private.trial_flash_sales WHERE id=e.sale_id;CONTINUE;END IF;
   FOR sub IN SELECT cs.owner_id FROM private.counselor_subscriptions cs JOIN private.trial_flash_sales f ON f.counselor_id=cs.counselor_id
    JOIN private.benefit_test_participants p ON p.user_id=cs.owner_id WHERE f.id=e.sale_id AND cs.kind='flash_trial' AND cs.active AND cs.active_since<=e.created_at FOR UPDATE OF cs LOOP
    -- A consent row can wait on another transaction; recheck the live sale after that wait.
    IF NOT EXISTS(SELECT 1 FROM private.trial_flash_sales f WHERE f.id=e.sale_id AND private.trial_flash_phase(f)='available') THEN EXIT;END IF;
    nid:=NULL;
    INSERT INTO public.notifications(user_id,title,body,type,event_key,destination) VALUES(sub.owner_id,'시험 특가를 다시 신청할 수 있어요','수량이 다시 열렸어요. 실제 결제 없이 시험 신청만 할 수 있어요.','counselor_alert','flash-inventory:'||e.id::text,'/trial-deals/'||e.sale_id::text)
    ON CONFLICT(user_id,event_key) WHERE event_key IS NOT NULL DO NOTHING RETURNING id INTO nid;
    IF nid IS NOT NULL THEN INSERT INTO private.trial_flash_deliveries VALUES(e.id,sub.owner_id,nid,now());delivered_count:=delivered_count+1;END IF;
   END LOOP;
   UPDATE private.trial_flash_reopen_events SET processed_at=now() WHERE id=e.id;processed_count:=processed_count+1;
   INSERT INTO private.trial_flash_audit(sale_id,action,revision) SELECT e.sale_id,'dispatch',revision FROM private.trial_flash_sales WHERE id=e.sale_id;
  END LOOP;
 END IF;
 UPDATE private.trial_flash_runs SET finished_at=clock_timestamp(),processed=processed_count,delivered=delivered_count WHERE id=runid;
 RETURN jsonb_build_object('id',runid,'processed',processed_count,'delivered',delivered_count);END $$;
REVOKE ALL ON FUNCTION private.trial_flash_actor(),private.trial_flash_phase(private.trial_flash_sales),private.trial_flash_sync(uuid),private.trial_flash_json(uuid),private.trial_flash_claim_json(uuid,uuid),private.trial_flash_cached(uuid,uuid,jsonb),private.process_trial_flash_sales() FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.trial_flash_list(integer,boolean),public.trial_flash_get(uuid),public.trial_flash_management(),public.trial_flash_save(uuid,uuid,uuid,text,timestamptz,timestamptz,integer,integer,integer,integer,integer,uuid),public.trial_flash_publish(uuid,boolean,integer,uuid),public.trial_flash_claim(uuid,integer,uuid),public.trial_flash_cancel(uuid,integer,uuid),public.trial_flash_audit(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.trial_flash_list(integer,boolean),public.trial_flash_get(uuid),public.trial_flash_management(),public.trial_flash_save(uuid,uuid,uuid,text,timestamptz,timestamptz,integer,integer,integer,integer,integer,uuid),public.trial_flash_publish(uuid,boolean,integer,uuid),public.trial_flash_claim(uuid,integer,uuid),public.trial_flash_cancel(uuid,integer,uuid),public.trial_flash_audit(uuid) TO authenticated;
DO $$ BEGIN IF to_regprocedure('cron.schedule(text,text,text)') IS NOT NULL THEN PERFORM cron.schedule('daon-trial-flash-inventory-v1','* * * * *','SELECT private.process_trial_flash_sales();');END IF;END $$;
COMMIT;
