-- SQL167: minimal public vacation projection from the existing events.
-- No schedule, subscription, booking, dispatch job or notification mutation.
BEGIN;
CREATE INDEX counselor_alert_public_vacation_windows
 ON private.counselor_alert_events(counselor_id,starts_at,ends_at,id)
 WHERE kind='return' AND published;

CREATE FUNCTION private.catalog_vacation_json(_counselor_id uuid,_as_of timestamptz)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER
SET search_path=pg_catalog,public,private,pg_temp AS $$
 WITH published AS (
  SELECT e.id,e.starts_at,e.ends_at
  FROM private.counselor_alert_events e
  WHERE e.counselor_id=_counselor_id AND e.kind='return' AND e.published
   AND EXISTS(SELECT 1 FROM public.tarotists t WHERE t.id=e.counselor_id AND t.is_active)
 ), boundaries AS (
  SELECT *,max(ends_at) OVER(ORDER BY starts_at,ends_at,id
   ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) prior_end FROM published
 ), grouped AS (
  SELECT *,sum(CASE WHEN prior_end IS NULL OR starts_at>prior_end THEN 1 ELSE 0 END)
   OVER(ORDER BY starts_at,ends_at,id ROWS UNBOUNDED PRECEDING) segment FROM boundaries
 ), windows AS (
  SELECT min(starts_at) starts_at,max(ends_at) ends_at FROM grouped GROUP BY segment
 ), chosen AS (
  SELECT starts_at,ends_at FROM windows WHERE ends_at>_as_of
  ORDER BY starts_at,ends_at LIMIT 1
 )
 SELECT jsonb_build_object(
  'state',CASE WHEN v.starts_at IS NULL THEN 'none' WHEN _as_of<v.starts_at THEN 'scheduled' ELSE 'active' END,
  'startsAt',v.starts_at,'endsAt',v.ends_at,'asOf',_as_of,
  'nextBoundary',CASE WHEN _as_of<v.starts_at THEN v.starts_at ELSE v.ends_at END)
 FROM (SELECT 1) anchor LEFT JOIN chosen v ON true
$$;
REVOKE ALL ON FUNCTION private.catalog_vacation_json(uuid,timestamptz) FROM PUBLIC,anon,authenticated,service_role;

