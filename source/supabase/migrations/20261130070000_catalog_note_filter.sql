-- Publication is explicit. No consultation, consent, notes, or customer records supply this flag.

BEGIN;

CREATE TABLE private.catalog_note_providers (
  counselor_id uuid PRIMARY KEY REFERENCES public.tarotists(id) ON DELETE CASCADE,
  published boolean NOT NULL DEFAULT false,
  revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0)
);
ALTER TABLE private.catalog_note_providers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.catalog_note_providers FROM PUBLIC,anon,authenticated,service_role;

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
  'noteSupport',EXISTS(SELECT 1 FROM private.catalog_note_providers n WHERE n.counselor_id=t.id AND n.published),
  'vacation',private.catalog_vacation_json(t.id,statement_timestamp()),
  'coupon',(SELECT private.coupon_offer_json(o) FROM private.counselor_coupon_offers o WHERE o.counselor_id=t.id AND private.coupon_offer_visible(o) ORDER BY o.discount_amount DESC,o.policy_id LIMIT 1),
  'trialFlash',(SELECT f.card||jsonb_build_object('serverTime',statement_timestamp()) FROM private.trial_flash_public_rows(t.id) f
    WHERE f.phase IN('available','sold_out','scheduled')
    ORDER BY CASE f.phase WHEN 'available' THEN 1 WHEN 'sold_out' THEN 2 ELSE 3 END,f.ends_at,f.id LIMIT 1))
 FROM public.tarotists t LEFT JOIN private.catalog_profiles p ON p.counselor_id=t.id WHERE t.id=_counselor_id
$$;

CREATE OR REPLACE FUNCTION private.catalog_filter_options(_catalog jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE q text; region_filter text; concern_filter text; field_filter text; method_filter text; sorting text; k text;
BEGIN
 IF _catalog IS NULL OR jsonb_typeof(_catalog)<>'object' THEN RAISE EXCEPTION 'Invalid catalog query'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_object_keys(_catalog) key
  WHERE key NOT IN ('query','region','concern','field','method','online','today','coupons','noteSupport','sort')) THEN RAISE EXCEPTION 'Invalid catalog query'; END IF;
 FOREACH k IN ARRAY ARRAY['query','region','concern','field','method','sort'] LOOP
  IF _catalog ? k AND jsonb_typeof(_catalog->k) IS DISTINCT FROM 'string' THEN RAISE EXCEPTION 'Invalid catalog query'; END IF;
 END LOOP;
 FOREACH k IN ARRAY ARRAY['online','today','coupons','noteSupport'] LOOP
  IF _catalog ? k AND jsonb_typeof(_catalog->k) IS DISTINCT FROM 'boolean' THEN RAISE EXCEPTION 'Invalid catalog query'; END IF;
 END LOOP;
 q:=btrim(COALESCE(_catalog->>'query','')); region_filter:=btrim(COALESCE(_catalog->>'region','')); concern_filter:=btrim(COALESCE(_catalog->>'concern',''));
 field_filter:=COALESCE(_catalog->>'field','all'); method_filter:=COALESCE(_catalog->>'method','all'); sorting:=COALESCE(_catalog->>'sort','name');
 IF char_length(q)>80 OR char_length(region_filter)>40 OR char_length(concern_filter)>30 OR field_filter NOT IN ('all','tarot')
  OR method_filter NOT IN ('all','booking') OR sorting NOT IN ('name','newest','price_asc','reviews','rating') THEN RAISE EXCEPTION 'Unsupported catalog query'; END IF;
 RETURN jsonb_build_object('query',q,'region',region_filter,'concern',concern_filter,'field',field_filter,'method',method_filter,'sort',sorting,
  'noteSupport',COALESCE((_catalog->>'noteSupport')::boolean,false),
  'online',COALESCE((_catalog->>'online')::boolean,false),'today',COALESCE((_catalog->>'today')::boolean,false),'coupons',COALESCE((_catalog->>'coupons')::boolean,false));
END $$;

