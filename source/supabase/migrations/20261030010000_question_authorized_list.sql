BEGIN;
-- An anonymous all-list is exactly the public list. Authenticated viewers add
-- only their already-authorized private requests, never placeholders/counts for
-- other people's private requests. Existing caller checks and grants are kept.
CREATE OR REPLACE FUNCTION public.qwr_list(_scope text DEFAULT 'public',_kind text DEFAULT 'all',_status text DEFAULT 'all',_sort text DEFAULT 'recent',_page integer DEFAULT 1)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE a uuid:=auth.uid();ids uuid[];total integer;p integer;active_actor boolean;
BEGIN
 IF _scope IS NULL OR _scope NOT IN('all','public','mine','participating') OR _kind IS NULL OR _kind NOT IN('all','text','choice')
 OR _status IS NULL OR _status NOT IN('all','open','closed') OR _sort IS NULL OR _sort NOT IN('recent','deadline','answers')
 OR _page IS NULL OR _page NOT BETWEEN 1 AND 10000 THEN RAISE EXCEPTION 'QWF_INVALID';END IF;
 IF _scope IN('mine','participating') THEN PERFORM private.qwf_actor();END IF;
 active_actor:=a IS NOT NULL AND EXISTS(SELECT 1 FROM private.question_workflow_participants WHERE user_id=a AND active);
 SELECT array_agg(q.id ORDER BY CASE WHEN _sort='deadline' THEN q.deadline_at END ASC,
 CASE WHEN _sort='answers' THEN (SELECT count(*) FROM private.question_workflow_answers WHERE question_id=q.id) END DESC,q.created_at DESC,q.id)
 INTO ids FROM private.question_workflows q WHERE
 ((_scope IN('all','public') AND q.visibility='public' AND NOT q.hidden AND EXISTS(SELECT 1 FROM private.question_workflow_settings WHERE singleton AND allow_test)) OR
  (_scope='all' AND active_actor AND q.visibility='private' AND a IN(q.owner_id,q.counselor_user_id)) OR
  (_scope='mine' AND q.owner_id=a) OR
  (_scope='participating' AND (q.counselor_user_id=a OR EXISTS(SELECT 1 FROM private.question_workflow_members m WHERE m.question_id=q.id AND m.user_id=a))))
 AND (_kind='all' OR q.kind=_kind)
 AND (_status='all' OR (_status='closed' AND (q.status='closed' OR q.deadline_at<=now())) OR (_status='open' AND q.status<>'closed' AND q.deadline_at>now()));
 total:=COALESCE(cardinality(ids),0);p:=greatest(1,least(_page,greatest(1,ceil(total/20.0)::integer)));
 RETURN jsonb_build_object('actorId',a,'items',COALESCE((SELECT jsonb_agg(private.qwr_json(u.id) ORDER BY u.ord)
 FROM unnest(ids) WITH ORDINALITY u(id,ord) WHERE u.ord>(p-1)*20 AND u.ord<=p*20),'[]'::jsonb),'total',total,'page',p,'size',20);
END $$;
COMMIT;