-- The latest card definition (20261030040000 counselor coupons) is preserved apart
-- from this one new field. Public/detail/discovery/personal callers reuse it.
CREATE OR REPLACE FUNCTION private.catalog_card(_counselor_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
 SELECT jsonb_build_object(
  'id',t.id,'name',t.name,'title',t.title,'specialty',t.specialty,
  'photoUrl',CASE WHEN p.counselor_id IS NOT NULL THEN
      CASE WHEN p.photo_url<>'' AND private.catalog_safe_url(p.photo_url) THEN p.photo_url ELSE NULL END
    WHEN t.public_photo_url<>'' AND private.catalog_safe_url(t.public_photo_url) THEN t.public_photo_url ELSE NULL END,
  'price30min',t.price_30min,'region',COALESCE(p.region,''),'fields',COALESCE(p.fields,ARRAY['tarot']),
  'methods',COALESCE(p.methods,ARRAY['booking']),'concernTags',COALESCE(p.concern_tags,'{}'),
  'styleTags',COALESCE(p.style_tags,'{}'),'presence',private.public_presence_state(t.id),
  'todayAvailable',EXISTS(SELECT 1 FROM public.get_available_booking_slots(t.id,(now() AT TIME ZONE 'Asia/Seoul')::date,30) s WHERE s.available),
  'reviewCount',(SELECT count(*) FROM private.consultation_reviews r JOIN public.bookings b ON b.id=r.booking_id
    WHERE r.tarotist_id=t.id AND r.deleted_at IS NULL AND r.hidden_at IS NULL AND b.payment_environment='live'),
  'averageRating',(SELECT avg(r.rating) FROM private.consultation_reviews r JOIN public.bookings b ON b.id=r.booking_id
    WHERE r.tarotist_id=t.id AND r.deleted_at IS NULL AND r.hidden_at IS NULL AND b.payment_environment='live'),
  'createdAt',t.created_at,
  'vacation',private.catalog_vacation_json(t.id,statement_timestamp()),
  'coupon',(SELECT private.coupon_offer_json(o) FROM private.counselor_coupon_offers o WHERE o.counselor_id=t.id AND private.coupon_offer_visible(o) ORDER BY o.discount_amount DESC,o.policy_id LIMIT 1),
  'trialFlash',(SELECT f.card||jsonb_build_object('serverTime',statement_timestamp()) FROM private.trial_flash_public_rows(t.id) f
    WHERE f.phase IN('available','sold_out','scheduled')
    ORDER BY CASE f.phase WHEN 'available' THEN 1 WHEN 'sold_out' THEN 2 ELSE 3 END,f.ends_at,f.id LIMIT 1))
 FROM public.tarotists t LEFT JOIN private.catalog_profiles p ON p.counselor_id=t.id WHERE t.id=_counselor_id
$$;
-- CREATE OR REPLACE keeps the existing card owner and ACL; no grants broaden.

-- The home ranking/presence feed has its own public card DTO. Add vacation at
-- read time, including when ranking refresh failed and the old cache is used.
-- Cache payload, invalidation, ranking, expiry and scheduler behavior are intact.
CREATE OR REPLACE FUNCTION public.get_tarotist_discovery() RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE p private.community_policy; c private.community_rank_cache; result jsonb:='{}'; refreshed jsonb; online jsonb; expiry integer;
BEGIN
 SELECT * INTO p FROM private.community_policy WHERE singleton;
 FOR c IN SELECT * FROM private.community_rank_cache ORDER BY kind LOOP
   expiry:=CASE WHEN c.kind='hot' THEN p.hot_refresh_seconds ELSE p.top_refresh_seconds END;
   IF (c.dirty OR c.generated_at IS NULL OR c.generated_at<=now()-make_interval(secs=>expiry)) AND pg_try_advisory_xact_lock(hashtextextended('daon:rank:'||c.kind,0)) THEN
     BEGIN
       refreshed:=private.build_community_rankings(c.kind);
       UPDATE private.community_rank_cache SET payload=refreshed,generated_at=now(),dirty=false,error_code=NULL WHERE kind=c.kind RETURNING * INTO c;
     EXCEPTION WHEN OTHERS THEN
       UPDATE private.community_rank_cache SET error_code='ranking_refresh_failed' WHERE kind=c.kind RETURNING * INTO c;
     END;
   END IF;
   -- Always filter active counselors at read time, even with an old snapshot.
   SELECT COALESCE(jsonb_agg(e.value||jsonb_build_object('presence',private.public_presence_state(t.id),'vacation',private.catalog_vacation_json(t.id,statement_timestamp())) ORDER BY (e.value->>'rank')::integer),'[]') INTO refreshed
   FROM jsonb_array_elements(c.payload) e JOIN public.tarotists t ON t.id=(e.value->>'tarotistId')::uuid AND t.is_active;
   result:=result||jsonb_build_object(c.kind,jsonb_build_object('items',refreshed,'generatedAt',c.generated_at,'stale',c.dirty OR c.generated_at IS NULL OR c.generated_at<=now()-make_interval(secs=>expiry),'error',c.error_code));
 END LOOP;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('tarotistId',q.id,'name',q.name,'specialty',q.specialty,'photoUrl',q.public_photo_url,'presence',q.presence,'vacation',private.catalog_vacation_json(q.id,statement_timestamp())) ORDER BY q.name,q.id),'[]') INTO online
 FROM (SELECT t.*,private.public_presence_state(t.id) presence FROM public.tarotists t WHERE t.is_active) q WHERE q.presence IN ('online','away');
 RETURN result||jsonb_build_object('presence',online,'policy',jsonb_build_object('version',p.version,'hotDays',p.hot_days,'hotMinCustomers',p.hot_min_customers,
 'hotRefreshSeconds',p.hot_refresh_seconds,'topRefreshSeconds',p.top_refresh_seconds,'priorWeight',p.top_prior_weight,'topMinCustomers',p.top_min_customers,
 'refreshMode',CASE WHEN p.scheduler_registered THEN 'scheduled-and-on-read' ELSE 'on-read' END));
END $$;
-- Existing anon/authenticated execute grants and ownership are retained.
COMMIT;
