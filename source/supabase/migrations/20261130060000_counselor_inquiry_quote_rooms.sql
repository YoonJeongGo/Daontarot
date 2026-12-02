-- Read-only work list of the current counselor's own quotations in enabled rooms.
BEGIN;
CREATE FUNCTION public.counselor_inquiry_quote_rooms(_counselor_id uuid, _page integer DEFAULT 1)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=auth.uid(); result jsonb;
BEGIN
  IF actor IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.tarotists WHERE id=_counselor_id AND user_id=actor
  ) THEN RAISE EXCEPTION 'INQUIRY_FORBIDDEN'; END IF;
  IF _page IS NULL OR _page<1 THEN RAISE EXCEPTION 'INQUIRY_INVALID'; END IF;
  WITH rooms AS MATERIALIZED (
    SELECT DISTINCT ON (q.room_id) q.room_id, q.title, q.created_at, q.status
    FROM private.inquiry_quote_rooms enabled
    JOIN private.inquiry_rooms r ON r.id=enabled.room_id
    JOIN public.tarotists t ON t.id=r.counselor_id AND t.user_id=actor
    JOIN private.inquiry_service_quotes q ON q.room_id=r.id AND q.offered_by=actor
    WHERE r.counselor_id=_counselor_id AND r.counselor_user_id=actor
    ORDER BY q.room_id,q.created_at DESC,q.id DESC
  ), counts AS (
    SELECT count(*) AS total,least(_page,greatest(1,(count(*)+9)/10)) AS page FROM rooms
  )
  SELECT jsonb_build_object('actorId',actor,'total',counts.total,'page',counts.page,
    'items',coalesce((SELECT jsonb_agg(jsonb_build_object('roomId',s.room_id,'title',s.title,
      'createdAt',s.created_at,'status',s.status) ORDER BY s.created_at DESC,s.room_id)
      FROM (SELECT * FROM rooms ORDER BY created_at DESC,room_id LIMIT 10
        OFFSET (SELECT (page-1)*10 FROM counts)) s),'[]'::jsonb))
    INTO result FROM counts;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.counselor_inquiry_quote_rooms(uuid,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.counselor_inquiry_quote_rooms(uuid,integer) TO authenticated;
COMMIT;
