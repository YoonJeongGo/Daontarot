-- Daon original design mapped to CM-0009..0082. No competitor assets or seed data.
-- Requires the existing booking/date-availability and review/presence migrations.
-- Adds private catalog metadata and caller-owned collections; never changes
-- existing account roles, booking prices, payment routes, or existing table ACLs.
BEGIN;
CREATE TABLE private.catalog_profiles (
  counselor_id uuid PRIMARY KEY REFERENCES public.tarotists(id) ON DELETE CASCADE,
  region text NOT NULL DEFAULT '' CHECK(char_length(region)<=40),
  fields text[] NOT NULL DEFAULT ARRAY['tarot'] CHECK(fields=ARRAY['tarot']),
  methods text[] NOT NULL DEFAULT ARRAY['booking'] CHECK(methods=ARRAY['booking']),
  concern_tags text[] NOT NULL DEFAULT '{}' CHECK(cardinality(concern_tags)<=10),
  style_tags text[] NOT NULL DEFAULT '{}' CHECK(cardinality(style_tags)<=8),
  introduction text NOT NULL DEFAULT '' CHECK(char_length(introduction)<=6000),
  photo_url text NOT NULL DEFAULT '' CHECK(char_length(photo_url)<=2048),
  cases jsonb NOT NULL DEFAULT '[]' CHECK(jsonb_typeof(cases)='array' AND jsonb_array_length(cases)<=5),
  blog_links jsonb NOT NULL DEFAULT '[]' CHECK(jsonb_typeof(blog_links)='array' AND jsonb_array_length(blog_links)<=5),
  revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid NOT NULL REFERENCES auth.users(id)
);
CREATE TABLE private.counselor_favorites (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  counselor_id uuid NOT NULL REFERENCES public.tarotists(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(user_id,counselor_id)
);
CREATE TABLE private.counselor_recent_views (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  counselor_id uuid NOT NULL REFERENCES public.tarotists(id) ON DELETE CASCADE,
  viewed_at timestamptz NOT NULL DEFAULT now(), activity_order bigint GENERATED ALWAYS AS IDENTITY,
  PRIMARY KEY(user_id,counselor_id)
);
CREATE TABLE private.catalog_search_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  query text NOT NULL CHECK(char_length(query) BETWEEN 1 AND 80),
  normalized text NOT NULL CHECK(char_length(normalized) BETWEEN 1 AND 80),
  created_at timestamptz NOT NULL DEFAULT now(), activity_order bigint GENERATED ALWAYS AS IDENTITY,
  UNIQUE(user_id,normalized)
);
CREATE INDEX catalog_search_history_owner_order ON private.catalog_search_history(user_id,activity_order DESC);
CREATE INDEX counselor_views_owner_order ON private.counselor_recent_views(user_id,activity_order DESC);
CREATE TABLE private.catalog_profile_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  counselor_id uuid NOT NULL REFERENCES public.tarotists(id) ON DELETE CASCADE,
  actor_id uuid NOT NULL REFERENCES auth.users(id), revision integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE private.catalog_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.counselor_favorites ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.counselor_recent_views ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.catalog_search_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.catalog_profile_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.catalog_profiles,private.counselor_favorites,private.counselor_recent_views,
  private.catalog_search_history,private.catalog_profile_audit FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON SEQUENCE private.catalog_profile_audit_id_seq,private.counselor_recent_views_activity_order_seq,
 private.catalog_search_history_activity_order_seq FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.catalog_safe_url(_url text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,public,private,pg_temp AS $$
 SELECT _url IS NOT NULL AND char_length(_url)<=2048 AND
  (_url='' OR _url ~ '^https://[A-Za-z0-9.-]+(:443)?([/?#][^[:space:]]*)?$')
$$;
CREATE FUNCTION private.catalog_card(_counselor_id uuid) RETURNS jsonb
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
  'createdAt',t.created_at)
 FROM public.tarotists t LEFT JOIN private.catalog_profiles p ON p.counselor_id=t.id WHERE t.id=_counselor_id
$$;
CREATE FUNCTION public.list_catalog_counselors(_query jsonb DEFAULT '{}') RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE q text; region_filter text; concern_filter text; field_filter text; method_filter text;
 sorting text; pg integer; sz integer; only_online boolean; only_today boolean; result jsonb;
