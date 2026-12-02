-- Preserve the existing event IDs, delivery receipts, consent, cron and grants.
-- A return becomes due at the end of the public connected vacation window.
BEGIN;

CREATE OR REPLACE FUNCTION private.dispatch_counselor_alerts()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog,public,private,pg_temp AS $$
DECLARE
  run_id uuid;
  candidate record;
  event private.counselor_alert_events;
  subscriber record;
  vacation jsonb;
  window_start timestamptz;
  window_end timestamptz;
  checked_at timestamptz;
  member_ids uuid[];
  terminal_already_processed boolean;
  notification_id uuid;
  processed_count integer := 0;
  delivered_count integer := 0;
  failure_count integer := 0;
  event_deliveries integer;
  processed_rows integer;
  failure_code text;
BEGIN
  INSERT INTO private.counselor_alert_runs(execution_role)
    VALUES (session_user) RETURNING id INTO run_id;

  -- Exclude deferred windows before LIMIT: inactive counselors and a long
  -- chain of ended constituent rows must not occupy a whole worker batch.
  -- Select the oldest due rows, then acquire counselor locks in stable order.
  FOR candidate IN
    SELECT due.id, due.counselor_id
    FROM (
      SELECT e.id, e.counselor_id, e.ends_at
      FROM private.counselor_alert_events e
      JOIN public.tarotists t ON t.id = e.counselor_id AND t.is_active
      WHERE e.published AND e.dispatched_at IS NULL AND e.ends_at <= now()
        AND (e.kind = 'flash_trial' OR (
          (private.catalog_vacation_json(e.counselor_id, e.starts_at)->>'endsAt')::timestamptz <= now()
          AND NOT EXISTS (
            SELECT 1 FROM private.counselor_alert_events v
            WHERE v.counselor_id = e.counselor_id AND v.published AND v.kind = 'return'
              AND v.starts_at <= now() AND now() < v.ends_at
          )
        ))
      ORDER BY e.ends_at, e.id LIMIT 100
    ) due
    ORDER BY due.counselor_id, due.ends_at, due.id
  LOOP
    EXIT WHEN processed_count >= 100;
    BEGIN
      -- Publication and subscription changes take this same counselor lock.
      PERFORM private.lock_tarotist_booking_policy(candidate.counselor_id);
      PERFORM 1 FROM public.tarotists
        WHERE id = candidate.counselor_id AND is_active FOR SHARE;
      IF NOT FOUND THEN CONTINUE; END IF;
      SELECT * INTO event FROM private.counselor_alert_events
        WHERE id = candidate.id AND published AND dispatched_at IS NULL FOR UPDATE;
      IF NOT FOUND OR event.ends_at > now() THEN CONTINUE; END IF;

      member_ids := ARRAY[event.id];
      terminal_already_processed := false;
      checked_at := now();
      IF event.kind = 'return' THEN
        checked_at := clock_timestamp();
        vacation := private.catalog_vacation_json(event.counselor_id, event.starts_at);
        window_start := (vacation->>'startsAt')::timestamptz;
        window_end := (vacation->>'endsAt')::timestamptz;
        IF vacation->>'state' IS DISTINCT FROM 'active' OR window_end > checked_at
          OR private.catalog_vacation_json(event.counselor_id, checked_at)->>'state' = 'active'
        THEN CONTINUE; END IF;

        -- SQL167 determines the bounds including nested and adjacent windows.
        -- The actual last published event supplies the existing deep link/key.
        -- A legacy terminal dispatch is already closed, even with zero receipts.
        SELECT array_agg(v.id ORDER BY v.ends_at DESC, v.id),
               bool_or(v.ends_at = window_end AND v.dispatched_at IS NOT NULL)
          INTO member_ids, terminal_already_processed
        FROM private.counselor_alert_events v
        WHERE v.counselor_id = event.counselor_id AND v.kind = 'return' AND v.published
          AND v.starts_at >= window_start AND v.ends_at <= window_end;
        SELECT * INTO STRICT event FROM private.counselor_alert_events WHERE id = member_ids[1];
      END IF;

      event_deliveries := 0;
      IF NOT terminal_already_processed THEN
        FOR subscriber IN
          SELECT s.owner_id FROM private.counselor_subscriptions s
          WHERE s.counselor_id = event.counselor_id AND s.kind = event.kind
            AND s.active AND s.active_since <= event.ends_at
            AND (event.kind = 'flash_trial' OR NOT EXISTS (
              SELECT 1 FROM private.counselor_alert_deliveries d
              WHERE d.event_id = ANY(member_ids) AND d.owner_id = s.owner_id
            ))
          FOR UPDATE
        LOOP
          INSERT INTO public.notifications(user_id,title,body,type,event_key,destination,created_at)
          VALUES (
            subscriber.owner_id,
            CASE WHEN event.kind = 'flash_trial' THEN '특가 알림 시험'
                 WHEN event.is_test THEN '시험 휴가가 끝났어요' ELSE '선생님의 휴가가 끝났어요' END,
            CASE WHEN event.kind = 'flash_trial' THEN '시험 알림입니다. 실제 판매나 할인은 시작되지 않았어요.'
                 ELSE '현재 예약 가능한 시간은 선생님 일정에서 확인해 주세요.' END,
            'counselor_alert', 'counselor-alert:' || event.id::text,
            '/counselor-events/' || event.id::text, checked_at
          )
          ON CONFLICT (user_id,event_key) WHERE event_key IS NOT NULL DO NOTHING
          RETURNING id INTO notification_id;
          IF notification_id IS NOT NULL THEN
            INSERT INTO private.counselor_alert_deliveries(event_id,owner_id,notification_id,created_at)
              VALUES (event.id,subscriber.owner_id,notification_id,checked_at) ON CONFLICT DO NOTHING;
            event_deliveries := event_deliveries + 1;
          END IF;
        END LOOP;
      END IF;

      -- Close the representative in the same transaction as its deliveries.
      -- Oversized historical windows can finish remaining audit rows next run;
      -- their closed terminal event prevents any further distribution.
      WITH closing AS (
        SELECT v.id FROM private.counselor_alert_events v
        WHERE v.id = ANY(member_ids) AND v.published AND v.dispatched_at IS NULL
        ORDER BY (v.id = event.id) DESC, v.ends_at, v.id LIMIT (100 - processed_count)
      ), closed AS (
        UPDATE private.counselor_alert_events v SET dispatched_at = checked_at
        FROM closing WHERE v.id = closing.id RETURNING v.id, v.revision
      )
      INSERT INTO private.counselor_alert_audit(event_id,action,revision,created_at)
        SELECT id,'dispatch',revision,checked_at FROM closed;
      GET DIAGNOSTICS processed_rows = ROW_COUNT;
      processed_count := processed_count + processed_rows;
      delivered_count := delivered_count + event_deliveries;
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS failure_code = RETURNED_SQLSTATE;
      failure_count := failure_count + 1;
    END;
  END LOOP;

  UPDATE private.counselor_alert_runs r
    SET finished_at = clock_timestamp(), processed = processed_count,
        delivered = delivered_count, failed = failure_count,
        last_error_code = failure_code
    WHERE r.id = run_id;
  RETURN jsonb_build_object('runId',run_id,'processed',processed_count,'delivered',delivered_count,'failed',failure_count);
END $$;

COMMIT;