CREATE OR REPLACE FUNCTION private.catalog_filter_matches(_card jsonb,_catalog jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,public,private,pg_temp AS $$
 SELECT ((_catalog->>'query')='' OR position(lower(_catalog->>'query') in lower((_card->>'name')||' '||(_card->>'title')||' '||(_card->>'specialty')||' '||(_card->>'region')||' '||(_card->'concernTags')::text))>0)
 AND ((_catalog->>'region')='' OR _card->>'region'=_catalog->>'region')
 AND ((_catalog->>'concern')='' OR _card->'concernTags' ? (_catalog->>'concern'))
 AND (NOT (_catalog->>'online')::boolean OR _card->>'presence'='online')
 AND (NOT (_catalog->>'coupons')::boolean OR _card->'coupon' IS DISTINCT FROM 'null'::jsonb AND _card ? 'coupon')
 AND (NOT COALESCE((_catalog->>'noteSupport')::boolean,false) OR _card->'noteSupport'='true'::jsonb)
 AND (NOT (_catalog->>'today')::boolean OR (_card->>'todayAvailable')::boolean)
$$;

CREATE OR REPLACE FUNCTION public.list_catalog_counselors(_query jsonb DEFAULT '{}') RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE catalog jsonb; sorting text; pg integer; sz integer; result jsonb;
BEGIN
 IF _query IS NULL OR jsonb_typeof(_query)<>'object' THEN RAISE EXCEPTION 'Invalid catalog query'; END IF;
 IF (_query ? 'page' AND jsonb_typeof(_query->'page') IS DISTINCT FROM 'number')
  OR (_query ? 'size' AND jsonb_typeof(_query->'size') IS DISTINCT FROM 'number') THEN RAISE EXCEPTION 'Invalid catalog query'; END IF;
 catalog:=private.catalog_filter_options(_query-'page'-'size'); sorting:=catalog->>'sort';
 pg:=COALESCE((_query->>'page')::integer,1); sz:=COALESCE((_query->>'size')::integer,12);
 IF pg NOT BETWEEN 1 AND 1000 OR sz NOT BETWEEN 1 AND 24 THEN RAISE EXCEPTION 'Unsupported catalog query'; END IF;
 WITH cards AS MATERIALIZED (SELECT private.catalog_card(t.id) card FROM public.tarotists t WHERE t.is_active),
 filtered AS (SELECT card FROM cards WHERE private.catalog_filter_matches(card,catalog)),
 ordered AS (SELECT card,row_number() OVER(ORDER BY
  CASE WHEN sorting='newest' THEN card->>'createdAt' END DESC,
  CASE WHEN sorting='price_asc' THEN (card->>'price30min')::integer END ASC,
  CASE WHEN sorting='reviews' THEN (card->>'reviewCount')::integer END DESC,
  CASE WHEN sorting='rating' THEN (card->>'averageRating')::numeric END DESC NULLS LAST,
  card->>'name',card->>'id') position FROM filtered)
 SELECT jsonb_build_object('items',COALESCE((SELECT jsonb_agg(card ORDER BY position) FROM ordered WHERE position>(pg-1)*sz AND position<=pg*sz),'[]'),
  'noteFilterAvailable',EXISTS(SELECT 1 FROM private.catalog_note_providers n JOIN public.tarotists t ON t.id=n.counselor_id WHERE n.published AND t.is_active),
  'total',(SELECT count(*) FROM filtered),'page',pg,'size',sz,
  'regions',COALESCE((SELECT jsonb_agg(region ORDER BY region) FROM (SELECT DISTINCT card->>'region' region FROM cards WHERE card->>'region'<>'') r),'[]'),
  'concerns',COALESCE((SELECT jsonb_agg(tag ORDER BY tag) FROM (SELECT DISTINCT jsonb_array_elements_text(card->'concernTags') tag FROM cards) c),'[]')) INTO result;
 RETURN result;
END $$;

CREATE OR REPLACE FUNCTION public.list_my_catalog_counselors(_query jsonb DEFAULT '{}') RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE actor uuid:=auth.uid(); catalog jsonb; sorting text; pg integer; sz integer; result jsonb;
BEGIN
 IF actor IS NULL THEN RAISE EXCEPTION 'CATALOG_AUTH_REQUIRED';END IF;
 IF _query IS NULL OR jsonb_typeof(_query)<>'object' THEN RAISE EXCEPTION 'Invalid catalog query';END IF;
 IF (_query ? 'page' AND jsonb_typeof(_query->'page') IS DISTINCT FROM 'number')
  OR (_query ? 'size' AND jsonb_typeof(_query->'size') IS DISTINCT FROM 'number') THEN RAISE EXCEPTION 'Invalid catalog query';END IF;
 catalog:=private.catalog_filter_options(_query-'page'-'size');sorting:=catalog->>'sort';
 pg:=COALESCE((_query->>'page')::integer,1);sz:=COALESCE((_query->>'size')::integer,12);
 IF pg NOT BETWEEN 1 AND 1000 OR sz NOT BETWEEN 1 AND 24 THEN RAISE EXCEPTION 'Unsupported catalog query';END IF;
 WITH cards AS MATERIALIZED (
  SELECT private.catalog_card(t.id) card FROM public.tarotists t WHERE t.is_active AND EXISTS(
   SELECT 1 FROM public.bookings b WHERE b.tarotist_id=t.id AND b.user_id=actor
    AND b.status='completed' AND b.payment_environment='live' AND b.user_id IS DISTINCT FROM t.user_id
    AND ((b.booking_date+b.booking_time+b.duration_min*interval '1 minute') AT TIME ZONE 'Asia/Seoul')<=statement_timestamp()
  )),
 filtered AS (SELECT card FROM cards WHERE private.catalog_filter_matches(card,catalog)),
 ordered AS (SELECT card,row_number() OVER(ORDER BY
  CASE WHEN sorting='newest' THEN card->>'createdAt' END DESC,
  CASE WHEN sorting='price_asc' THEN (card->>'price30min')::integer END ASC,
  CASE WHEN sorting='reviews' THEN (card->>'reviewCount')::integer END DESC,
  CASE WHEN sorting='rating' THEN (card->>'averageRating')::numeric END DESC NULLS LAST,
  card->>'name',card->>'id') position FROM filtered)
 SELECT jsonb_build_object('actorId',actor,'noteFilterAvailable',EXISTS(SELECT 1 FROM private.catalog_note_providers n JOIN public.tarotists t ON t.id=n.counselor_id WHERE n.published AND t.is_active),
  'items',COALESCE((SELECT jsonb_agg(card ORDER BY position) FROM ordered WHERE position>(pg-1)*sz AND position<=pg*sz),'[]'),
  'total',(SELECT count(*) FROM filtered),'page',pg,'size',sz,
  'regions',COALESCE((SELECT jsonb_agg(region ORDER BY region) FROM (SELECT DISTINCT card->>'region' region FROM cards WHERE card->>'region'<>'') r),'[]'),
  'concerns',COALESCE((SELECT jsonb_agg(tag ORDER BY tag) FROM (SELECT DISTINCT jsonb_array_elements_text(card->'concernTags') tag FROM cards) c),'[]')) INTO result;
 RETURN result;
END $$;

CREATE OR REPLACE FUNCTION public.get_catalog_management(_counselor_id uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE actor uuid:=auth.uid(); admin boolean; chosen uuid; options jsonb; selected jsonb;
BEGIN
 IF actor IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
 admin:=private.has_role(actor,'admin');
 IF NOT admin AND NOT EXISTS(SELECT 1 FROM public.tarotists WHERE user_id=actor) THEN RAISE EXCEPTION 'Counselor management access required'; END IF;
 IF _counselor_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.tarotists WHERE id=_counselor_id AND (admin OR user_id=actor)) THEN RAISE EXCEPTION 'Counselor management access required'; END IF;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',id,'name',name) ORDER BY name,id),'[]') INTO options FROM public.tarotists WHERE admin OR user_id=actor;
 chosen:=COALESCE(_counselor_id,(options->0->>'id')::uuid);
 SELECT private.catalog_card(t.id)||jsonb_build_object('introduction',COALESCE(p.introduction,t.bio,''),'cases',COALESCE(p.cases,'[]'),
  'noteListing',(SELECT jsonb_build_object('published',n.published,'revision',n.revision) FROM private.catalog_note_providers n WHERE n.counselor_id=t.id),
  'blogLinks',private.catalog_link_projection(t.id,true),'updatedAt',p.updated_at,'revision',COALESCE(p.revision,0)) INTO selected
 FROM public.tarotists t LEFT JOIN private.catalog_profiles p ON p.counselor_id=t.id WHERE t.id=chosen;
 RETURN jsonb_build_object('actorId',actor,'isAdmin',admin,'counselors',options,'selected',selected);
END $$;

CREATE FUNCTION public.set_catalog_note_listing(_counselor_id uuid,_revision integer,_publish boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid := auth.uid(); item private.catalog_note_providers;
BEGIN
 IF actor IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
 PERFORM 1 FROM public.tarotists t WHERE t.id=_counselor_id
  AND (t.user_id=actor OR private.has_role(actor,'admin')) FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Counselor management access required'; END IF;
 IF _revision IS NULL OR _revision<0 OR _publish IS NULL THEN RAISE EXCEPTION 'Invalid settings'; END IF;
 SELECT * INTO item FROM private.catalog_note_providers WHERE counselor_id=_counselor_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Counselor management access required'; END IF;
 IF item.revision<>_revision THEN
  IF item.revision<>_revision+1 OR item.published<>_publish THEN RAISE EXCEPTION 'Profile changed; reload before saving'; END IF;
 ELSIF item.published<>_publish THEN
  UPDATE private.catalog_note_providers SET published=_publish,revision=revision+1
   WHERE counselor_id=_counselor_id RETURNING * INTO item;
 END IF;
 RETURN jsonb_build_object('published',item.published,'revision',item.revision,'counselorId',item.counselor_id,'actorId',actor);
END $$;
REVOKE ALL ON FUNCTION public.set_catalog_note_listing(uuid,integer,boolean) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.set_catalog_note_listing(uuid,integer,boolean) TO authenticated;

COMMIT;

