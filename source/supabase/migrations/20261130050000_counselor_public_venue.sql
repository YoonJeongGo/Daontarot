BEGIN;

-- Public directions are authored independently from private application addresses.
CREATE TABLE private.counselor_venue_notes (
  counselor_id uuid PRIMARY KEY REFERENCES public.tarotists(id),
  draft text NOT NULL DEFAULT '' CHECK (char_length(draft) <= 200 AND draft !~ '[[:cntrl:]<>]'),
  published text CHECK (char_length(published) BETWEEN 1 AND 200 AND published !~ '[[:cntrl:]<>]'),
  revision integer NOT NULL CHECK (revision > 0),
  updated_by uuid NOT NULL REFERENCES auth.users(id)
);
ALTER TABLE private.counselor_venue_notes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.counselor_venue_notes FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.get_managed_counselor_venue(_counselor_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=auth.uid(); venue private.counselor_venue_notes;
BEGIN
 IF actor IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
 IF NOT EXISTS (SELECT 1 FROM public.tarotists t WHERE t.id=_counselor_id
                AND (t.user_id=actor OR private.has_role(actor,'admin')))
 THEN RAISE EXCEPTION 'Counselor management access required'; END IF;
 SELECT * INTO venue FROM private.counselor_venue_notes WHERE counselor_id=_counselor_id;
 RETURN jsonb_build_object('actorId',actor,'counselorId',_counselor_id,
   'draft',coalesce(venue.draft,''),'published',venue.published,'revision',coalesce(venue.revision,0));
END $$;

CREATE FUNCTION public.change_counselor_venue(_counselor_id uuid,_action text,_revision integer,_draft text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=auth.uid(); venue private.counselor_venue_notes; new_draft text; new_public text;
BEGIN
 IF actor IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
 PERFORM 1 FROM public.tarotists t WHERE t.id=_counselor_id
   AND (t.user_id=actor OR private.has_role(actor,'admin')) FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Counselor management access required'; END IF;
 IF _action IS NULL OR _action NOT IN ('save','publish','withdraw') OR _revision IS NULL OR _revision<0
  OR (_action='save' AND (_draft IS NULL OR char_length(_draft)>200 OR _draft ~ '[[:cntrl:]<>]'))
  OR (_action<>'save' AND _draft IS NOT NULL) THEN RAISE EXCEPTION 'Invalid settings'; END IF;
 SELECT * INTO venue FROM private.counselor_venue_notes WHERE counselor_id=_counselor_id;
 IF coalesce(venue.revision,0)<>_revision THEN RAISE EXCEPTION 'Venue changed; reload'; END IF;
 new_draft:=CASE WHEN _action='save' THEN btrim(_draft) ELSE coalesce(venue.draft,'') END;
 IF _action='publish' AND (new_draft='' OR new_draft!~'[^[:space:]]') THEN RAISE EXCEPTION 'Invalid settings'; END IF;
 new_public:=CASE _action WHEN 'publish' THEN new_draft WHEN 'withdraw' THEN NULL ELSE venue.published END;
 IF new_draft IS DISTINCT FROM coalesce(venue.draft,'') OR new_public IS DISTINCT FROM venue.published THEN
   INSERT INTO private.counselor_venue_notes(counselor_id,draft,published,revision,updated_by)
   VALUES(_counselor_id,new_draft,new_public,_revision+1,actor)
   ON CONFLICT(counselor_id) DO UPDATE SET draft=excluded.draft,published=excluded.published,
     revision=excluded.revision,updated_by=excluded.updated_by;
 END IF;
 RETURN public.get_managed_counselor_venue(_counselor_id);
END $$;

-- Retain the active-profile guard and the existing moderated link projection.
CREATE OR REPLACE FUNCTION public.get_catalog_counselor(_counselor_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE result jsonb;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.tarotists WHERE id=_counselor_id AND is_active) THEN RAISE EXCEPTION 'Counselor unavailable'; END IF;
 SELECT private.catalog_card(t.id)||jsonb_build_object('introduction',COALESCE(p.introduction,t.bio,''),
  'cases',COALESCE(p.cases,'[]'),'blogLinks',private.catalog_link_projection(t.id,false),'updatedAt',p.updated_at,
  'venueNote',v.published) INTO result
 FROM public.tarotists t LEFT JOIN private.catalog_profiles p ON p.counselor_id=t.id
 LEFT JOIN private.counselor_venue_notes v ON v.counselor_id=t.id WHERE t.id=_counselor_id AND t.is_active;
 RETURN result;
END $$;

REVOKE ALL ON FUNCTION public.get_managed_counselor_venue(uuid),public.change_counselor_venue(uuid,text,integer,text)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.get_managed_counselor_venue(uuid),public.change_counselor_venue(uuid,text,integer,text) TO authenticated;
COMMIT;
