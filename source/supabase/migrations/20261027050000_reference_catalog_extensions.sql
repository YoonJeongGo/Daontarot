-- Daon catalog follow-up. Existing 103--105 are immutable.
-- Fixed non-free-text topics; public aggregates require >=5 distinct members.
-- Approximate public area centers are navigation aids, not visit service addresses.
BEGIN;
CREATE TABLE private.catalog_preferences (
 user_id uuid PRIMARY KEY REFERENCES auth.users(id), concerns text[] NOT NULL DEFAULT '{}',
 revision integer NOT NULL DEFAULT 1, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE private.catalog_topic_selections (
 user_id uuid NOT NULL REFERENCES auth.users(id), topic text NOT NULL, selected_on date NOT NULL,
 PRIMARY KEY(user_id,topic,selected_on)
);
CREATE TABLE private.catalog_extensions (
 counselor_id uuid PRIMARY KEY REFERENCES public.tarotists(id), area text NOT NULL DEFAULT '',
 draft_faqs jsonb NOT NULL DEFAULT '[]', published_faqs jsonb,
 revision integer NOT NULL DEFAULT 1, publication_revision integer NOT NULL DEFAULT 0,
 updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid NOT NULL REFERENCES auth.users(id)
);
CREATE TABLE private.catalog_extension_audit (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, counselor_id uuid NOT NULL REFERENCES public.tarotists(id),
 actor_id uuid NOT NULL REFERENCES auth.users(id), action text NOT NULL, revision integer NOT NULL,
 publication_revision integer NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE private.catalog_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.catalog_topic_selections ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.catalog_extensions ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.catalog_extension_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.catalog_preferences,private.catalog_topic_selections,private.catalog_extensions,
 private.catalog_extension_audit FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON SEQUENCE private.catalog_extension_audit_id_seq FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.catalog_topics_valid(_topics jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,public,private,pg_temp AS $$
 SELECT CASE WHEN jsonb_typeof(_topics) IS DISTINCT FROM 'array' THEN false ELSE
 jsonb_array_length(_topics)<=6 AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(_topics) x
 WHERE jsonb_typeof(x)<>'string' OR x#>>'{}' NOT IN ('연애','관계','진로','가족','금전','마음'))
 AND jsonb_array_length(_topics)=(SELECT count(DISTINCT x) FROM jsonb_array_elements(_topics) x) END
$$;
CREATE FUNCTION private.catalog_area(_area text) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,public,private,pg_temp AS $$
 SELECT jsonb_build_object('code',code,'label',label,'latitude',lat,'longitude',lng)
 FROM (VALUES ('seoul','서울',37.6,127.0),('busan','부산',35.2,129.1),('daegu','대구',35.9,128.6),
 ('incheon','인천',37.5,126.7),('gwangju','광주',35.2,126.9),('daejeon','대전',36.4,127.4),
 ('ulsan','울산',35.5,129.3),('sejong','세종',36.5,127.3),('gyeonggi','경기',37.3,127.0),
 ('gangwon','강원',37.9,127.7),('chungbuk','충북',36.6,127.5),('chungnam','충남',36.7,126.7),
 ('jeonbuk','전북',35.8,127.1),('jeonnam','전남',34.8,126.5),('gyeongbuk','경북',36.6,128.5),
 ('gyeongnam','경남',35.2,128.7),('jeju','제주',33.5,126.5)) a(code,label,lat,lng) WHERE code=_area
$$;
CREATE FUNCTION public.get_my_catalog_preferences() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE actor uuid:=auth.uid(); result jsonb;
BEGIN
 IF actor IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
 SELECT jsonb_build_object('actorId',actor,'concerns',concerns,'revision',revision) INTO result
 FROM private.catalog_preferences WHERE user_id=actor;
 RETURN COALESCE(result,jsonb_build_object('actorId',actor,'concerns','[]'::jsonb,'revision',0));
END $$;
CREATE FUNCTION public.save_my_catalog_preferences(_concerns jsonb,_revision integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE actor uuid:=auth.uid(); old_revision integer;
BEGIN
 IF actor IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
 IF NOT COALESCE(private.catalog_topics_valid(_concerns),false) OR _revision IS NULL OR _revision<0 THEN RAISE EXCEPTION 'Invalid preference'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('catalog-preferences:'||actor::text,0));
 SELECT revision INTO old_revision FROM private.catalog_preferences WHERE user_id=actor FOR UPDATE;
 IF COALESCE(old_revision,0)<>_revision THEN RAISE EXCEPTION 'Preferences changed; reload'; END IF;
 INSERT INTO private.catalog_preferences(user_id,concerns) VALUES(actor,ARRAY(SELECT jsonb_array_elements_text(_concerns)))
 ON CONFLICT(user_id) DO UPDATE SET concerns=excluded.concerns,revision=catalog_preferences.revision+1,updated_at=clock_timestamp()
 WHERE catalog_preferences.user_id=actor;
 RETURN public.get_my_catalog_preferences();
END $$;
CREATE FUNCTION public.record_catalog_topic(_topic text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE actor uuid:=auth.uid(); affected integer;
BEGIN
 IF actor IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
 IF _topic IS NULL OR _topic NOT IN ('연애','관계','진로','가족','금전','마음') THEN RAISE EXCEPTION 'Unsupported topic'; END IF;
 INSERT INTO private.catalog_topic_selections(user_id,topic,selected_on)
 VALUES(actor,_topic,(now() AT TIME ZONE 'Asia/Seoul')::date) ON CONFLICT DO NOTHING;
 GET DIAGNOSTICS affected=ROW_COUNT;
 RETURN jsonb_build_object('actorId',actor,'changed',affected>0);
END $$;
CREATE FUNCTION public.get_catalog_popular_topics() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
 SELECT jsonb_build_object('days',7,'minimumMembers',5,'items',COALESCE(jsonb_agg(jsonb_build_object('topic',topic) ORDER BY members DESC,topic),'[]'))
 FROM (SELECT topic,count(DISTINCT user_id) members FROM private.catalog_topic_selections
 WHERE selected_on BETWEEN (now() AT TIME ZONE 'Asia/Seoul')::date-6 AND (now() AT TIME ZONE 'Asia/Seoul')::date
 GROUP BY topic HAVING count(DISTINCT user_id)>=5) q
$$;
CREATE FUNCTION private.catalog_regular_ratio(_counselor_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
 WITH members AS (SELECT b.user_id,count(*) n FROM public.bookings b JOIN public.tarotists t ON t.id=b.tarotist_id
 WHERE b.tarotist_id=_counselor_id AND b.payment_environment='live' AND b.status='completed'
 AND b.completed_at BETWEEN now()-interval '365 days' AND now()
 AND (b.booking_date+b.booking_time+b.duration_min*interval '1 minute') AT TIME ZONE 'Asia/Seoul'<=now()
 AND b.user_id IS DISTINCT FROM t.user_id GROUP BY b.user_id), counts AS (
 SELECT count(*) total,count(*) FILTER(WHERE n>=2) repeated FROM members)
 SELECT jsonb_build_object('days',365,'minimumMembers',5,'status',CASE WHEN total>=5 THEN 'available' ELSE 'insufficient_data' END,
 'percentage',CASE WHEN total>=5 THEN round(100.0*repeated/total,1) ELSE NULL END) FROM counts
$$;
CREATE FUNCTION public.get_catalog_extensions(_counselor_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE result jsonb;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.tarotists WHERE id=_counselor_id AND is_active) THEN RAISE EXCEPTION 'Counselor unavailable'; END IF;
 SELECT jsonb_build_object('counselorId',t.id,'area',private.catalog_area(e.area),
 'faqs',COALESCE(e.published_faqs,'[]'),'regularRatio',private.catalog_regular_ratio(t.id),'waitingStatus','not_offered') INTO result
 FROM public.tarotists t LEFT JOIN private.catalog_extensions e ON e.counselor_id=t.id WHERE t.id=_counselor_id;
 RETURN result;
END $$;
CREATE FUNCTION public.get_catalog_extension_management(_counselor_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE actor uuid:=auth.uid(); result jsonb;
BEGIN
 IF actor IS NULL OR NOT EXISTS(SELECT 1 FROM public.tarotists WHERE id=_counselor_id AND (user_id=actor OR private.has_role(actor,'admin')))
 THEN RAISE EXCEPTION 'Counselor management access required'; END IF;
 SELECT jsonb_build_object('actorId',actor,'counselorId',t.id,'area',COALESCE(e.area,''),'faqs',COALESCE(e.draft_faqs,'[]'),
 'revision',COALESCE(e.revision,0),'publicationRevision',COALESCE(e.publication_revision,0),'published',e.published_faqs IS NOT NULL)
 INTO result FROM public.tarotists t LEFT JOIN private.catalog_extensions e ON e.counselor_id=t.id WHERE t.id=_counselor_id;
 RETURN result;
END $$;
CREATE FUNCTION public.save_catalog_extensions(_settings jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE actor uuid:=auth.uid(); target uuid; expected integer; old_revision integer; item jsonb; area_value text;
BEGIN
 IF _settings IS NULL OR jsonb_typeof(_settings)<>'object' OR EXISTS(SELECT 1 FROM jsonb_object_keys(_settings) k
 WHERE k NOT IN ('counselorId','revision','area','faqs')) THEN RAISE EXCEPTION 'Invalid settings'; END IF;
 target:=(_settings->>'counselorId')::uuid; expected:=(_settings->>'revision')::integer;
 PERFORM public.get_catalog_extension_management(target);
 IF expected IS NULL OR expected<0 OR jsonb_typeof(_settings->'area') IS DISTINCT FROM 'string' OR jsonb_typeof(_settings->'faqs') IS DISTINCT FROM 'array'
 THEN RAISE EXCEPTION 'Invalid extension revision or fields'; END IF;
 area_value:=_settings->>'area';
 IF (area_value<>'' AND private.catalog_area(area_value) IS NULL) OR jsonb_array_length(_settings->'faqs')>10 THEN RAISE EXCEPTION 'Invalid public area or FAQ limit'; END IF;
 FOR item IN SELECT value FROM jsonb_array_elements(_settings->'faqs') LOOP
 IF jsonb_typeof(item)<>'object' OR jsonb_typeof(item->'question') IS DISTINCT FROM 'string' OR jsonb_typeof(item->'answer') IS DISTINCT FROM 'string'
 OR char_length(btrim(item->>'question')) NOT BETWEEN 1 AND 160 OR char_length(btrim(item->>'answer')) NOT BETWEEN 1 AND 3000
 OR (item->>'question') !~ '[^[:space:]]' OR (item->>'answer') !~ '[^[:space:]]'
 OR EXISTS(SELECT 1 FROM jsonb_object_keys(item) k WHERE k NOT IN ('question','answer')) THEN RAISE EXCEPTION 'Invalid FAQ'; END IF;
 END LOOP;
 PERFORM pg_advisory_xact_lock(hashtextextended('catalog-extension:'||target::text,0));
 SELECT revision INTO old_revision FROM private.catalog_extensions WHERE counselor_id=target FOR UPDATE;
 IF COALESCE(old_revision,0)<>expected THEN RAISE EXCEPTION 'Extensions changed; reload'; END IF;
 INSERT INTO private.catalog_extensions(counselor_id,area,draft_faqs,updated_by) VALUES(target,area_value,_settings->'faqs',actor)
 ON CONFLICT(counselor_id) DO UPDATE SET area=excluded.area,draft_faqs=excluded.draft_faqs,revision=catalog_extensions.revision+1,
 updated_at=clock_timestamp(),updated_by=actor WHERE catalog_extensions.counselor_id=target;
 INSERT INTO private.catalog_extension_audit(counselor_id,actor_id,action,revision,publication_revision)
 SELECT target,actor,'saved',revision,publication_revision FROM private.catalog_extensions WHERE counselor_id=target;
 RETURN public.get_catalog_extension_management(target);
END $$;
CREATE FUNCTION public.publish_catalog_faqs(_counselor_id uuid,_revision integer,_publication_revision integer,_publish boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE actor uuid:=auth.uid(); currentrow private.catalog_extensions%ROWTYPE;
BEGIN
 PERFORM public.get_catalog_extension_management(_counselor_id);
 IF _revision IS NULL OR _publication_revision IS NULL OR _publish IS NULL THEN RAISE EXCEPTION 'Publication revision required'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('catalog-extension:'||_counselor_id::text,0));
 SELECT * INTO currentrow FROM private.catalog_extensions WHERE counselor_id=_counselor_id FOR UPDATE;
 IF currentrow.counselor_id IS NULL OR currentrow.revision<>_revision OR currentrow.publication_revision<>_publication_revision THEN RAISE EXCEPTION 'FAQ changed; reload'; END IF;
 UPDATE private.catalog_extensions SET published_faqs=CASE WHEN _publish THEN draft_faqs ELSE NULL END,
 publication_revision=publication_revision+1,updated_at=clock_timestamp(),updated_by=actor WHERE counselor_id=_counselor_id;
 INSERT INTO private.catalog_extension_audit(counselor_id,actor_id,action,revision,publication_revision)
 VALUES(_counselor_id,actor,CASE WHEN _publish THEN 'published' ELSE 'unpublished' END,currentrow.revision,currentrow.publication_revision+1);
 RETURN public.get_catalog_extension_management(_counselor_id);
END $$;

CREATE FUNCTION public.list_catalog_discovery(_options jsonb DEFAULT '{}') RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE mode_value text; topics jsonb; origin jsonb; lat numeric; lng numeric; pg integer; result jsonb;
BEGIN
 IF _options IS NULL OR jsonb_typeof(_options)<>'object' OR EXISTS(SELECT 1 FROM jsonb_object_keys(_options) k
 WHERE k NOT IN ('mode','concerns','origin','page')) THEN RAISE EXCEPTION 'Invalid discovery options'; END IF;
 mode_value:=COALESCE(_options->>'mode','concerns'); topics:=COALESCE(_options->'concerns','[]'); origin:=_options->'origin'; pg:=COALESCE((_options->>'page')::integer,1);
 IF mode_value NOT IN ('concerns','nearby','regular') OR NOT COALESCE(private.catalog_topics_valid(topics),false) OR pg NOT BETWEEN 1 AND 1000 THEN RAISE EXCEPTION 'Invalid discovery mode'; END IF;
 IF origin IS NOT NULL AND origin<>'null'::jsonb THEN
 IF jsonb_typeof(origin)<>'object' OR jsonb_typeof(origin->'latitude') IS DISTINCT FROM 'number' OR jsonb_typeof(origin->'longitude') IS DISTINCT FROM 'number'
 OR EXISTS(SELECT 1 FROM jsonb_object_keys(origin) k WHERE k NOT IN ('latitude','longitude')) THEN RAISE EXCEPTION 'Invalid coarse location'; END IF;
 lat:=(origin->>'latitude')::numeric; lng:=(origin->>'longitude')::numeric;
 IF lat NOT BETWEEN -90 AND 90 OR lng NOT BETWEEN -180 AND 180 OR lat<>round(lat,1) OR lng<>round(lng,1) THEN RAISE EXCEPTION 'Only coarse location is accepted'; END IF;
 END IF;
 IF mode_value='nearby' AND (lat IS NULL OR lng IS NULL) THEN RAISE EXCEPTION 'Location permission or region selection required'; END IF;
 WITH base AS MATERIALIZED (SELECT private.catalog_card(t.id) card,private.catalog_regular_ratio(t.id) ratio,private.catalog_area(e.area) area
 FROM public.tarotists t LEFT JOIN private.catalog_extensions e ON e.counselor_id=t.id WHERE t.is_active),
 calculated AS (SELECT *,ARRAY(SELECT jsonb_array_elements_text(topics) INTERSECT SELECT jsonb_array_elements_text(card->'concernTags')) matched,
 CASE WHEN area IS NOT NULL AND lat IS NOT NULL THEN round((6371*acos(least(1.0,greatest(-1.0,
 sin(radians(lat::double precision))*sin(radians((area->>'latitude')::double precision))+
 cos(radians(lat::double precision))*cos(radians((area->>'latitude')::double precision))*cos(radians((area->>'longitude')::double precision-lng::double precision))))))::numeric/10)*10 ELSE NULL END distance FROM base),
 eligible AS (SELECT * FROM calculated WHERE CASE mode_value WHEN 'concerns' THEN cardinality(matched)>0 WHEN 'nearby' THEN area IS NOT NULL ELSE ratio->>'status'='available' END),
 ordered AS (SELECT *,row_number() OVER(ORDER BY CASE WHEN mode_value='concerns' THEN cardinality(matched) END DESC,
 CASE WHEN mode_value='nearby' THEN distance END ASC,CASE WHEN mode_value='regular' THEN (ratio->>'percentage')::numeric END DESC,
 card->>'name',card->>'id') pos FROM eligible)
 SELECT jsonb_build_object('items',COALESCE((SELECT jsonb_agg(card||jsonb_build_object('matchedConcerns',matched,'distanceKm',distance,'area',area,'regularRatio',ratio) ORDER BY pos)
 FROM ordered WHERE pos>(pg-1)*6 AND pos<=pg*6),'[]'),'total',(SELECT count(*) FROM eligible),'page',pg,'size',6,'mode',mode_value) INTO result;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION private.catalog_topics_valid(jsonb),private.catalog_area(text),private.catalog_regular_ratio(uuid) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.get_my_catalog_preferences(),public.save_my_catalog_preferences(jsonb,integer),public.record_catalog_topic(text),
 public.get_catalog_popular_topics(),public.get_catalog_extensions(uuid),public.get_catalog_extension_management(uuid),public.save_catalog_extensions(jsonb),
 public.publish_catalog_faqs(uuid,integer,integer,boolean),public.list_catalog_discovery(jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.get_catalog_popular_topics(),public.get_catalog_extensions(uuid),public.list_catalog_discovery(jsonb) TO anon,authenticated;
GRANT EXECUTE ON FUNCTION public.get_my_catalog_preferences(),public.save_my_catalog_preferences(jsonb,integer),public.record_catalog_topic(text),
 public.get_catalog_extension_management(uuid),public.save_catalog_extensions(jsonb),public.publish_catalog_faqs(uuid,integer,integer,boolean) TO authenticated;
COMMIT;
