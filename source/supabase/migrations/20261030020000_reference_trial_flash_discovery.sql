BEGIN;
-- Local trial discovery only. Anonymous reads do not grant trial participation,
-- perform inventory writes, reveal claims, or turn trial quotes into payments.
CREATE FUNCTION private.trial_flash_public_rows(_counselor_id uuid DEFAULT NULL)
RETURNS TABLE(id uuid,counselor_id uuid,phase text,starts_at timestamptz,ends_at timestamptz,card jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
 WITH visible AS MATERIALIZED (
  SELECT s.*,t.name,t.price_30min,t.public_photo_url,p.photo_url,p.counselor_id AS profile_id,p.fields,
   COALESCE((SELECT sum(c.quantity) FROM private.trial_flash_claims c
     WHERE c.sale_id=s.id AND c.status='held' AND c.expires_at>statement_timestamp()),0)::integer AS active_held,
   (SELECT count(*) FROM private.consultation_reviews r JOIN public.bookings b ON b.id=r.booking_id
     WHERE r.tarotist_id=t.id AND r.deleted_at IS NULL AND r.hidden_at IS NULL AND b.payment_environment='live') AS review_count
  FROM private.trial_flash_sales s JOIN public.tarotists t ON t.id=s.counselor_id
  LEFT JOIN private.catalog_profiles p ON p.counselor_id=t.id
  WHERE s.published AND t.is_active AND s.product_code='booking_30'
   AND (_counselor_id IS NULL OR s.counselor_id=_counselor_id)
   AND EXISTS(SELECT 1 FROM private.trial_flash_settings WHERE singleton AND allow_test)
 ), cards AS (
  SELECT v.*,CASE WHEN statement_timestamp()<v.starts_at THEN 'scheduled'
    WHEN statement_timestamp()>=v.ends_at THEN 'ended'
    WHEN v.active_held>=v.total_stock THEN 'sold_out' ELSE 'available' END AS public_phase,
   CASE WHEN v.reference_price=v.price_30min AND v.reference_price>=v.trial_price THEN v.reference_price END AS valid_reference
  FROM visible v
 )
 SELECT c.id,c.counselor_id,c.public_phase,c.starts_at,c.ends_at,
  jsonb_build_object('id',c.id,'counselorId',c.counselor_id,'counselorName',c.name,'title',c.title,
   'photoUrl',CASE WHEN c.profile_id IS NOT NULL THEN
      CASE WHEN c.photo_url<>'' AND private.catalog_safe_url(c.photo_url) THEN c.photo_url END
     WHEN c.public_photo_url<>'' AND private.catalog_safe_url(c.public_photo_url) THEN c.public_photo_url END,
   'fields',COALESCE(c.fields,ARRAY['tarot']),'reviewCount',c.review_count,
   'productCode','booking_30','method','booking','durationMin',30,
   'startsAt',c.starts_at,'endsAt',c.ends_at,'referencePrice',c.valid_reference,'trialPrice',c.trial_price,
   'discountPercent',CASE WHEN c.valid_reference>c.trial_price
     THEN floor(100.0*(c.valid_reference-c.trial_price)/c.valid_reference)::integer END,
   'remaining',greatest(0,c.total_stock-c.active_held),'phase',c.public_phase,'testMode',true)
 FROM cards c
$$;

CREATE FUNCTION public.browse_trial_flash_sales(_page integer DEFAULT 1)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE total integer;pg integer;items jsonb;BEGIN
 IF _page IS NULL OR _page<1 OR _page>10000 THEN RAISE EXCEPTION 'FLASH_INVALID';END IF;
 SELECT count(*) INTO total FROM private.trial_flash_public_rows();
 pg:=least(_page,greatest(1,(total+19)/20));
 SELECT COALESCE(jsonb_agg(x.card ORDER BY x.rank,x.ends_at,x.id),'[]'::jsonb) INTO items FROM (
  SELECT p.*,CASE p.phase WHEN 'available' THEN 1 WHEN 'sold_out' THEN 2 WHEN 'scheduled' THEN 3 ELSE 4 END AS rank
  FROM private.trial_flash_public_rows() p ORDER BY rank,p.ends_at,p.id LIMIT 20 OFFSET(pg-1)*20
 ) x;
 RETURN jsonb_build_object('items',items,'page',pg,'size',20,'total',total,'serverTime',statement_timestamp());
END $$;

CREATE FUNCTION public.get_public_trial_flash_sale(_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE result jsonb;BEGIN
 SELECT card INTO result FROM private.trial_flash_public_rows() WHERE id=_id;
 IF result IS NULL THEN RAISE EXCEPTION 'FLASH_UNAVAILABLE';END IF;
 RETURN jsonb_build_object('sale',result,'serverTime',statement_timestamp());
END $$;

-- Search cards use the same projection and do not expose private policy/history.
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
  'trialFlash',(SELECT f.card||jsonb_build_object('serverTime',statement_timestamp()) FROM private.trial_flash_public_rows(t.id) f
    WHERE f.phase IN('available','sold_out','scheduled')
    ORDER BY CASE f.phase WHEN 'available' THEN 1 WHEN 'sold_out' THEN 2 ELSE 3 END,f.ends_at,f.id LIMIT 1))
 FROM public.tarotists t LEFT JOIN private.catalog_profiles p ON p.counselor_id=t.id WHERE t.id=_counselor_id
$$;

CREATE OR REPLACE FUNCTION public.publication_set_state(_counselor_id uuid,_active boolean,_expected_revision integer,
 _review_token text,_reason text,_confirmed boolean,_request_id uuid) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,private AS $$
DECLARE t public.tarotists; current_view jsonb; payload jsonb; previous private.counselor_publication_requests; result jsonb;
BEGIN
 IF auth.uid() IS NULL OR NOT private.has_role(auth.uid(),'admin') THEN RAISE EXCEPTION 'PUBLICATION_FORBIDDEN'; END IF;
 IF _counselor_id IS NULL OR _active IS NULL OR _expected_revision IS NULL OR _expected_revision<1 OR
 _review_token IS NULL OR length(_review_token)<>32 OR _request_id IS NULL OR length(btrim(COALESCE(_reason,''))) NOT BETWEEN 5 AND 1000 THEN RAISE EXCEPTION 'PUBLICATION_INVALID'; END IF;
 IF _confirmed IS DISTINCT FROM true THEN RAISE EXCEPTION 'PUBLICATION_CONFIRM_REQUIRED'; END IF;
 payload:=jsonb_build_object('id',_counselor_id,'active',_active,'revision',_expected_revision,'reviewToken',_review_token,'reason',btrim(_reason));
 PERFORM pg_advisory_xact_lock(hashtextextended('publication-request:'||auth.uid()::text||':'||_request_id::text,0));
 SELECT * INTO previous FROM private.counselor_publication_requests WHERE actor_id=auth.uid() AND request_id=_request_id;
 IF FOUND THEN
  IF previous.payload<>payload THEN RAISE EXCEPTION 'PUBLICATION_REQUEST_CONFLICT'; END IF;
  RETURN previous.response;
 END IF;
 -- Inventory dispatch takes this lock before the counselor row. Match that order
 -- before publication acquires any booking/catalog/row locks.
 PERFORM pg_advisory_xact_lock(hashtextextended('trial-flash-inventory',0));
 -- Use the booking policy and catalog writer locks before reading reviewed data.
 PERFORM private.lock_tarotist_booking_policy(_counselor_id);
 PERFORM pg_advisory_xact_lock(hashtextextended('catalog-profile:'||_counselor_id::text,0));
 SELECT * INTO t FROM public.tarotists WHERE id=_counselor_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'PUBLICATION_NOT_FOUND'; END IF;
 PERFORM 1 FROM private.counselor_publication_state WHERE counselor_id=t.id FOR UPDATE;
 current_view:=public.publication_get(t.id);
 IF (current_view->>'revision')::integer<>_expected_revision OR current_view->>'reviewToken'<>_review_token THEN RAISE EXCEPTION 'PUBLICATION_CONFLICT'; END IF;
 IF _active AND jsonb_array_length(current_view->'missing')>0 THEN RAISE EXCEPTION 'PUBLICATION_INCOMPLETE'; END IF;
 IF t.is_active IS DISTINCT FROM _active THEN
  INSERT INTO private.counselor_publication_commands VALUES(txid_current(),t.id,auth.uid(),_active);
  UPDATE public.tarotists SET is_active=_active WHERE id=t.id;
  UPDATE private.counselor_publication_state SET revision=revision+1,updated_at=now() WHERE counselor_id=t.id;
  INSERT INTO private.counselor_publication_audit(counselor_id,actor_id,previous_active,next_active,reason,revision,public_snapshot)
   VALUES(t.id,auth.uid(),t.is_active,_active,btrim(_reason),_expected_revision+1,current_view->'profile');
 END IF;
 result:=public.publication_get(t.id);
 INSERT INTO private.counselor_publication_requests(actor_id,request_id,payload,response) VALUES(auth.uid(),_request_id,payload,result);
 RETURN result;
END $$;

-- Suppress an already queued reopen at the time publication is withdrawn.
-- Republishing the same round must not revive this event or invent consent.
CREATE FUNCTION private.trial_flash_publication_lock() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
BEGIN PERFORM pg_advisory_xact_lock(hashtextextended('trial-flash-inventory',0));RETURN NULL;END $$;
CREATE FUNCTION private.trial_flash_publication_suppress() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE sale record;BEGIN
 IF TG_TABLE_SCHEMA='public' THEN
  IF OLD.is_active AND NOT NEW.is_active THEN
   FOR sale IN SELECT id,revision FROM private.trial_flash_sales WHERE counselor_id=NEW.id LOOP
    UPDATE private.trial_flash_reopen_events SET processed_at=clock_timestamp(),suppressed=true WHERE sale_id=sale.id AND processed_at IS NULL;
    IF FOUND THEN INSERT INTO private.trial_flash_audit(sale_id,action,revision) VALUES(sale.id,'suppress',sale.revision);END IF;
   END LOOP;
   UPDATE private.trial_flash_sales SET last_phase='hidden' WHERE counselor_id=NEW.id;
  END IF;
 ELSIF OLD.published AND NOT NEW.published THEN
  UPDATE private.trial_flash_reopen_events SET processed_at=clock_timestamp(),suppressed=true WHERE sale_id=NEW.id AND processed_at IS NULL;
  IF FOUND THEN INSERT INTO private.trial_flash_audit(sale_id,action,revision) VALUES(NEW.id,'suppress',NEW.revision);END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER trial_flash_publication_serialization BEFORE UPDATE OF is_active ON public.tarotists
FOR EACH STATEMENT EXECUTE FUNCTION private.trial_flash_publication_lock();
CREATE TRIGGER trial_flash_counselor_hidden AFTER UPDATE OF is_active ON public.tarotists
FOR EACH ROW EXECUTE FUNCTION private.trial_flash_publication_suppress();
CREATE TRIGGER trial_flash_sale_stopped AFTER UPDATE OF published ON private.trial_flash_sales
FOR EACH ROW EXECUTE FUNCTION private.trial_flash_publication_suppress();

REVOKE ALL ON FUNCTION private.trial_flash_public_rows(uuid),private.trial_flash_publication_lock(),private.trial_flash_publication_suppress() FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.browse_trial_flash_sales(integer),public.get_public_trial_flash_sale(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.browse_trial_flash_sales(integer),public.get_public_trial_flash_sale(uuid) TO anon,authenticated;

COMMIT;