BEGIN
 IF _query IS NULL OR jsonb_typeof(_query)<>'object' OR EXISTS(SELECT 1 FROM jsonb_object_keys(_query) k
  WHERE k NOT IN ('query','region','concern','field','method','online','today','sort','page','size')) THEN RAISE EXCEPTION 'Invalid catalog query'; END IF;
 q:=btrim(COALESCE(_query->>'query','')); region_filter:=btrim(COALESCE(_query->>'region','')); concern_filter:=btrim(COALESCE(_query->>'concern',''));
 field_filter:=COALESCE(_query->>'field','all'); method_filter:=COALESCE(_query->>'method','all'); sorting:=COALESCE(_query->>'sort','name');
 pg:=COALESCE((_query->>'page')::integer,1); sz:=COALESCE((_query->>'size')::integer,12);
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
CREATE FUNCTION public.get_catalog_counselor(_counselor_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE result jsonb;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.tarotists WHERE id=_counselor_id AND is_active) THEN RAISE EXCEPTION 'Counselor unavailable'; END IF;
 SELECT private.catalog_card(t.id)||jsonb_build_object('introduction',COALESCE(p.introduction,t.bio,''),
  'cases',COALESCE(p.cases,'[]'),'blogLinks',COALESCE(p.blog_links,'[]'),'updatedAt',p.updated_at) INTO result
 FROM public.tarotists t LEFT JOIN private.catalog_profiles p ON p.counselor_id=t.id WHERE t.id=_counselor_id;
 RETURN result;
END $$;
CREATE FUNCTION public.get_my_counselor_library() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE actor uuid:=auth.uid(); result jsonb;
BEGIN
 IF actor IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
 SELECT jsonb_build_object('actorId',actor,
  'favorites',COALESCE((SELECT jsonb_agg(private.catalog_card(f.counselor_id) ORDER BY f.created_at DESC,f.counselor_id)
   FROM private.counselor_favorites f JOIN public.tarotists t ON t.id=f.counselor_id WHERE f.user_id=actor AND t.is_active),'[]'),
  'recentViews',COALESCE((SELECT jsonb_agg(jsonb_build_object('counselor',private.catalog_card(v.counselor_id),'viewedAt',v.viewed_at) ORDER BY v.activity_order DESC)
   FROM private.counselor_recent_views v JOIN public.tarotists t ON t.id=v.counselor_id WHERE v.user_id=actor AND t.is_active),'[]'),
  'recentSearches',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',s.id,'query',s.query,'createdAt',s.created_at) ORDER BY s.activity_order DESC)
   FROM private.catalog_search_history s WHERE s.user_id=actor),'[]')) INTO result;
 RETURN result;
END $$;
CREATE FUNCTION public.set_counselor_favorite(_counselor_id uuid,_favorite boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE actor uuid:=auth.uid(); affected integer;
BEGIN
 IF actor IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
 IF _counselor_id IS NULL OR _favorite IS NULL THEN RAISE EXCEPTION 'Invalid favorite request'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('catalog-library:'||actor::text,0));
 IF _favorite THEN
  IF NOT EXISTS(SELECT 1 FROM public.tarotists WHERE id=_counselor_id AND is_active) THEN RAISE EXCEPTION 'Counselor unavailable'; END IF;
  IF NOT EXISTS(SELECT 1 FROM private.counselor_favorites WHERE user_id=actor AND counselor_id=_counselor_id)
   AND (SELECT count(*) FROM private.counselor_favorites WHERE user_id=actor)>=200 THEN RAISE EXCEPTION 'Favorite limit reached'; END IF;
  INSERT INTO private.counselor_favorites(user_id,counselor_id) VALUES(actor,_counselor_id) ON CONFLICT DO NOTHING;
 ELSE DELETE FROM private.counselor_favorites WHERE user_id=actor AND counselor_id=_counselor_id; END IF;
 GET DIAGNOSTICS affected=ROW_COUNT;
 RETURN jsonb_build_object('actorId',actor,'changed',affected>0);
END $$;
CREATE FUNCTION public.record_counselor_view(_counselor_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE actor uuid:=auth.uid();
BEGIN
 IF actor IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.tarotists WHERE id=_counselor_id AND is_active) THEN RAISE EXCEPTION 'Counselor unavailable'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('catalog-library:'||actor::text,0));
 INSERT INTO private.counselor_recent_views(user_id,counselor_id) VALUES(actor,_counselor_id)
  ON CONFLICT(user_id,counselor_id) DO UPDATE SET viewed_at=clock_timestamp(),activity_order=DEFAULT
  WHERE counselor_recent_views.user_id=actor AND counselor_recent_views.counselor_id=_counselor_id;
 DELETE FROM private.counselor_recent_views WHERE user_id=actor AND counselor_id IN
  (SELECT counselor_id FROM private.counselor_recent_views WHERE user_id=actor ORDER BY activity_order DESC OFFSET 30);
 RETURN jsonb_build_object('actorId',actor,'changed',true);
END $$;
CREATE FUNCTION public.delete_counselor_views(_counselor_id uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE actor uuid:=auth.uid(); affected integer;
BEGIN
 IF actor IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('catalog-library:'||actor::text,0));
 DELETE FROM private.counselor_recent_views WHERE user_id=actor AND (_counselor_id IS NULL OR counselor_id=_counselor_id);
 GET DIAGNOSTICS affected=ROW_COUNT;
 RETURN jsonb_build_object('actorId',actor,'changed',affected>0);
