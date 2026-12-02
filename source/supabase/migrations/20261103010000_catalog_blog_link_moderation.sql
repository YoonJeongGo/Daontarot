-- SQL164: caller-owned link reports and administrator moderation.
-- Exact URL means btrim(text), byte-exact UTF8 equality within one counselor.
-- No domain ban, external fetch, notification, service-role grant or role change.
-- Legacy profile JSON/revisions/audits are not rewritten by this migration.
BEGIN;
CREATE TABLE private.catalog_blog_links (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 counselor_id uuid NOT NULL REFERENCES public.tarotists(id),
 label text NOT NULL, url text NOT NULL,
 position integer NOT NULL CHECK(position BETWEEN 1 AND 5),
 revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
 hidden boolean NOT NULL DEFAULT false, moderation_revision integer NOT NULL DEFAULT 0 CHECK(moderation_revision>=0),
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 deleted_at timestamptz
);
CREATE INDEX catalog_blog_links_counselor ON private.catalog_blog_links(counselor_id,position,id) WHERE deleted_at IS NULL;
CREATE TABLE private.catalog_link_url_states (
 counselor_id uuid NOT NULL REFERENCES public.tarotists(id),
 url text COLLATE "C" NOT NULL CHECK(url=btrim(url)),
 url_hash bytea GENERATED ALWAYS AS (extensions.digest(url,'sha256')) STORED,
 hidden boolean NOT NULL DEFAULT false,
 revision integer NOT NULL DEFAULT 0 CHECK(revision>=0),
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(counselor_id,url_hash)
);
CREATE TABLE private.catalog_link_reports (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 reporter_id uuid NOT NULL REFERENCES auth.users(id),
 link_id uuid NOT NULL REFERENCES private.catalog_blog_links(id),
 counselor_id uuid NOT NULL REFERENCES public.tarotists(id),
 link_revision integer NOT NULL CHECK(link_revision>0),
 label text NOT NULL, url text NOT NULL,
 reason text NOT NULL CHECK(reason IN ('privacy','abuse','spam','other')),
 detail text NOT NULL CHECK(char_length(detail) BETWEEN 5 AND 500),
 status text NOT NULL DEFAULT 'open' CHECK(status IN ('open','resolved')),
 resolution text CHECK(resolution IN ('keep','hide','restore')),
 revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(reporter_id,link_id,link_revision)
);
CREATE INDEX catalog_link_reports_owner ON private.catalog_link_reports(reporter_id,created_at DESC,id DESC);
CREATE INDEX catalog_link_reports_queue ON private.catalog_link_reports(status,created_at DESC,id DESC);
CREATE TABLE private.catalog_link_moderation_audit (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 report_id uuid NOT NULL REFERENCES private.catalog_link_reports(id),
 actor_id uuid NOT NULL REFERENCES auth.users(id),
 action text NOT NULL CHECK(action IN ('keep','hide','restore')),
 reason text NOT NULL CHECK(char_length(reason) BETWEEN 5 AND 500),
 label text NOT NULL, url text NOT NULL,
 report_revision integer NOT NULL, link_revision integer NOT NULL, moderation_revision integer NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX catalog_link_audit_report ON private.catalog_link_moderation_audit(report_id,created_at DESC,id DESC);
CREATE TABLE private.catalog_link_visibility_audit (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 link_id uuid NOT NULL REFERENCES private.catalog_blog_links(id),
 counselor_id uuid NOT NULL REFERENCES public.tarotists(id),
 report_id uuid REFERENCES private.catalog_link_reports(id), actor_id uuid NOT NULL REFERENCES auth.users(id),
 action text NOT NULL CHECK(action IN ('hide','restore')), reason text NOT NULL CHECK(char_length(reason) BETWEEN 5 AND 500),
 label text NOT NULL, url text COLLATE "C" NOT NULL,
 link_revision integer NOT NULL, moderation_revision integer NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX catalog_link_visibility_audit_target ON private.catalog_link_visibility_audit(counselor_id,(extensions.digest(url,'sha256')),created_at DESC,id DESC);
CREATE TABLE private.catalog_link_requests (
 actor_id uuid NOT NULL REFERENCES auth.users(id), domain text NOT NULL CHECK(domain IN ('report','moderate','restore')),
 request_id uuid NOT NULL, payload jsonb NOT NULL, result jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(actor_id,domain,request_id)
);
ALTER TABLE private.catalog_blog_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.catalog_link_url_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.catalog_link_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.catalog_link_moderation_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.catalog_link_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.catalog_link_visibility_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.catalog_blog_links,private.catalog_link_url_states,private.catalog_link_reports,
 private.catalog_link_moderation_audit,private.catalog_link_requests,private.catalog_link_visibility_audit FROM PUBLIC,anon,authenticated,service_role;

-- One identity per legacy array position, including identical duplicates.
INSERT INTO private.catalog_blog_links(counselor_id,label,url,position)
 SELECT p.counselor_id,e.value->>'label',e.value->>'url',e.ordinality::integer
 FROM private.catalog_profiles p CROSS JOIN LATERAL jsonb_array_elements(p.blog_links) WITH ORDINALITY e;
INSERT INTO private.catalog_link_url_states(counselor_id,url)
 SELECT DISTINCT counselor_id,btrim(url) COLLATE "C" FROM private.catalog_blog_links ON CONFLICT DO NOTHING;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM private.catalog_blog_links l WHERE NOT EXISTS(SELECT 1 FROM private.catalog_link_url_states s WHERE s.counselor_id=l.counselor_id AND s.url=btrim(l.url) COLLATE "C")) THEN RAISE EXCEPTION 'LINK_URL_KEY_CONFLICT';END IF;
END $$;

CREATE FUNCTION private.catalog_link_projection(_counselor_id uuid,_management boolean) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',l.id,'revision',l.revision,'label',l.label,'url',l.url)||
  CASE WHEN _management THEN jsonb_build_object('hidden',l.hidden OR COALESCE(s.hidden,false),'moderationRevision',l.moderation_revision) ELSE '{}'::jsonb END
  ORDER BY l.position,l.id),'[]')
 FROM private.catalog_blog_links l LEFT JOIN private.catalog_link_url_states s
  ON s.counselor_id=l.counselor_id AND s.url=btrim(l.url) COLLATE "C"
 WHERE l.counselor_id=_counselor_id AND l.deleted_at IS NULL AND (_management OR NOT (l.hidden OR COALESCE(s.hidden,false)))
