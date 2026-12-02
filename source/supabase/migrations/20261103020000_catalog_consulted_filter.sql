-- SQL165: caller-owned completed-consultation catalog filter.
-- Public RPCs, card projection, existing rows, ACLs and ranking policies are unchanged.
-- Personal history has no aggregate minimum/repeat count or 365-day window.
-- Historical completed_at=NULL rows remain eligible, as in review eligibility.
BEGIN;
CREATE FUNCTION public.list_my_catalog_counselors(_query jsonb DEFAULT '{}') RETURNS jsonb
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
 SELECT jsonb_build_object('actorId',actor,
  'items',COALESCE((SELECT jsonb_agg(card ORDER BY position) FROM ordered WHERE position>(pg-1)*sz AND position<=pg*sz),'[]'),
  'total',(SELECT count(*) FROM filtered),'page',pg,'size',sz,
  'regions',COALESCE((SELECT jsonb_agg(region ORDER BY region) FROM (SELECT DISTINCT card->>'region' region FROM cards WHERE card->>'region'<>'') r),'[]'),
  'concerns',COALESCE((SELECT jsonb_agg(tag ORDER BY tag) FROM (SELECT DISTINCT jsonb_array_elements_text(card->'concernTags') tag FROM cards) c),'[]')) INTO result;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.list_my_catalog_counselors(jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.list_my_catalog_counselors(jsonb) TO authenticated;
COMMIT;