END $$;
CREATE FUNCTION public.record_catalog_search(_query text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE actor uuid:=auth.uid(); clean text:=btrim(regexp_replace(_query,'[[:space:]]+',' ','g'));
BEGIN
 IF actor IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
 IF clean IS NULL OR char_length(clean) NOT BETWEEN 1 AND 80 THEN RAISE EXCEPTION 'Invalid search text'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('catalog-library:'||actor::text,0));
 INSERT INTO private.catalog_search_history(user_id,query,normalized) VALUES(actor,clean,lower(clean))
  ON CONFLICT(user_id,normalized) DO UPDATE SET query=clean,created_at=clock_timestamp(),activity_order=DEFAULT
  WHERE catalog_search_history.user_id=actor AND catalog_search_history.normalized=lower(clean);
 DELETE FROM private.catalog_search_history WHERE user_id=actor AND id IN
  (SELECT id FROM private.catalog_search_history WHERE user_id=actor ORDER BY activity_order DESC OFFSET 20);
 RETURN jsonb_build_object('actorId',actor,'changed',true);
END $$;
CREATE FUNCTION public.delete_catalog_search(_search_id uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE actor uuid:=auth.uid(); affected integer;
BEGIN
 IF actor IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('catalog-library:'||actor::text,0));
 DELETE FROM private.catalog_search_history WHERE user_id=actor AND (_search_id IS NULL OR id=_search_id);
 GET DIAGNOSTICS affected=ROW_COUNT;
 RETURN jsonb_build_object('actorId',actor,'changed',affected>0);
END $$;
CREATE FUNCTION public.get_catalog_management(_counselor_id uuid DEFAULT NULL) RETURNS jsonb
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
  'blogLinks',COALESCE(p.blog_links,'[]'),'updatedAt',p.updated_at,'revision',COALESCE(p.revision,0)) INTO selected
 FROM public.tarotists t LEFT JOIN private.catalog_profiles p ON p.counselor_id=t.id WHERE t.id=chosen;
 RETURN jsonb_build_object('actorId',actor,'isAdmin',admin,'counselors',options,'selected',selected);