$$;

-- Caller must already hold catalog-profile:<counselor> and pass profile CAS.
-- Explicit identities are never accepted from a different counselor or tombstone.
-- Legacy exact no-op preserves duplicate identities; ambiguous edits fail closed.
CREATE FUNCTION private.sync_catalog_blog_links(_counselor_id uuid,_links jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE item jsonb; current_links jsonb; modern boolean; unchanged boolean; ids uuid[]:='{}';
 mapped uuid[]:='{}'; item_id uuid; found_count integer; pos integer:=0; old_count integer; unmatched integer:=0;
 row_value private.catalog_blog_links; clean jsonb:='[]';
BEGIN
 SELECT COALESCE(jsonb_agg(jsonb_build_object('label',label,'url',url) ORDER BY position,id),'[]'),count(*)
 INTO current_links,old_count FROM private.catalog_blog_links WHERE counselor_id=_counselor_id AND deleted_at IS NULL;
 modern:=EXISTS(SELECT 1 FROM jsonb_array_elements(_links) x WHERE x ? 'id'); unchanged:=NOT modern AND current_links=_links;
 FOR item IN SELECT value FROM jsonb_array_elements(_links) LOOP
  pos:=pos+1; item_id:=NULL;
  IF item ? 'id' THEN
   BEGIN item_id:=(item->>'id')::uuid; EXCEPTION WHEN invalid_text_representation THEN RAISE EXCEPTION 'LINK_INVALID';END;
   IF item_id IS NULL OR item_id=ANY(ids) THEN RAISE EXCEPTION 'LINK_INVALID';END IF;
   SELECT * INTO row_value FROM private.catalog_blog_links WHERE id=item_id AND counselor_id=_counselor_id AND deleted_at IS NULL;
   IF NOT FOUND OR row_value.revision IS DISTINCT FROM (item->>'revision')::integer THEN RAISE EXCEPTION 'LINK_CONFLICT';END IF;
  ELSIF unchanged THEN
   SELECT id INTO item_id FROM private.catalog_blog_links WHERE counselor_id=_counselor_id AND deleted_at IS NULL ORDER BY position,id OFFSET pos-1 LIMIT 1;
  ELSIF NOT modern THEN
   SELECT count(*),(array_agg(id))[1] INTO found_count,item_id FROM private.catalog_blog_links
    WHERE counselor_id=_counselor_id AND deleted_at IS NULL AND NOT id=ANY(ids) AND label=item->>'label' AND url COLLATE "C"=(item->>'url') COLLATE "C";
   IF found_count>1 THEN RAISE EXCEPTION 'LINK_CONFLICT';END IF;
   IF found_count=0 THEN
    SELECT count(*),(array_agg(id))[1] INTO found_count,item_id FROM private.catalog_blog_links
     WHERE counselor_id=_counselor_id AND deleted_at IS NULL AND NOT id=ANY(ids) AND url COLLATE "C"=(item->>'url') COLLATE "C";
    IF found_count>1 THEN RAISE EXCEPTION 'LINK_CONFLICT';END IF;
   END IF;
  END IF;
  mapped:=array_append(mapped,item_id);
  IF item_id IS NULL THEN unmatched:=unmatched+1;ELSE ids:=array_append(ids,item_id);END IF;
 END LOOP;
 IF NOT modern AND NOT unchanged AND unmatched>0 AND cardinality(ids)<old_count THEN RAISE EXCEPTION 'LINK_CONFLICT';END IF;
 pos:=0;
 FOR item IN SELECT value FROM jsonb_array_elements(_links) LOOP
  pos:=pos+1; item_id:=mapped[pos];
  IF item_id IS NULL THEN
   INSERT INTO private.catalog_blog_links(counselor_id,label,url,position) VALUES(_counselor_id,btrim(item->>'label'),btrim(item->>'url'),pos) RETURNING id INTO item_id;
   ids:=array_append(ids,item_id);
  ELSE
   UPDATE private.catalog_blog_links SET position=pos,label=btrim(item->>'label'),url=btrim(item->>'url'),
    revision=revision+CASE WHEN label IS DISTINCT FROM btrim(item->>'label') OR url COLLATE "C" IS DISTINCT FROM btrim(item->>'url') COLLATE "C" THEN 1 ELSE 0 END,
    updated_at=clock_timestamp() WHERE id=item_id AND counselor_id=_counselor_id;
  END IF;
  INSERT INTO private.catalog_link_url_states(counselor_id,url) VALUES(_counselor_id,btrim(item->>'url')) ON CONFLICT DO NOTHING;
  IF NOT EXISTS(SELECT 1 FROM private.catalog_link_url_states s WHERE s.counselor_id=_counselor_id AND s.url=btrim(item->>'url') COLLATE "C") THEN RAISE EXCEPTION 'LINK_CONFLICT';END IF;
  UPDATE private.catalog_blog_links SET hidden=hidden OR EXISTS(SELECT 1 FROM private.catalog_link_url_states s WHERE s.counselor_id=_counselor_id AND s.url=btrim(item->>'url') COLLATE "C" AND s.hidden) WHERE id=item_id;
  clean:=clean||jsonb_build_array(jsonb_build_object('label',btrim(item->>'label'),'url',btrim(item->>'url')));
 END LOOP;
 UPDATE private.catalog_blog_links SET deleted_at=clock_timestamp(),updated_at=clock_timestamp(),revision=revision+1
  WHERE counselor_id=_counselor_id AND deleted_at IS NULL AND NOT id=ANY(ids);
 RETURN clean;
END $$;

-- The three existing catalog functions follow below, retaining their ACL/owner,
-- security-definer mode, search path, profile authorization/CAS and media triggers.

CREATE OR REPLACE FUNCTION public.get_catalog_counselor(_counselor_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE result jsonb;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.tarotists WHERE id=_counselor_id AND is_active) THEN RAISE EXCEPTION 'Counselor unavailable'; END IF;
 SELECT private.catalog_card(t.id)||jsonb_build_object('introduction',COALESCE(p.introduction,t.bio,''),
  'cases',COALESCE(p.cases,'[]'),'blogLinks',private.catalog_link_projection(t.id,false),'updatedAt',p.updated_at) INTO result
 FROM public.tarotists t LEFT JOIN private.catalog_profiles p ON p.counselor_id=t.id WHERE t.id=_counselor_id;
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
  'blogLinks',private.catalog_link_projection(t.id,true),'updatedAt',p.updated_at,'revision',COALESCE(p.revision,0)) INTO selected
 FROM public.tarotists t LEFT JOIN private.catalog_profiles p ON p.counselor_id=t.id WHERE t.id=chosen;
 RETURN jsonb_build_object('actorId',actor,'isAdmin',admin,'counselors',options,'selected',selected);
