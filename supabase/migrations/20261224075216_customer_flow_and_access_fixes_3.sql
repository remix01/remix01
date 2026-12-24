DO $$
DECLARE
  f regprocedure;
BEGIN
  FOR f IN
    SELECT p.oid::regprocedure
    FROM pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace
      AND p.prosecdef
      AND p.proname IN (
        'accept_task', 'assign_task', 'claim_task', 'complete_task', 'start_task',
        'expire_task', 'expire_tasks', 'expire_lead_assignment', 'mark_lead_responded',
        'increment_active_leads', 'increment_daily_leads',
        'escrow_auto_release', 'log_escrow_action',
        'archive_ai_usage_logs', 'cleanup_old_alerts', 'check_expired_povprasevanja',
        'refresh_ai_analytics', 'reset_daily_ai_quota', 'upsert_agent_cost_summary',
        'filter_tasks', 'hybrid_search_tasks',
        'github_create_file', 'github_create_file_direct'
      )
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION public.publish_task(p_task_id uuid, p_actor_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF coalesce(auth.role(), '') <> 'service_role' AND NOT public.is_admin() THEN
    IF auth.uid() IS NULL
       OR p_actor_id IS DISTINCT FROM auth.uid()
       OR NOT EXISTS (
         SELECT 1 FROM tasks
         WHERE id = p_task_id AND auth.uid() IN (created_by, customer_id)
       ) THEN
      RAISE EXCEPTION 'Nimate dostopa do te naloge' USING ERRCODE = '42501';
    END IF;
  END IF;

  UPDATE tasks SET status = 'published', published_at = now()
    WHERE id = p_task_id AND status = 'created';
  INSERT INTO task_events(task_id, event_type, actor_id)
    VALUES (p_task_id, 'published', p_actor_id);
END;
$$;

REVOKE ALL ON FUNCTION public.publish_task(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.publish_task(uuid, uuid) TO authenticated, service_role;;
