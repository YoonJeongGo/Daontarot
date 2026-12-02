-- Additive read paths. Existing review writes, moderation, aggregates and ranking
-- policy are unchanged. Caller identity is never accepted as an input argument.
BEGIN;

CREATE FUNCTION public.list_my_consultation_reviews(_filter text DEFAULT 'all', _page integer DEFAULT 1, _size integer DEFAULT 10)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE actor uuid:=auth.uid(); items jsonb; total bigint;
BEGIN
 IF actor IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
 IF _filter IS NULL OR _filter NOT IN ('all','followup','hidden') OR _page IS NULL OR _page NOT BETWEEN 1 AND 10000
  OR _size IS NULL OR _size NOT BETWEEN 1 AND 20 THEN RAISE EXCEPTION 'Invalid review library query'; END IF;
 SELECT count(*) INTO total FROM private.consultation_reviews r
 JOIN public.bookings b ON b.id=r.booking_id LEFT JOIN private.review_extensions e ON e.review_id=r.id
 WHERE r.customer_id=actor AND b.user_id=actor AND r.deleted_at IS NULL AND b.payment_environment='live'
  AND (_filter<>'hidden' OR r.hidden_at IS NOT NULL) AND (_filter<>'followup' OR e.followup_body IS NOT NULL);
 SELECT COALESCE(jsonb_agg(q.item ORDER BY q.created_at DESC,q.id DESC),'[]') INTO items FROM (
  SELECT r.id,r.created_at,private.public_review_json(r)||private.review_extension_json(r.id)||jsonb_build_object(
   'bookingId',r.booking_id,'tarotistId',r.tarotist_id,'tarotistName',t.name,'tarotistActive',t.is_active,
   'hidden',r.hidden_at IS NOT NULL,'canEdit',b.status='completed' AND
    ((b.booking_date+b.booking_time+b.duration_min*interval '1 minute') AT TIME ZONE 'Asia/Seoul')<=statement_timestamp()
   ) item
  FROM private.consultation_reviews r JOIN public.bookings b ON b.id=r.booking_id
  JOIN public.tarotists t ON t.id=r.tarotist_id LEFT JOIN private.review_extensions e ON e.review_id=r.id
  WHERE r.customer_id=actor AND b.user_id=actor AND r.deleted_at IS NULL AND b.payment_environment='live'
   AND (_filter<>'hidden' OR r.hidden_at IS NOT NULL) AND (_filter<>'followup' OR e.followup_body IS NOT NULL)
  ORDER BY r.created_at DESC,r.id DESC LIMIT _size OFFSET (_page-1)*_size
 ) q;
 RETURN jsonb_build_object('items',items,'total',total,'page',_page,'size',_size);
END $$;

CREATE FUNCTION public.list_review_library(_tarotist_id uuid DEFAULT NULL,_mode text DEFAULT 'all',_concern text DEFAULT '',_page integer DEFAULT 1,_size integer DEFAULT 10)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE items jsonb; total bigint;
BEGIN
 IF _mode IS NULL OR _mode NOT IN ('all','helpful','followup') OR _concern IS NULL OR _concern NOT IN ('','연애','직장','금전','가족','인간관계','기타')
  OR _page IS NULL OR _page NOT BETWEEN 1 AND 10000 OR _size IS NULL OR _size NOT BETWEEN 1 AND 20 THEN RAISE EXCEPTION 'Invalid review library query'; END IF;
 WITH available AS MATERIALIZED (
  SELECT r,e.followup_created_at,(SELECT count(*) FROM private.review_helpful h WHERE h.review_id=r.id) votes,t.name
  FROM private.consultation_reviews r JOIN public.bookings b ON b.id=r.booking_id
  JOIN public.tarotists t ON t.id=r.tarotist_id LEFT JOIN private.review_extensions e ON e.review_id=r.id
  WHERE t.is_active AND r.hidden_at IS NULL AND r.deleted_at IS NULL AND b.payment_environment='live'
   AND (_tarotist_id IS NULL OR r.tarotist_id=_tarotist_id) AND (_concern='' OR _concern=ANY(e.concern_tags))
   AND (_mode<>'followup' OR e.followup_body IS NOT NULL)
 ), filtered AS MATERIALIZED (
  SELECT * FROM available WHERE _mode<>'helpful' OR votes>=1
 ), numbered AS (
  SELECT *,row_number() OVER (ORDER BY CASE WHEN _mode='helpful' THEN votes END DESC,
   CASE WHEN _mode='followup' THEN followup_created_at END DESC NULLS LAST,(r).created_at DESC,(r).id DESC) position FROM filtered
 ), page_rows AS (
  SELECT * FROM numbered ORDER BY position LIMIT _size OFFSET (_page-1)*_size
 )
 SELECT (SELECT count(*) FROM filtered),COALESCE(jsonb_agg(private.public_review_json(p.r)||private.review_extension_json((p.r).id)||
  jsonb_build_object('tarotistId',(p.r).tarotist_id,'tarotistName',p.name) ORDER BY p.position),'[]') INTO total,items FROM page_rows p;
 RETURN jsonb_build_object('items',items,'total',total,'page',_page,'size',_size);
END $$;

REVOKE ALL ON FUNCTION public.list_my_consultation_reviews(text,integer,integer),public.list_review_library(uuid,text,text,integer,integer)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.list_my_consultation_reviews(text,integer,integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.list_review_library(uuid,text,text,integer,integer) TO anon,authenticated;
COMMIT;
