-- Additive review extensions. Existing star averages and HOT/TOP SQL are unchanged.
-- Follow-up text belongs to an existing review and never contributes another star/count.
BEGIN;
CREATE TABLE private.review_extensions (
 review_id uuid PRIMARY KEY REFERENCES private.consultation_reviews(id),
 concern_tags text[] NOT NULL DEFAULT '{}', style_tags text[] NOT NULL DEFAULT '{}',
 followup_body text CHECK(followup_body IS NULL OR (char_length(btrim(followup_body)) BETWEEN 1 AND 1000 AND followup_body ~ '[^[:space:]]')),
 followup_created_at timestamptz, followup_updated_at timestamptz,
 revision integer NOT NULL DEFAULT 1 CHECK(revision>0), updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK(cardinality(concern_tags)<=3 AND concern_tags <@ ARRAY['연애','직장','금전','가족','인간관계','기타']::text[]),
 CHECK(cardinality(style_tags)<=3 AND style_tags <@ ARRAY['차분한','직설적인','공감하는','구체적인']::text[])
);
CREATE TABLE private.review_helpful (
 review_id uuid NOT NULL REFERENCES private.consultation_reviews(id),
 user_id uuid NOT NULL REFERENCES auth.users(id), created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(review_id,user_id)
);
CREATE INDEX review_helpful_actor ON private.review_helpful(user_id,created_at);
ALTER TABLE private.review_extensions ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.review_helpful ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.review_extensions,private.review_helpful FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.review_extension_json(_review_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT jsonb_build_object('concernTags',COALESCE(e.concern_tags,'{}'::text[]),
  'styleTags',COALESCE(e.style_tags,'{}'::text[]),'followup',CASE WHEN e.followup_body IS NULL THEN NULL ELSE
   jsonb_build_object('body',e.followup_body,'createdAt',e.followup_created_at,'updatedAt',e.followup_updated_at) END,
  'helpfulCount',(SELECT count(*) FROM private.review_helpful h WHERE h.review_id=_review_id),
  'helpfulByMe',EXISTS(SELECT 1 FROM private.review_helpful h WHERE h.review_id=_review_id AND h.user_id=auth.uid()))
 FROM (SELECT 1) seed LEFT JOIN private.review_extensions e ON e.review_id=_review_id
$$;
REVOKE ALL ON FUNCTION private.review_extension_json(uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.review_extension_owner(_review_id uuid) RETURNS private.consultation_reviews
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE r private.consultation_reviews; b public.bookings;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('daon:review-extensions:'||auth.uid()::text,0));
 SELECT * INTO r FROM private.consultation_reviews WHERE id=_review_id FOR UPDATE;
 SELECT * INTO b FROM public.bookings WHERE id=r.booking_id;
 IF auth.uid() IS NULL OR r.id IS NULL OR r.customer_id<>auth.uid() OR b.user_id IS DISTINCT FROM auth.uid()
  OR r.deleted_at IS NOT NULL OR b.payment_environment<>'live'
  OR NOT(b.status='completed' OR b.completed_at IS NOT NULL)
  OR (b.booking_date+b.booking_time+b.duration_min*interval '1 minute') AT TIME ZONE 'Asia/Seoul'>now()
 THEN RAISE EXCEPTION 'Completed review owner required'; END IF;
 -- No customer block, star threshold or payment-status/refund predicate is used.
 RETURN r;
END $$;
REVOKE ALL ON FUNCTION private.review_extension_owner(uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.get_review_extensions(_review_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE r private.consultation_reviews; rev integer;
BEGIN
 SELECT * INTO r FROM private.consultation_reviews WHERE id=_review_id;
 IF auth.uid() IS NULL OR r.id IS NULL OR r.deleted_at IS NOT NULL OR NOT(
   r.customer_id=auth.uid() OR private.owns_tarotist(r.tarotist_id,auth.uid())
   OR private.has_role(auth.uid(),'admin') OR private.has_role(auth.uid(),'ops_viewer'))
 THEN RAISE EXCEPTION 'Not permitted'; END IF;
 SELECT revision INTO rev FROM private.review_extensions WHERE review_id=r.id;
 RETURN private.review_extension_json(r.id)||jsonb_build_object('reviewId',r.id,'revision',COALESCE(rev,0),
  'canEdit',r.customer_id=auth.uid(),'hidden',r.hidden_at IS NOT NULL);
END $$;

CREATE FUNCTION public.save_review_metadata(_review_id uuid,_concern_tags text[],_style_tags text[],_expected_revision integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE r private.consultation_reviews; e private.review_extensions; concerns text[]; styles text[];
BEGIN
 IF _expected_revision IS NULL OR _expected_revision<0 OR _concern_tags IS NULL OR _style_tags IS NULL
  OR cardinality(_concern_tags)>3 OR cardinality(_style_tags)>3
  OR array_position(_concern_tags,NULL) IS NOT NULL OR array_position(_style_tags,NULL) IS NOT NULL
  OR NOT(_concern_tags <@ ARRAY['연애','직장','금전','가족','인간관계','기타']::text[])
  OR NOT(_style_tags <@ ARRAY['차분한','직설적인','공감하는','구체적인']::text[])
 THEN RAISE EXCEPTION 'Invalid review tags or revision'; END IF;
 SELECT COALESCE(array_agg(DISTINCT x ORDER BY x),'{}') INTO concerns FROM unnest(_concern_tags) x;
 SELECT COALESCE(array_agg(DISTINCT x ORDER BY x),'{}') INTO styles FROM unnest(_style_tags) x;
 r:=private.review_extension_owner(_review_id);
 SELECT * INTO e FROM private.review_extensions WHERE review_id=r.id;
 IF e.review_id IS NOT NULL AND e.concern_tags=concerns AND e.style_tags=styles THEN RETURN public.get_review_extensions(r.id); END IF;
 IF COALESCE(e.revision,0)<>_expected_revision THEN RAISE EXCEPTION 'Review revision conflict'; END IF;
 IF (SELECT count(*) FROM private.community_audit WHERE actor_id=auth.uid() AND action IN('review_tags','review_followup') AND created_at>now()-interval '1 hour')>=30
 THEN RAISE EXCEPTION 'Review extension request limit exceeded'; END IF;
 INSERT INTO private.review_extensions(review_id,concern_tags,style_tags) VALUES(r.id,concerns,styles)
 ON CONFLICT(review_id) DO UPDATE SET concern_tags=EXCLUDED.concern_tags,style_tags=EXCLUDED.style_tags,revision=private.review_extensions.revision+1,updated_at=now();
 INSERT INTO private.community_audit(review_id,actor_id,action) VALUES(r.id,auth.uid(),'review_tags');
 RETURN public.get_review_extensions(r.id);
END $$;

CREATE FUNCTION public.save_review_followup(_review_id uuid,_body text,_expected_revision integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE r private.consultation_reviews; e private.review_extensions;
BEGIN
 IF _body IS NULL OR _body !~ '[^[:space:]]' OR char_length(btrim(_body)) NOT BETWEEN 1 AND 1000 OR _expected_revision IS NULL OR _expected_revision<0
 THEN RAISE EXCEPTION 'Invalid followup or revision'; END IF;
 r:=private.review_extension_owner(_review_id);
 SELECT * INTO e FROM private.review_extensions WHERE review_id=r.id;
 IF e.followup_body=btrim(_body) THEN RETURN public.get_review_extensions(r.id); END IF;
 IF COALESCE(e.revision,0)<>_expected_revision THEN RAISE EXCEPTION 'Review revision conflict'; END IF;
 IF (SELECT count(*) FROM private.community_audit WHERE actor_id=auth.uid() AND action IN('review_tags','review_followup') AND created_at>now()-interval '1 hour')>=30
 THEN RAISE EXCEPTION 'Review extension request limit exceeded'; END IF;
 INSERT INTO private.review_extensions(review_id,followup_body,followup_created_at,followup_updated_at)
 VALUES(r.id,btrim(_body),now(),now()) ON CONFLICT(review_id) DO UPDATE SET
 followup_body=EXCLUDED.followup_body,followup_created_at=COALESCE(private.review_extensions.followup_created_at,now()),followup_updated_at=now(),revision=private.review_extensions.revision+1,updated_at=now();
 INSERT INTO private.community_audit(review_id,actor_id,action) VALUES(r.id,auth.uid(),'review_followup');
 RETURN public.get_review_extensions(r.id);
END $$;

CREATE FUNCTION public.delete_review_followup(_review_id uuid,_expected_revision integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE r private.consultation_reviews; e private.review_extensions;
BEGIN
 IF _expected_revision IS NULL OR _expected_revision<0 THEN RAISE EXCEPTION 'Invalid revision'; END IF;
 -- The owner may delete their text even after a refund or administrative closure.
 SELECT * INTO r FROM private.consultation_reviews WHERE id=_review_id FOR UPDATE;
 IF auth.uid() IS NULL OR r.id IS NULL OR r.customer_id<>auth.uid() THEN RAISE EXCEPTION 'Not permitted'; END IF;
 SELECT * INTO e FROM private.review_extensions WHERE review_id=r.id;
 IF e.followup_body IS NULL THEN RETURN jsonb_build_object('deleted',true,'revision',COALESCE(e.revision,0)); END IF;
 IF e.revision<>_expected_revision THEN RAISE EXCEPTION 'Review revision conflict'; END IF;
 UPDATE private.review_extensions SET followup_body=NULL,followup_created_at=NULL,followup_updated_at=NULL,revision=revision+1,updated_at=now() WHERE review_id=r.id;
 INSERT INTO private.community_audit(review_id,actor_id,action) VALUES(r.id,auth.uid(),'review_followup_delete');
 RETURN jsonb_build_object('deleted',true,'revision',e.revision+1);
END $$;

CREATE FUNCTION public.set_review_helpful(_review_id uuid,_helpful boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE r private.consultation_reviews; previous boolean;
BEGIN
 IF auth.uid() IS NULL OR _helpful IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('daon:review-helpful:'||auth.uid()::text,0));
 SELECT * INTO r FROM private.consultation_reviews WHERE id=_review_id FOR UPDATE;
 IF r.id IS NULL OR r.deleted_at IS NOT NULL OR r.hidden_at IS NOT NULL OR r.customer_id=auth.uid()
  OR private.owns_tarotist(r.tarotist_id,auth.uid())
  OR NOT EXISTS(SELECT 1 FROM public.bookings b JOIN public.tarotists t ON t.id=b.tarotist_id WHERE b.id=r.booking_id AND b.payment_environment='live' AND t.is_active)
 THEN RAISE EXCEPTION 'Helpful action unavailable'; END IF;
 SELECT EXISTS(SELECT 1 FROM private.review_helpful WHERE review_id=r.id AND user_id=auth.uid()) INTO previous;
 IF previous IS DISTINCT FROM _helpful THEN
  IF (SELECT count(*) FROM private.community_audit WHERE actor_id=auth.uid() AND action='review_helpful' AND created_at>now()-interval '1 hour')>=120
  THEN RAISE EXCEPTION 'Helpful request limit exceeded'; END IF;
  IF _helpful THEN INSERT INTO private.review_helpful(review_id,user_id) VALUES(r.id,auth.uid());
  ELSE DELETE FROM private.review_helpful WHERE review_id=r.id AND user_id=auth.uid(); END IF;
  INSERT INTO private.community_audit(review_id,actor_id,action) VALUES(r.id,auth.uid(),'review_helpful');
 END IF;
 RETURN private.review_extension_json(r.id);
END $$;

CREATE FUNCTION public.list_tarotist_review_extensions(_tarotist_id uuid,_sort text DEFAULT 'latest',_page integer DEFAULT 1,
 _size integer DEFAULT 10,_concern text DEFAULT '',_style text DEFAULT '',_followup_only boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE base jsonb; items jsonb; matches bigint;
BEGIN
 IF _sort IS NULL OR _sort NOT IN('latest','highest','lowest','helpful','followup') OR _page IS NULL OR _page NOT BETWEEN 1 AND 10000
  OR _size IS NULL OR _size NOT BETWEEN 1 AND 20 OR _concern IS NULL OR _style IS NULL OR _followup_only IS NULL
  OR _concern NOT IN('','연애','직장','금전','가족','인간관계','기타') OR _style NOT IN('','차분한','직설적인','공감하는','구체적인') THEN RAISE EXCEPTION 'Invalid review query'; END IF;
 -- Reuse original aggregate semantics exactly; only the filtered item list changes.
 base:=public.list_tarotist_reviews(_tarotist_id,'latest',1,1);
 SELECT count(*) INTO matches FROM private.consultation_reviews r JOIN public.bookings b ON b.id=r.booking_id
 LEFT JOIN private.review_extensions e ON e.review_id=r.id
 WHERE r.tarotist_id=_tarotist_id AND r.deleted_at IS NULL AND r.hidden_at IS NULL AND b.payment_environment='live'
  AND (_concern='' OR _concern=ANY(e.concern_tags)) AND (_style='' OR _style=ANY(e.style_tags))
  AND (NOT _followup_only OR e.followup_body IS NOT NULL);
 SELECT COALESCE(jsonb_agg(private.public_review_json(q.r)||private.review_extension_json((q.r).id) ORDER BY q.position),'[]') INTO items FROM (
  SELECT r,row_number() OVER(ORDER BY CASE WHEN _sort='highest' THEN r.rating END DESC,
   CASE WHEN _sort='lowest' THEN r.rating END ASC,CASE WHEN _sort='helpful' THEN (SELECT count(*) FROM private.review_helpful h WHERE h.review_id=r.id) END DESC,
   CASE WHEN _sort='followup' THEN e.followup_updated_at END DESC NULLS LAST,r.created_at DESC,r.id DESC) position
  FROM private.consultation_reviews r JOIN public.bookings b ON b.id=r.booking_id LEFT JOIN private.review_extensions e ON e.review_id=r.id
  WHERE r.tarotist_id=_tarotist_id AND r.deleted_at IS NULL AND r.hidden_at IS NULL AND b.payment_environment='live'
   AND (_concern='' OR _concern=ANY(e.concern_tags)) AND (_style='' OR _style=ANY(e.style_tags)) AND (NOT _followup_only OR e.followup_body IS NOT NULL)
  ORDER BY position LIMIT _size OFFSET (_page-1)*_size
 ) q;
 RETURN jsonb_build_object('items',items,'stats',base->'stats','distribution',base->'distribution','matchingCount',matches,'page',_page,'size',_size);
END $$;

CREATE FUNCTION private.erase_deleted_review_extensions() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL THEN
  UPDATE private.review_extensions SET concern_tags='{}',style_tags='{}',followup_body=NULL,
   followup_created_at=NULL,followup_updated_at=NULL,revision=revision+1,updated_at=now() WHERE review_id=NEW.id;
  DELETE FROM private.review_helpful WHERE review_id=NEW.id;
 END IF;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION private.erase_deleted_review_extensions() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER erase_deleted_review_extensions AFTER UPDATE OF deleted_at ON private.consultation_reviews
 FOR EACH ROW EXECUTE FUNCTION private.erase_deleted_review_extensions();

REVOKE ALL ON FUNCTION public.get_review_extensions(uuid),public.save_review_metadata(uuid,text[],text[],integer),
 public.save_review_followup(uuid,text,integer),public.delete_review_followup(uuid,integer),public.set_review_helpful(uuid,boolean),
 public.list_tarotist_review_extensions(uuid,text,integer,integer,text,text,boolean) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.get_review_extensions(uuid),public.save_review_metadata(uuid,text[],text[],integer),
 public.save_review_followup(uuid,text,integer),public.delete_review_followup(uuid,integer),public.set_review_helpful(uuid,boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.list_tarotist_review_extensions(uuid,text,integer,integer,text,text,boolean) TO anon,authenticated;
COMMIT;
