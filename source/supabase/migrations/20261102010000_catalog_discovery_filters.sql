-- Append 161: reuse public catalog predicates before discovery eligibility/paging.
-- Existing migrations, public card projection, data and RPC ACLs stay unchanged.
BEGIN;

CREATE FUNCTION private.catalog_filter_options(_catalog jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE q text; region_filter text; concern_filter text; field_filter text; method_filter text; sorting text; k text;
BEGIN
 IF _catalog IS NULL OR jsonb_typeof(_catalog)<>'object' THEN RAISE EXCEPTION 'Invalid catalog query'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_object_keys(_catalog) key
  WHERE key NOT IN ('query','region','concern','field','method','online','today','coupons','sort')) THEN RAISE EXCEPTION 'Invalid catalog query'; END IF;
 FOREACH k IN ARRAY ARRAY['query','region','concern','field','method','sort'] LOOP
  IF _catalog ? k AND jsonb_typeof(_catalog->k) IS DISTINCT FROM 'string' THEN RAISE EXCEPTION 'Invalid catalog query'; END IF;
 END LOOP;
 FOREACH k IN ARRAY ARRAY['online','today','coupons'] LOOP
  IF _catalog ? k AND jsonb_typeof(_catalog->k) IS DISTINCT FROM 'boolean' THEN RAISE EXCEPTION 'Invalid catalog query'; END IF;
 END LOOP;
 q:=btrim(COALESCE(_catalog->>'query','')); region_filter:=btrim(COALESCE(_catalog->>'region','')); concern_filter:=btrim(COALESCE(_catalog->>'concern',''));
 field_filter:=COALESCE(_catalog->>'field','all'); method_filter:=COALESCE(_catalog->>'method','all'); sorting:=COALESCE(_catalog->>'sort','name');
 IF char_length(q)>80 OR char_length(region_filter)>40 OR char_length(concern_filter)>30 OR field_filter NOT IN ('all','tarot')
  OR method_filter NOT IN ('all','booking') OR sorting NOT IN ('name','newest','price_asc','reviews','rating') THEN RAISE EXCEPTION 'Unsupported catalog query'; END IF;
 RETURN jsonb_build_object('query',q,'region',region_filter,'concern',concern_filter,'field',field_filter,'method',method_filter,'sort',sorting,
  'online',COALESCE((_catalog->>'online')::boolean,false),'today',COALESCE((_catalog->>'today')::boolean,false),'coupons',COALESCE((_catalog->>'coupons')::boolean,false));
END $$;

CREATE FUNCTION private.catalog_filter_matches(_card jsonb,_catalog jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,public,private,pg_temp AS $$
 SELECT ((_catalog->>'query')='' OR position(lower(_catalog->>'query') in lower((_card->>'name')||' '||(_card->>'title')||' '||(_card->>'specialty')||' '||(_card->>'region')||' '||(_card->'concernTags')::text))>0)
 AND ((_catalog->>'region')='' OR _card->>'region'=_catalog->>'region')
 AND ((_catalog->>'concern')='' OR _card->'concernTags' ? (_catalog->>'concern'))
 AND (NOT (_catalog->>'online')::boolean OR _card->>'presence'='online')
 AND (NOT (_catalog->>'coupons')::boolean OR _card->'coupon' IS DISTINCT FROM 'null'::jsonb AND _card ? 'coupon')
 AND (NOT (_catalog->>'today')::boolean OR (_card->>'todayAvailable')::boolean)
$$;
REVOKE ALL ON FUNCTION private.catalog_filter_options(jsonb),private.catalog_filter_matches(jsonb,jsonb) FROM PUBLIC,anon,authenticated,service_role;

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
  'total',(SELECT count(*) FROM filtered),'page',pg,'size',sz,
  'regions',COALESCE((SELECT jsonb_agg(region ORDER BY region) FROM (SELECT DISTINCT card->>'region' region FROM cards WHERE card->>'region'<>'') r),'[]'),
  'concerns',COALESCE((SELECT jsonb_agg(tag ORDER BY tag) FROM (SELECT DISTINCT jsonb_array_elements_text(card->'concernTags') tag FROM cards) c),'[]')) INTO result;
 RETURN result;
END $$;

