-- 147. Separate the loop record from SQL table aliases in the successful list path.
-- Same signature/security/ACL; no eligibility or inventory policy changes.
BEGIN;
CREATE OR REPLACE FUNCTION public.trial_flash_list(_page integer DEFAULT 1,_mine boolean DEFAULT false) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE a uuid:=private.trial_flash_actor();sale_row record;items jsonb;total integer;pg integer;BEGIN
 IF _page IS NULL OR _page<1 OR _page>10000 OR _mine IS NULL THEN RAISE EXCEPTION 'FLASH_INVALID';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('trial-flash-inventory',0));
 FOR sale_row IN SELECT id FROM private.trial_flash_sales WHERE published OR id IN(SELECT sale_id FROM private.trial_flash_claims WHERE owner_id=a) ORDER BY id LOOP PERFORM private.trial_flash_sync(sale_row.id);END LOOP;
 IF _mine THEN
  SELECT count(*) INTO total FROM private.trial_flash_claims WHERE owner_id=a;pg:=least(_page,greatest(1,(total+19)/20));
  SELECT COALESCE(jsonb_agg(private.trial_flash_claim_json(id,a) ORDER BY created_at DESC,id),'[]') INTO items FROM(SELECT id,created_at FROM private.trial_flash_claims WHERE owner_id=a ORDER BY created_at DESC,id LIMIT 20 OFFSET(pg-1)*20)c;
 ELSE
  SELECT count(*) INTO total FROM private.trial_flash_sales s JOIN public.tarotists t ON t.id=s.counselor_id WHERE s.published AND t.is_active;pg:=least(_page,greatest(1,(total+19)/20));
  SELECT COALESCE(jsonb_agg(private.trial_flash_json(id) ORDER BY created_at DESC,id),'[]') INTO items FROM(SELECT s.id,s.created_at FROM private.trial_flash_sales s JOIN public.tarotists t ON t.id=s.counselor_id WHERE s.published AND t.is_active ORDER BY s.created_at DESC,s.id LIMIT 20 OFFSET(pg-1)*20)c;
 END IF;
 RETURN jsonb_build_object('actorId',a,'items',items,'total',total,'page',pg,'size',20,'serverTime',clock_timestamp(),'testMode',true);END $$;
COMMIT;
