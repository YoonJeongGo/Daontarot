-- 122. In-app search composes existing catalog/forum/news reads and Q&A visibility.
-- No search log, public popularity metric, external index or service credentials.
BEGIN;
CREATE FUNCTION private.search_questions(_query text,_page integer) RETURNS jsonb
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 WITH eligible AS (
  SELECT q.* FROM private.qna_questions q WHERE private.qna_visible(q)
  AND NOT q.hidden AND q.status<>'draft' AND q.deleted_at IS NULL
  AND strpos(lower(q.title||' '||q.body),lower(_query))>0
 ), selected AS (SELECT * FROM eligible ORDER BY created_at DESC,id LIMIT 10 OFFSET (_page-1)*10)
 SELECT jsonb_build_object('items',COALESCE((SELECT jsonb_agg(private.qna_question_json(q) ORDER BY s.created_at DESC,s.id) FROM selected s JOIN private.qna_questions q ON q.id=s.id),'[]'::jsonb),
 'total',(SELECT count(*) FROM eligible),'page',_page,'size',10)
$$;
REVOKE ALL ON FUNCTION private.search_questions(text,integer) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.search_everywhere(_query text,_group text DEFAULT 'all',_page integer DEFAULT 1) RETURNS jsonb
 LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE term text;kind text;page_result jsonb;results jsonb:='[]';items jsonb;read_page integer;limit_items integer;news_term text;
BEGIN
 IF _query IS NULL OR char_length(_query)>80 OR _group IS NULL OR _group NOT IN ('all','counselors','community','questions','news')
 OR _page IS NULL OR _page NOT BETWEEN 1 AND 1000 OR (_group='all' AND _page<>1) THEN RAISE EXCEPTION 'SEARCH_INVALID';END IF;
 term:=btrim(_query);
 IF term='' THEN RETURN jsonb_build_object('query',term,'group',_group,'groups','[]'::jsonb);END IF;
 read_page:=CASE WHEN _group='all' THEN 1 ELSE _page END;
 limit_items:=CASE WHEN _group='all' THEN 3 ELSE 10 END;
 -- The existing news title filter uses ILIKE; escape wildcard syntax for literal input.
 news_term:=replace(replace(replace(term,E'\\',E'\\\\'),'%',E'\\%'),'_',E'\\_');
 FOREACH kind IN ARRAY ARRAY['counselors','community','questions','news'] LOOP
  IF _group<>'all' AND _group<>kind THEN CONTINUE;END IF;
  CASE kind
   WHEN 'counselors' THEN page_result:=public.list_catalog_counselors(jsonb_build_object('query',term,'page',read_page,'size',10));
   WHEN 'community' THEN page_result:=public.forum_list_posts('all','all','all','latest',term,read_page,'all');
   WHEN 'questions' THEN page_result:=private.search_questions(term,read_page);
   WHEN 'news' THEN page_result:=public.news_list_posts(news_term,read_page,false,NULL);
  END CASE;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id',entry->>'id',
   'title',CASE WHEN kind='counselors' THEN entry->>'name' ELSE entry->>'title' END,
   'summary',left(CASE WHEN kind='counselors' THEN concat_ws(' · ',entry->>'title',entry->>'specialty',NULLIF(entry->>'region','')) ELSE entry->>'body' END,180),
   'href',CASE kind WHEN 'counselors' THEN '/counselors/' WHEN 'community' THEN '/community/post/' WHEN 'questions' THEN '/questions/' ELSE '/news/' END||(entry->>'id'),
   'private',kind='questions' AND entry->>'visibility'='private') ORDER BY position),'[]'::jsonb) INTO items
  FROM jsonb_array_elements(page_result->'items') WITH ORDINALITY AS x(entry,position) WHERE position<=limit_items;
  results:=results||jsonb_build_array(jsonb_build_object('kind',kind,'items',items,'total',(page_result->>'total')::bigint,'page',read_page,'size',10));
 END LOOP;
 RETURN jsonb_build_object('query',term,'group',_group,'groups',results);
END $$;
REVOKE ALL ON FUNCTION public.search_everywhere(text,text,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.search_everywhere(text,text,integer) TO anon,authenticated;
COMMIT;