END $$;

CREATE OR REPLACE FUNCTION public.save_catalog_profile(_profile jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE actor uuid:=auth.uid(); target uuid; expected integer; old_revision integer; item jsonb;
 region_value text; intro text; photo text; concerns text[]; styles text[]; clean_links jsonb;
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
   OR EXISTS(SELECT 1 FROM jsonb_object_keys(item) k WHERE k NOT IN ('label','url','id','revision')) THEN RAISE EXCEPTION 'Invalid external link'; END IF;
  IF (item ? 'id')<>(item ? 'revision') THEN RAISE EXCEPTION 'LINK_INVALID';END IF;
  IF item ? 'id' THEN
   IF jsonb_typeof(item->'id') IS DISTINCT FROM 'string' OR jsonb_typeof(item->'revision') IS DISTINCT FROM 'number' THEN RAISE EXCEPTION 'LINK_INVALID';END IF;
   IF (item->>'revision')::numeric NOT BETWEEN 1 AND 2147483646 OR trunc((item->>'revision')::numeric)<>(item->>'revision')::numeric THEN RAISE EXCEPTION 'LINK_INVALID';END IF;
  END IF;
 END LOOP;
 PERFORM pg_advisory_xact_lock(hashtextextended('catalog-profile:'||target::text,0));
 SELECT revision INTO old_revision FROM private.catalog_profiles WHERE counselor_id=target FOR UPDATE;
 IF COALESCE(old_revision,0)<>expected THEN RAISE EXCEPTION 'Profile changed; reload before saving'; END IF;
 clean_links:=private.sync_catalog_blog_links(target,_profile->'blogLinks');
 INSERT INTO private.catalog_profiles(counselor_id,region,concern_tags,style_tags,introduction,photo_url,cases,blog_links,updated_by)
 VALUES(target,region_value,concerns,styles,intro,photo,_profile->'cases',clean_links,actor)
 ON CONFLICT(counselor_id) DO UPDATE SET region=excluded.region,concern_tags=excluded.concern_tags,style_tags=excluded.style_tags,
  introduction=excluded.introduction,photo_url=excluded.photo_url,cases=excluded.cases,blog_links=excluded.blog_links,
  revision=catalog_profiles.revision+1,updated_at=clock_timestamp(),updated_by=actor WHERE catalog_profiles.counselor_id=target;
 INSERT INTO private.catalog_profile_audit(counselor_id,actor_id,revision) VALUES(target,actor,expected+1);
 RETURN public.get_catalog_management(target);
END $$;

CREATE FUNCTION private.catalog_link_report_json(_id uuid,_admin boolean,_audit_page integer DEFAULT 1) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
 SELECT jsonb_build_object('id',r.id,'linkId',r.link_id,'counselorId',r.counselor_id,'linkRevision',r.link_revision,
  'label',r.label,'url',r.url,'reason',r.reason,'detail',r.detail,'status',r.status,'resolution',r.resolution,
  'revision',r.revision,'createdAt',r.created_at,'updatedAt',r.updated_at)||CASE WHEN _admin THEN jsonb_build_object(
   'counselorName',t.name,'current',jsonb_build_object('id',l.id,'revision',l.revision,'label',l.label,'url',l.url,
    'deleted',l.deleted_at IS NOT NULL,'hidden',l.hidden OR COALESCE(s.hidden,false),'moderationRevision',l.moderation_revision,'counselorActive',t.is_active),
   'audit',COALESCE((SELECT jsonb_agg(a.item ORDER BY a.created_at DESC,a.id DESC) FROM (
    SELECT id,created_at,jsonb_build_object('id',id,'action',action,'reason',reason,'label',label,'url',url,'createdAt',created_at,
     'reportRevision',report_revision,'linkRevision',link_revision,'moderationRevision',moderation_revision) item
    FROM private.catalog_link_moderation_audit WHERE report_id=r.id ORDER BY created_at DESC,id DESC LIMIT 20 OFFSET (_audit_page-1)*20) a),'[]'),
   'auditTotal',(SELECT count(*) FROM private.catalog_link_moderation_audit WHERE report_id=r.id)) ELSE '{}'::jsonb END
 FROM private.catalog_link_reports r JOIN private.catalog_blog_links l ON l.id=r.link_id JOIN public.tarotists t ON t.id=r.counselor_id
 LEFT JOIN private.catalog_link_url_states s ON s.counselor_id=l.counselor_id AND s.url=btrim(l.url) COLLATE "C"
 WHERE r.id=_id
$$;

CREATE FUNCTION public.catalog_link_report(_link_id uuid,_expected_revision integer,_reason text,_detail text,_request_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE actor uuid:=auth.uid(); l private.catalog_blog_links; r private.catalog_link_reports; cached private.catalog_link_requests;
 payload jsonb; answer jsonb; duplicate boolean:=false; clean_detail text:=btrim(_detail);
BEGIN
 IF actor IS NULL THEN RAISE EXCEPTION 'LINK_AUTH_REQUIRED';END IF;
 IF _link_id IS NULL OR _request_id IS NULL OR _expected_revision IS NULL OR _expected_revision<1
  OR _reason IS NULL OR _reason NOT IN ('privacy','abuse','spam','other') OR clean_detail IS NULL OR char_length(clean_detail) NOT BETWEEN 5 AND 500 THEN RAISE EXCEPTION 'LINK_INVALID';END IF;
 payload:=jsonb_build_object('linkId',_link_id,'revision',_expected_revision,'reason',_reason,'detail',clean_detail);
 -- One actor lock serializes new-report quota and same-request retries.
 PERFORM pg_advisory_xact_lock(hashtextextended('catalog-link-report:'||actor::text,0));
 SELECT * INTO cached FROM private.catalog_link_requests WHERE actor_id=actor AND domain='report' AND request_id=_request_id;
 IF FOUND THEN
  IF cached.payload IS DISTINCT FROM payload THEN RAISE EXCEPTION 'LINK_REQUEST_CONFLICT';END IF;
  RETURN cached.result;
 END IF;
 SELECT * INTO l FROM private.catalog_blog_links WHERE id=_link_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'LINK_UNAVAILABLE';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('catalog-profile:'||l.counselor_id::text,0));
 SELECT * INTO l FROM private.catalog_blog_links WHERE id=_link_id;
 -- An existing own receipt remains available after hiding; a different request
 -- for the same actor/link/version cannot create another report or change text.
 SELECT * INTO r FROM private.catalog_link_reports WHERE reporter_id=actor AND link_id=_link_id AND link_revision=_expected_revision;
 IF FOUND THEN duplicate:=true;
 ELSE
  IF l.deleted_at IS NOT NULL OR l.hidden OR NOT EXISTS(SELECT 1 FROM public.tarotists WHERE id=l.counselor_id AND is_active)
   OR EXISTS(SELECT 1 FROM private.catalog_link_url_states WHERE counselor_id=l.counselor_id AND url=btrim(l.url) COLLATE "C" AND hidden) THEN RAISE EXCEPTION 'LINK_UNAVAILABLE';END IF;
  IF l.revision<>_expected_revision THEN RAISE EXCEPTION 'LINK_CONFLICT';END IF;
  -- Independent local abuse guard. It does not borrow review/comment quotas.
  IF (SELECT count(*) FROM private.catalog_link_reports WHERE reporter_id=actor AND created_at>clock_timestamp()-interval '1 hour')>=10 THEN RAISE EXCEPTION 'LINK_RATE_LIMIT';END IF;
  INSERT INTO private.catalog_link_reports(reporter_id,link_id,counselor_id,link_revision,label,url,reason,detail)
   VALUES(actor,l.id,l.counselor_id,l.revision,l.label,l.url,_reason,clean_detail) RETURNING * INTO r;
 END IF;
 answer:=jsonb_build_object('actorId',actor,'reportId',r.id,'linkId',r.link_id,'linkRevision',r.link_revision,'status',r.status,'reportRevision',r.revision,'duplicate',duplicate);
 INSERT INTO private.catalog_link_requests(actor_id,domain,request_id,payload,result) VALUES(actor,'report',_request_id,payload,answer);
 RETURN answer;
END $$;

CREATE FUNCTION public.catalog_link_my_reports(_counselor_id uuid,_link_id uuid DEFAULT NULL,_page integer DEFAULT 1) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE actor uuid:=auth.uid(); answer jsonb;
BEGIN
 IF actor IS NULL THEN RAISE EXCEPTION 'LINK_AUTH_REQUIRED';END IF;
 IF _counselor_id IS NULL OR _page IS NULL OR _page NOT BETWEEN 1 AND 1000 THEN RAISE EXCEPTION 'LINK_INVALID';END IF;
 WITH matching AS MATERIALIZED(SELECT id,created_at FROM private.catalog_link_reports WHERE reporter_id=actor AND counselor_id=_counselor_id AND (_link_id IS NULL OR link_id=_link_id)),
 selected AS(SELECT * FROM matching ORDER BY created_at DESC,id DESC LIMIT 10 OFFSET (_page-1)*10)
 SELECT jsonb_build_object('actorId',actor,'items',COALESCE((SELECT jsonb_agg(private.catalog_link_report_json(id,false) ORDER BY created_at DESC,id DESC) FROM selected),'[]'),
  'total',(SELECT count(*) FROM matching),'page',_page,'size',10) INTO answer;
 RETURN answer;
END $$;

CREATE FUNCTION public.catalog_link_reports(_status text DEFAULT 'all',_counselor_id uuid DEFAULT NULL,_query text DEFAULT '',_page integer DEFAULT 1) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE actor uuid:=auth.uid(); admin boolean; answer jsonb; clean_query text:=btrim(_query);
BEGIN
 IF actor IS NULL THEN RAISE EXCEPTION 'LINK_AUTH_REQUIRED';END IF;
 admin:=private.has_role(actor,'admin');
 IF NOT admin AND NOT private.has_role(actor,'ops_viewer') THEN RAISE EXCEPTION 'LINK_FORBIDDEN';END IF;
 IF _status IS NULL OR _status NOT IN ('all','open','resolved') OR _page IS NULL OR _page NOT BETWEEN 1 AND 1000 OR clean_query IS NULL OR char_length(clean_query)>80 THEN RAISE EXCEPTION 'LINK_INVALID';END IF;
 WITH matching AS MATERIALIZED(SELECT r.id,r.created_at FROM private.catalog_link_reports r JOIN public.tarotists t ON t.id=r.counselor_id
  WHERE (_status='all' OR r.status=_status) AND (_counselor_id IS NULL OR r.counselor_id=_counselor_id)
   AND (clean_query='' OR position(lower(clean_query) IN lower(t.name||' '||r.label||' '||r.url))>0)),
 selected AS(SELECT * FROM matching ORDER BY created_at DESC,id DESC LIMIT 10 OFFSET (_page-1)*10)
 SELECT jsonb_build_object('actorId',actor,'canModerate',admin,'items',COALESCE((SELECT jsonb_agg(private.catalog_link_report_json(id,true) ORDER BY created_at DESC,id DESC) FROM selected),'[]'),
  'counselors',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',t.id,'name',t.name) ORDER BY t.name,t.id) FROM public.tarotists t WHERE EXISTS(SELECT 1 FROM private.catalog_link_reports r WHERE r.counselor_id=t.id)),'[]'),
  'total',(SELECT count(*) FROM matching),'page',_page,'size',10) INTO answer;
 RETURN answer;
END $$;

CREATE FUNCTION public.catalog_link_report_get(_report_id uuid,_audit_page integer DEFAULT 1) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE actor uuid:=auth.uid(); admin boolean; item jsonb;
BEGIN
 IF actor IS NULL THEN RAISE EXCEPTION 'LINK_AUTH_REQUIRED';END IF;
 admin:=private.has_role(actor,'admin');
 IF NOT admin AND NOT private.has_role(actor,'ops_viewer') THEN RAISE EXCEPTION 'LINK_FORBIDDEN';END IF;
 IF _report_id IS NULL OR _audit_page IS NULL OR _audit_page NOT BETWEEN 1 AND 1000 THEN RAISE EXCEPTION 'LINK_INVALID';END IF;
 item:=private.catalog_link_report_json(_report_id,true,_audit_page);
 IF item IS NULL THEN RAISE EXCEPTION 'LINK_UNAVAILABLE';END IF;
 RETURN jsonb_build_object('actorId',actor,'canModerate',admin,'item',item,'auditPage',_audit_page,'auditSize',20);
END $$;

CREATE FUNCTION public.catalog_link_moderate(_report_id uuid,_expected_report_revision integer,_expected_link_revision integer,
 _expected_moderation_revision integer,_action text,_reason text,_confirmed boolean,_request_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE actor uuid:=auth.uid(); r private.catalog_link_reports; l private.catalog_blog_links; state private.catalog_link_url_states;
 cached private.catalog_link_requests; payload jsonb; answer jsonb; clean_reason text:=btrim(_reason);
BEGIN
 IF actor IS NULL THEN RAISE EXCEPTION 'LINK_AUTH_REQUIRED';END IF;
 IF NOT private.has_role(actor,'admin') THEN RAISE EXCEPTION 'LINK_FORBIDDEN';END IF;
 IF _report_id IS NULL OR _request_id IS NULL OR _expected_report_revision IS NULL OR _expected_report_revision<1
  OR _expected_link_revision IS NULL OR _expected_link_revision<1 OR _expected_moderation_revision IS NULL OR _expected_moderation_revision<0
  OR _action IS NULL OR _action NOT IN ('keep','hide','restore') OR _confirmed IS DISTINCT FROM true
  OR clean_reason IS NULL OR char_length(clean_reason) NOT BETWEEN 5 AND 500 THEN RAISE EXCEPTION 'LINK_INVALID';END IF;
 payload:=jsonb_build_object('reportId',_report_id,'reportRevision',_expected_report_revision,'linkRevision',_expected_link_revision,
  'moderationRevision',_expected_moderation_revision,'action',_action,'reason',clean_reason,'confirmed',_confirmed);
 PERFORM pg_advisory_xact_lock(hashtextextended('catalog-link-moderate:'||actor::text,0));
 SELECT * INTO cached FROM private.catalog_link_requests WHERE actor_id=actor AND domain='moderate' AND request_id=_request_id;
 IF FOUND THEN
  IF cached.payload IS DISTINCT FROM payload THEN RAISE EXCEPTION 'LINK_REQUEST_CONFLICT';END IF;
  RETURN cached.result;
 END IF;
 SELECT * INTO r FROM private.catalog_link_reports WHERE id=_report_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'LINK_UNAVAILABLE';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('catalog-profile:'||r.counselor_id::text,0));
 SELECT * INTO r FROM private.catalog_link_reports WHERE id=_report_id FOR UPDATE;
 SELECT * INTO l FROM private.catalog_blog_links WHERE id=r.link_id;
 SELECT * INTO state FROM private.catalog_link_url_states WHERE counselor_id=l.counselor_id AND url=btrim(l.url) COLLATE "C";
 IF r.revision<>_expected_report_revision OR l.revision<>_expected_link_revision OR l.moderation_revision IS DISTINCT FROM _expected_moderation_revision THEN RAISE EXCEPTION 'LINK_CONFLICT';END IF;
 IF _action IN ('hide','restore') THEN
  IF l.deleted_at IS NOT NULL OR NOT EXISTS(SELECT 1 FROM public.tarotists WHERE id=l.counselor_id AND is_active) THEN RAISE EXCEPTION 'LINK_UNAVAILABLE';END IF;
  -- Current link content/moderation CAS plus explicit confirmation names the
  -- current target. The original report snapshot stays unchanged in all cases.
  UPDATE private.catalog_link_url_states SET hidden=(_action='hide'),revision=revision+1,updated_at=clock_timestamp()
   WHERE counselor_id=l.counselor_id AND url=btrim(l.url) COLLATE "C" RETURNING * INTO state;
  UPDATE private.catalog_blog_links SET hidden=(_action='hide'),moderation_revision=moderation_revision+1,updated_at=clock_timestamp()
   WHERE counselor_id=l.counselor_id AND deleted_at IS NULL AND btrim(url) COLLATE "C"=btrim(l.url) COLLATE "C";
  SELECT * INTO l FROM private.catalog_blog_links WHERE id=r.link_id;
  INSERT INTO private.catalog_link_visibility_audit(link_id,counselor_id,report_id,actor_id,action,reason,label,url,link_revision,moderation_revision)
   VALUES(l.id,l.counselor_id,r.id,actor,_action,clean_reason,l.label,l.url,l.revision,l.moderation_revision);
 END IF;
 UPDATE private.catalog_link_reports SET status='resolved',resolution=_action,revision=revision+1,updated_at=clock_timestamp() WHERE id=r.id RETURNING * INTO r;
 INSERT INTO private.catalog_link_moderation_audit(report_id,actor_id,action,reason,label,url,report_revision,link_revision,moderation_revision)
  VALUES(r.id,actor,_action,clean_reason,l.label,l.url,r.revision,l.revision,l.moderation_revision);
 answer:=jsonb_build_object('actorId',actor,'reportId',r.id,'reportRevision',r.revision,'linkId',l.id,'linkRevision',l.revision,'moderationRevision',l.moderation_revision,'action',_action);
 INSERT INTO private.catalog_link_requests(actor_id,domain,request_id,payload,result) VALUES(actor,'moderate',_request_id,payload,answer);
 RETURN answer;
END $$;

CREATE FUNCTION private.catalog_hidden_link_json(_link_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
 SELECT jsonb_build_object('id',l.id,'revision',l.revision,'label',l.label,'url',l.url,'deleted',l.deleted_at IS NOT NULL,
  'hidden',l.hidden OR COALESCE(s.hidden,false),'moderationRevision',l.moderation_revision,'counselorActive',t.is_active,
  'counselorId',l.counselor_id,'counselorName',t.name,
  'audit',COALESCE((SELECT jsonb_agg(a.item ORDER BY a.created_at DESC,a.id DESC) FROM (
   SELECT id,created_at,jsonb_build_object('id',id,'action',action,'reason',reason,'label',label,'url',url,'createdAt',created_at,
    'linkRevision',link_revision,'moderationRevision',moderation_revision) item FROM private.catalog_link_visibility_audit
   WHERE counselor_id=l.counselor_id AND (url=btrim(l.url) COLLATE "C" OR link_id=l.id) ORDER BY created_at DESC,id DESC LIMIT 20) a),'[]'),
  'auditTotal',(SELECT count(*) FROM private.catalog_link_visibility_audit WHERE counselor_id=l.counselor_id AND (url=btrim(l.url) COLLATE "C" OR link_id=l.id)))
 FROM private.catalog_blog_links l JOIN public.tarotists t ON t.id=l.counselor_id LEFT JOIN private.catalog_link_url_states s
  ON s.counselor_id=l.counselor_id AND s.url=btrim(l.url) COLLATE "C" WHERE l.id=_link_id
$$;

CREATE FUNCTION public.catalog_hidden_links(_counselor_id uuid DEFAULT NULL,_query text DEFAULT '',_page integer DEFAULT 1) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE actor uuid:=auth.uid(); admin boolean; clean_query text:=btrim(_query); answer jsonb;
BEGIN
 IF actor IS NULL THEN RAISE EXCEPTION 'LINK_AUTH_REQUIRED';END IF;
 admin:=private.has_role(actor,'admin');
 IF NOT admin AND NOT private.has_role(actor,'ops_viewer') THEN RAISE EXCEPTION 'LINK_FORBIDDEN';END IF;
 IF _page IS NULL OR _page NOT BETWEEN 1 AND 1000 OR clean_query IS NULL OR char_length(clean_query)>80 THEN RAISE EXCEPTION 'LINK_INVALID';END IF;
 WITH hidden AS MATERIALIZED(SELECT l.id,l.counselor_id,t.name,l.position FROM private.catalog_blog_links l JOIN public.tarotists t ON t.id=l.counselor_id
  LEFT JOIN private.catalog_link_url_states s ON s.counselor_id=l.counselor_id AND s.url=btrim(l.url) COLLATE "C"
  WHERE l.deleted_at IS NULL AND (l.hidden OR COALESCE(s.hidden,false))),
 matching AS MATERIALIZED(SELECT h.* FROM hidden h JOIN private.catalog_blog_links l ON l.id=h.id
  WHERE (_counselor_id IS NULL OR h.counselor_id=_counselor_id) AND (clean_query='' OR position(lower(clean_query) IN lower(h.name||' '||l.label||' '||l.url))>0)),
 selected AS(SELECT * FROM matching ORDER BY name,counselor_id,position,id LIMIT 10 OFFSET (_page-1)*10)
 SELECT jsonb_build_object('actorId',actor,'canModerate',admin,
  'items',COALESCE((SELECT jsonb_agg(private.catalog_hidden_link_json(id) ORDER BY name,counselor_id,position,id) FROM selected),'[]'),
  'counselors',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',counselor_id,'name',name) ORDER BY name,counselor_id) FROM (SELECT DISTINCT counselor_id,name FROM hidden) c),'[]'),
  'total',(SELECT count(*) FROM matching),'page',_page,'size',10) INTO answer;
 RETURN answer;
END $$;

-- Active hidden links can be reviewed even if every old report points to a
-- tombstoned ID. This changes visibility only, never a report's resolution.
CREATE FUNCTION public.catalog_link_restore(_link_id uuid,_expected_revision integer,_expected_moderation_revision integer,
 _reason text,_confirmed boolean,_request_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE actor uuid:=auth.uid(); l private.catalog_blog_links; cached private.catalog_link_requests;
 payload jsonb; answer jsonb; clean_reason text:=btrim(_reason);
BEGIN
 IF actor IS NULL THEN RAISE EXCEPTION 'LINK_AUTH_REQUIRED';END IF;
 IF NOT private.has_role(actor,'admin') THEN RAISE EXCEPTION 'LINK_FORBIDDEN';END IF;
 IF _link_id IS NULL OR _request_id IS NULL OR _expected_revision IS NULL OR _expected_revision<1
  OR _expected_moderation_revision IS NULL OR _expected_moderation_revision<0 OR _confirmed IS DISTINCT FROM true
  OR clean_reason IS NULL OR char_length(clean_reason) NOT BETWEEN 5 AND 500 THEN RAISE EXCEPTION 'LINK_INVALID';END IF;
 payload:=jsonb_build_object('linkId',_link_id,'revision',_expected_revision,'moderationRevision',_expected_moderation_revision,'reason',clean_reason,'confirmed',_confirmed);
 PERFORM pg_advisory_xact_lock(hashtextextended('catalog-link-moderate:'||actor::text,0));
 SELECT * INTO cached FROM private.catalog_link_requests WHERE actor_id=actor AND domain='restore' AND request_id=_request_id;
 IF FOUND THEN
  IF cached.payload IS DISTINCT FROM payload THEN RAISE EXCEPTION 'LINK_REQUEST_CONFLICT';END IF;
  RETURN cached.result;
 END IF;
 SELECT * INTO l FROM private.catalog_blog_links WHERE id=_link_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'LINK_UNAVAILABLE';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('catalog-profile:'||l.counselor_id::text,0));
 SELECT * INTO l FROM private.catalog_blog_links WHERE id=_link_id;
 IF l.revision<>_expected_revision OR l.moderation_revision<>_expected_moderation_revision THEN RAISE EXCEPTION 'LINK_CONFLICT';END IF;
 IF l.deleted_at IS NOT NULL OR NOT EXISTS(SELECT 1 FROM public.tarotists WHERE id=l.counselor_id AND is_active) THEN RAISE EXCEPTION 'LINK_UNAVAILABLE';END IF;
 IF NOT l.hidden AND NOT EXISTS(SELECT 1 FROM private.catalog_link_url_states WHERE counselor_id=l.counselor_id AND url=btrim(l.url) COLLATE "C" AND hidden) THEN RAISE EXCEPTION 'LINK_CONFLICT';END IF;
 UPDATE private.catalog_link_url_states SET hidden=false,revision=revision+1,updated_at=clock_timestamp()
  WHERE counselor_id=l.counselor_id AND url=btrim(l.url) COLLATE "C";
 UPDATE private.catalog_blog_links SET hidden=false,moderation_revision=moderation_revision+1,updated_at=clock_timestamp()
  WHERE counselor_id=l.counselor_id AND deleted_at IS NULL AND btrim(url) COLLATE "C"=btrim(l.url) COLLATE "C";
 SELECT * INTO l FROM private.catalog_blog_links WHERE id=_link_id;
 INSERT INTO private.catalog_link_visibility_audit(link_id,counselor_id,actor_id,action,reason,label,url,link_revision,moderation_revision)
  VALUES(l.id,l.counselor_id,actor,'restore',clean_reason,l.label,l.url,l.revision,l.moderation_revision);
 answer:=jsonb_build_object('actorId',actor,'linkId',l.id,'linkRevision',l.revision,'moderationRevision',l.moderation_revision,'action','restore');
 INSERT INTO private.catalog_link_requests(actor_id,domain,request_id,payload,result) VALUES(actor,'restore',_request_id,payload,answer);
 RETURN answer;
END $$;

REVOKE ALL ON FUNCTION private.catalog_hidden_link_json(uuid) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.catalog_hidden_links(uuid,text,integer),public.catalog_link_restore(uuid,integer,integer,text,boolean,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.catalog_hidden_links(uuid,text,integer),public.catalog_link_restore(uuid,integer,integer,text,boolean,uuid) TO authenticated;
REVOKE ALL ON FUNCTION private.catalog_link_projection(uuid,boolean),private.sync_catalog_blog_links(uuid,jsonb),
 private.catalog_link_report_json(uuid,boolean,integer) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.catalog_link_report(uuid,integer,text,text,uuid),public.catalog_link_my_reports(uuid,uuid,integer),
 public.catalog_link_reports(text,uuid,text,integer),public.catalog_link_report_get(uuid,integer),
 public.catalog_link_moderate(uuid,integer,integer,integer,text,text,boolean,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.catalog_link_report(uuid,integer,text,text,uuid),public.catalog_link_my_reports(uuid,uuid,integer),
 public.catalog_link_reports(text,uuid,text,integer),public.catalog_link_report_get(uuid,integer),
 public.catalog_link_moderate(uuid,integer,integer,integer,text,text,boolean,uuid) TO authenticated;
COMMIT;
