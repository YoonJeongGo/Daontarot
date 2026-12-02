-- Display-only projection. No booking/review timestamps, writes, ratings or rankings change.
-- One day means a full 86,400 elapsed seconds between actual completion and FIRST writing.
-- It is not a KST calendar-date difference or time since the current visit.
-- Unknown, non-finite, future, or reversed timestamps yield NULL, never invented zero days.
BEGIN;

CREATE FUNCTION private.review_elapsed_days(_completed timestamptz, _written timestamptz, _as_of timestamptz)
RETURNS integer LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN _completed IS NOT NULL AND _written IS NOT NULL AND _as_of IS NOT NULL
   AND isfinite(_completed) AND isfinite(_written) AND isfinite(_as_of)
   AND _completed<=_written AND _written<=_as_of
 THEN floor(extract(epoch FROM (_written-_completed))/86400)::integer ELSE NULL END
$$;
REVOKE ALL ON FUNCTION private.review_elapsed_days(timestamptz,timestamptz,timestamptz) FROM PUBLIC,anon,authenticated,service_role;

-- Existing public and caller-private list functions retain their visibility guards.
-- SECURITY INVOKER and the existing private ACL are retained by CREATE OR REPLACE.
CREATE OR REPLACE FUNCTION private.public_review_json(r private.consultation_reviews)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=public,pg_temp AS $$
 SELECT jsonb_build_object('id',r.id,'publicAlias','상담고객 '||left(replace(r.id::text,'-',''),6),
  'rating',r.rating,'body',COALESCE(r.body,''),'createdAt',r.created_at,'reply',r.reply,'repliedAt',r.replied_at,
  'consultationElapsed',jsonb_build_object('basis','elapsed_24h',
   'reviewDays',private.review_elapsed_days(b.completed_at,r.created_at,statement_timestamp()),
   'followupDays',CASE WHEN e.followup_body IS NOT NULL THEN private.review_elapsed_days(b.completed_at,e.followup_created_at,statement_timestamp()) ELSE NULL END))
 FROM public.bookings b LEFT JOIN private.review_extensions e ON e.review_id=r.id WHERE b.id=r.booking_id
$$;
COMMIT;
