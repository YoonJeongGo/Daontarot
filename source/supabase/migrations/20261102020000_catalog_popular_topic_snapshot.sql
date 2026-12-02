-- Add server calculation time to the existing fixed-topic public projection.
-- Preserve seven Korean dates, five distinct members, private raw records and ACL.
CREATE OR REPLACE FUNCTION public.get_catalog_popular_topics() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
 WITH boundary AS (
   SELECT statement_timestamp() AS computed_at,
          (statement_timestamp() AT TIME ZONE 'Asia/Seoul')::date AS window_end
 ), selected AS (
   SELECT s.topic,count(DISTINCT s.user_id) AS members
   FROM private.catalog_topic_selections s CROSS JOIN boundary b
   WHERE s.selected_on BETWEEN b.window_end-6 AND b.window_end
     AND s.topic IN ('연애','관계','진로','가족','금전','마음')
   GROUP BY s.topic HAVING count(DISTINCT s.user_id)>=5
 )
 SELECT jsonb_build_object(
   'days',7,'minimumMembers',5,
   'computedAt',b.computed_at,
   'windowStart',to_char(b.window_end-6,'YYYY-MM-DD'),
   'windowEnd',to_char(b.window_end,'YYYY-MM-DD'),
   'timeZone','Asia/Seoul',
   'items',COALESCE((SELECT jsonb_agg(jsonb_build_object('topic',topic) ORDER BY members DESC,topic) FROM selected),'[]'::jsonb)
 ) FROM boundary b
$$;