END $$;
CREATE FUNCTION public.save_catalog_profile(_profile jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE actor uuid:=auth.uid(); target uuid; expected integer; old_revision integer; item jsonb;
 region_value text; intro text; photo text; concerns text[]; styles text[];
BEGIN
 IF actor IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
 IF _profile IS NULL OR jsonb_typeof(_profile)<>'object' OR EXISTS(SELECT 1 FROM jsonb_object_keys(_profile) k
  WHERE k NOT IN ('counselorId','revision','region','fields','methods','concernTags','styleTags','introduction','photoUrl','cases','blogLinks')) THEN RAISE EXCEPTION 'Invalid profile'; END IF;
 target:=(_profile->>'counselorId')::uuid; expected:=(_profile->>'revision')::integer;
 IF NOT EXISTS(SELECT 1 FROM public.tarotists WHERE id=target AND (user_id=actor OR private.has_role(actor,'admin'))) THEN RAISE EXCEPTION 'Counselor management access required'; END IF;
 IF expected IS NULL OR expected<0 OR _profile->'fields' IS DISTINCT FROM '["tarot"]'::jsonb OR _profile->'methods' IS DISTINCT FROM '["booking"]'::jsonb THEN RAISE EXCEPTION 'Unsupported services or revision'; END IF;
 IF jsonb_typeof(_profile->'concernTags') IS DISTINCT FROM 'array' OR jsonb_typeof(_profile->'styleTags') IS DISTINCT FROM 'array'
  OR jsonb_typeof(_profile->'cases') IS DISTINCT FROM 'array' OR jsonb_typeof(_profile->'blogLinks') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Invalid profile lists'; END IF;
 IF jsonb_array_length(_profile->'concernTags')>10 OR jsonb_array_length(_profile->'styleTags')>8
  OR jsonb_array_length(_profile->'cases')>5 OR jsonb_array_length(_profile->'blogLinks')>5 THEN RAISE EXCEPTION 'Profile list limit exceeded'; END IF;
 FOR item IN SELECT value FROM jsonb_array_elements((_profile->'concernTags')||(_profile->'styleTags')) LOOP
  IF jsonb_typeof(item)<>'string' OR char_length(btrim(item#>>'{}')) NOT BETWEEN 1 AND 30 THEN RAISE EXCEPTION 'Invalid tag'; END IF;
 END LOOP;
 SELECT COALESCE(array_agg(btrim(value)),'{}') INTO concerns FROM jsonb_array_elements_text(_profile->'concernTags');
 SELECT COALESCE(array_agg(btrim(value)),'{}') INTO styles FROM jsonb_array_elements_text(_profile->'styleTags');
 IF cardinality(concerns)<>(SELECT count(DISTINCT value) FROM unnest(concerns) value) OR cardinality(styles)<>(SELECT count(DISTINCT value) FROM unnest(styles) value) THEN RAISE EXCEPTION 'Duplicate tags'; END IF;
 IF jsonb_typeof(_profile->'region') IS DISTINCT FROM 'string' OR jsonb_typeof(_profile->'introduction') IS DISTINCT FROM 'string'
  OR jsonb_typeof(_profile->'photoUrl') IS DISTINCT FROM 'string' THEN RAISE EXCEPTION 'Invalid profile text'; END IF;
 region_value:=btrim(_profile->>'region'); intro:=btrim(_profile->>'introduction'); photo:=btrim(_profile->>'photoUrl');
 IF char_length(region_value)>40 OR char_length(intro)>6000 OR NOT private.catalog_safe_url(photo) THEN RAISE EXCEPTION 'Invalid profile text or URL'; END IF;
 FOR item IN SELECT value FROM jsonb_array_elements(_profile->'cases') LOOP
  IF jsonb_typeof(item)<>'object' OR jsonb_typeof(item->'title') IS DISTINCT FROM 'string' OR jsonb_typeof(item->'body') IS DISTINCT FROM 'string'
   OR char_length(btrim(item->>'title')) NOT BETWEEN 1 AND 100 OR char_length(btrim(item->>'body')) NOT BETWEEN 1 AND 3000
   OR EXISTS(SELECT 1 FROM jsonb_object_keys(item) k WHERE k NOT IN ('title','body')) THEN RAISE EXCEPTION 'Invalid case'; END IF;
 END LOOP;
 FOR item IN SELECT value FROM jsonb_array_elements(_profile->'blogLinks') LOOP
  IF jsonb_typeof(item)<>'object' OR jsonb_typeof(item->'label') IS DISTINCT FROM 'string' OR jsonb_typeof(item->'url') IS DISTINCT FROM 'string'
   OR char_length(btrim(item->>'label')) NOT BETWEEN 1 AND 80 OR COALESCE(item->>'url','')='' OR NOT private.catalog_safe_url(item->>'url')
   OR EXISTS(SELECT 1 FROM jsonb_object_keys(item) k WHERE k NOT IN ('label','url')) THEN RAISE EXCEPTION 'Invalid external link'; END IF;
 END LOOP;
 PERFORM pg_advisory_xact_lock(hashtextextended('catalog-profile:'||target::text,0));
 SELECT revision INTO old_revision FROM private.catalog_profiles WHERE counselor_id=target FOR UPDATE;
 IF COALESCE(old_revision,0)<>expected THEN RAISE EXCEPTION 'Profile changed; reload before saving'; END IF;
 INSERT INTO private.catalog_profiles(counselor_id,region,concern_tags,style_tags,introduction,photo_url,cases,blog_links,updated_by)
 VALUES(target,region_value,concerns,styles,intro,photo,_profile->'cases',_profile->'blogLinks',actor)
 ON CONFLICT(counselor_id) DO UPDATE SET region=excluded.region,concern_tags=excluded.concern_tags,style_tags=excluded.style_tags,
  introduction=excluded.introduction,photo_url=excluded.photo_url,cases=excluded.cases,blog_links=excluded.blog_links,
  revision=catalog_profiles.revision+1,updated_at=clock_timestamp(),updated_by=actor WHERE catalog_profiles.counselor_id=target;
 INSERT INTO private.catalog_profile_audit(counselor_id,actor_id,revision) VALUES(target,actor,expected+1);
 RETURN public.get_catalog_management(target);
END $$;

REVOKE ALL ON FUNCTION private.catalog_safe_url(text),private.catalog_card(uuid) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.list_catalog_counselors(jsonb),public.get_catalog_counselor(uuid),
 public.get_my_counselor_library(),public.set_counselor_favorite(uuid,boolean),public.record_counselor_view(uuid),
 public.delete_counselor_views(uuid),public.record_catalog_search(text),public.delete_catalog_search(uuid),
 public.get_catalog_management(uuid),public.save_catalog_profile(jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.list_catalog_counselors(jsonb),public.get_catalog_counselor(uuid) TO anon,authenticated;
GRANT EXECUTE ON FUNCTION public.get_my_counselor_library(),public.set_counselor_favorite(uuid,boolean),
 public.record_counselor_view(uuid),public.delete_counselor_views(uuid),public.record_catalog_search(text),
 public.delete_catalog_search(uuid),public.get_catalog_management(uuid),public.save_catalog_profile(jsonb) TO authenticated;
COMMIT;
