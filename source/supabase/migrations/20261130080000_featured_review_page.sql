-- Locate a selected public review in the same filtered ordering and transaction snapshot as its page.
BEGIN;

CREATE FUNCTION private.review_library_page(
  _tarotist_id uuid DEFAULT NULL,
  _mode text DEFAULT 'all',
  _concern text DEFAULT '',
  _page integer DEFAULT 1,
  _size integer DEFAULT 10,
  _style text DEFAULT '',
  _review_id uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE items jsonb; total bigint; style_counts jsonb; resolved_page integer;
BEGIN
  IF (_review_id IS NOT NULL AND _tarotist_id IS NULL) OR _mode IS NULL OR _mode NOT IN ('all','helpful','followup')
    OR _concern IS NULL OR _concern NOT IN ('','연애','직장','금전','가족','인간관계','기타')
    OR _style IS NULL OR _style NOT IN ('','차분한','직설적인','공감하는','구체적인')
    OR _page IS NULL OR _page NOT BETWEEN 1 AND 10000
    OR _size IS NULL OR _size NOT BETWEEN 1 AND 20
  THEN RAISE EXCEPTION 'Invalid review library query'; END IF;

  WITH available AS MATERIALIZED (
    SELECT r,e.followup_created_at,e.style_tags,
      (SELECT count(*) FROM private.review_helpful h WHERE h.review_id=r.id) votes,
      t.name
    FROM private.consultation_reviews r
    JOIN public.bookings b ON b.id=r.booking_id
    JOIN public.tarotists t ON t.id=r.tarotist_id
    LEFT JOIN private.review_extensions e ON e.review_id=r.id
    WHERE t.is_active AND r.hidden_at IS NULL AND r.deleted_at IS NULL
      AND b.payment_environment='live'
      AND (_tarotist_id IS NULL OR r.tarotist_id=_tarotist_id)
      AND (_concern='' OR _concern=ANY(e.concern_tags))
      AND (_mode<>'followup' OR e.followup_body IS NOT NULL)
  ), filtered AS MATERIALIZED (
    SELECT * FROM available WHERE _mode<>'helpful' OR votes>=1
  ), selected AS MATERIALIZED (
    SELECT * FROM filtered WHERE _style='' OR _style=ANY(style_tags)
  ), numbered AS MATERIALIZED (
    SELECT *,row_number() OVER (
      ORDER BY CASE WHEN _mode='helpful' THEN votes END DESC,
        CASE WHEN _mode='followup' THEN followup_created_at END DESC NULLS LAST,
        (r).created_at DESC,(r).id DESC
    ) position FROM selected
  ), page_number AS (
    SELECT COALESCE((
      SELECT ((position - 1) / _size + 1)::integer FROM numbered
      WHERE _review_id IS NOT NULL AND (r).id = _review_id AND position <= _size * 10000
    ), _page) AS page
  ), page_rows AS (
    SELECT * FROM numbered ORDER BY position LIMIT _size OFFSET ((SELECT page FROM page_number)-1)*_size
  )
  SELECT (SELECT count(*) FROM selected),
    COALESCE(jsonb_agg(
      private.public_review_json(p.r)||private.review_extension_json((p.r).id)||
      jsonb_build_object('tarotistId',(p.r).tarotist_id,'tarotistName',p.name)
      ORDER BY p.position
    ),'[]'),
    -- Facet counts use every other active filter, before selected style/page.
    -- ANY counts each review once per tag, including a multi-tag review.
    (SELECT jsonb_build_object('all',count(*),'styles',jsonb_build_object(
      '차분한',count(*) FILTER (WHERE '차분한'=ANY(style_tags)),
      '직설적인',count(*) FILTER (WHERE '직설적인'=ANY(style_tags)),
      '공감하는',count(*) FILTER (WHERE '공감하는'=ANY(style_tags)),
      '구체적인',count(*) FILTER (WHERE '구체적인'=ANY(style_tags))
    )) FROM filtered),
    (SELECT page FROM page_number)
    INTO total,items,style_counts,resolved_page FROM page_rows p;
  RETURN jsonb_build_object('items',items,'total',total,'page',resolved_page,'size',_size,
    'styleCounts',style_counts);
END $$;

REVOKE ALL ON FUNCTION private.review_library_page(uuid,text,text,integer,integer,text,uuid)
  FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.list_review_library_v2(
  _tarotist_id uuid DEFAULT NULL, _mode text DEFAULT 'all', _concern text DEFAULT '',
  _page integer DEFAULT 1, _size integer DEFAULT 10, _style text DEFAULT ''
) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER
SET search_path=pg_catalog,public,private,pg_temp AS $$
  SELECT private.review_library_page(_tarotist_id,_mode,_concern,_page,_size,_style,NULL)
$$;

CREATE FUNCTION public.list_featured_review_page(
  _tarotist_id uuid, _mode text, _concern text, _page integer, _size integer, _style text,
  _review_id uuid
) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER
SET search_path=pg_catalog,public,private,pg_temp AS $$
  SELECT private.review_library_page(_tarotist_id,_mode,_concern,_page,_size,_style,_review_id)
$$;
REVOKE ALL ON FUNCTION public.list_featured_review_page(uuid,text,text,integer,integer,text,uuid)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.list_featured_review_page(uuid,text,text,integer,integer,text,uuid)
  TO anon,authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