CREATE OR REPLACE FUNCTION public.list_catalog_discovery(_options jsonb DEFAULT '{}') RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE mode_value text; topics jsonb; origin jsonb; lat numeric; lng numeric; pg integer; result jsonb; catalog jsonb; sorting text;
BEGIN
 IF _options IS NULL OR jsonb_typeof(_options)<>'object' THEN RAISE EXCEPTION 'Invalid discovery options'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_object_keys(_options) k WHERE k NOT IN ('mode','concerns','origin','page','catalog'))
  OR (_options ? 'page' AND jsonb_typeof(_options->'page') IS DISTINCT FROM 'number') THEN RAISE EXCEPTION 'Invalid discovery options'; END IF;
 mode_value:=COALESCE(_options->>'mode','concerns'); topics:=COALESCE(_options->'concerns','[]'); origin:=_options->'origin'; pg:=COALESCE((_options->>'page')::integer,1);
 IF mode_value NOT IN ('concerns','nearby','regular') OR NOT COALESCE(private.catalog_topics_valid(topics),false) OR pg NOT BETWEEN 1 AND 1000 THEN RAISE EXCEPTION 'Invalid discovery mode'; END IF;
 catalog:=private.catalog_filter_options(CASE WHEN _options ? 'catalog' THEN _options->'catalog' ELSE '{}'::jsonb END); sorting:=catalog->>'sort';
 IF origin IS NOT NULL AND origin<>'null'::jsonb THEN
 IF jsonb_typeof(origin)<>'object' THEN RAISE EXCEPTION 'Invalid coarse location'; END IF;
 IF jsonb_typeof(origin->'latitude') IS DISTINCT FROM 'number' OR jsonb_typeof(origin->'longitude') IS DISTINCT FROM 'number'
 OR EXISTS(SELECT 1 FROM jsonb_object_keys(origin) k WHERE k NOT IN ('latitude','longitude')) THEN RAISE EXCEPTION 'Invalid coarse location'; END IF;
 lat:=(origin->>'latitude')::numeric; lng:=(origin->>'longitude')::numeric;
 IF lat NOT BETWEEN -90 AND 90 OR lng NOT BETWEEN -180 AND 180 OR lat<>round(lat,1) OR lng<>round(lng,1) THEN RAISE EXCEPTION 'Only coarse location is accepted'; END IF;
 END IF;
 IF mode_value='nearby' AND (lat IS NULL OR lng IS NULL) THEN RAISE EXCEPTION 'Location permission or region selection required'; END IF;
 WITH cards AS MATERIALIZED (SELECT private.catalog_card(t.id) card,e.area area_code FROM public.tarotists t
 LEFT JOIN private.catalog_extensions e ON e.counselor_id=t.id WHERE t.is_active),
 filtered AS MATERIALIZED (SELECT * FROM cards WHERE private.catalog_filter_matches(card,catalog)),
 base AS (SELECT card,private.catalog_regular_ratio((card->>'id')::uuid) ratio,private.catalog_area(area_code) area FROM filtered),
 calculated AS (SELECT *,ARRAY(SELECT jsonb_array_elements_text(topics) INTERSECT SELECT jsonb_array_elements_text(card->'concernTags')) matched,
 CASE WHEN area IS NOT NULL AND lat IS NOT NULL THEN round((6371*acos(least(1.0,greatest(-1.0,
 sin(radians(lat::double precision))*sin(radians((area->>'latitude')::double precision))+
 cos(radians(lat::double precision))*cos(radians((area->>'latitude')::double precision))*cos(radians((area->>'longitude')::double precision-lng::double precision))))))::numeric/10)*10 ELSE NULL END distance FROM base),
 eligible AS (SELECT * FROM calculated WHERE CASE mode_value WHEN 'concerns' THEN cardinality(matched)>0 WHEN 'nearby' THEN area IS NOT NULL ELSE ratio->>'status'='available' END),
 ordered AS (SELECT *,row_number() OVER(ORDER BY CASE WHEN mode_value='concerns' THEN cardinality(matched) END DESC,
 CASE WHEN mode_value='nearby' THEN distance END ASC,CASE WHEN mode_value='regular' THEN (ratio->>'percentage')::numeric END DESC,
 CASE WHEN sorting='newest' THEN card->>'createdAt' END DESC,
 CASE WHEN sorting='price_asc' THEN (card->>'price30min')::integer END ASC,
 CASE WHEN sorting='reviews' THEN (card->>'reviewCount')::integer END DESC,
 CASE WHEN sorting='rating' THEN (card->>'averageRating')::numeric END DESC NULLS LAST,
 card->>'name',card->>'id') pos FROM eligible)
 SELECT jsonb_build_object('items',COALESCE((SELECT jsonb_agg(card||jsonb_build_object('matchedConcerns',matched,'distanceKm',distance,'area',area,'regularRatio',ratio) ORDER BY pos)
 FROM ordered WHERE pos>(pg-1)*6 AND pos<=pg*6),'[]'),'total',(SELECT count(*) FROM eligible),'page',pg,'size',6,'mode',mode_value) INTO result;
 RETURN result;
END $$;
COMMIT;
