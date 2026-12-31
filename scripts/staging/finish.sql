-- Run once on staging after the migrations. Production has these by hand, outside the migrations.
-- Never run on production: the first statement stops it there.
DO $$ BEGIN
  IF to_regclass('public.profiles') IS NULL OR (SELECT count(*) FROM public.profiles) > 0 THEN
    RAISE EXCEPTION 'Only for an empty staging database';
  END IF;
END $$;

REVOKE EXECUTE ON FUNCTION public.expire_tasks(), public.f_ai_daily_usage_admin() FROM PUBLIC, anon, authenticated;

INSERT INTO storage.buckets (id, name, public) VALUES ('agent-uploads', 'agent-uploads', true) ON CONFLICT (id) DO NOTHING;

-- Left out on purpose: stripe-sync-worker (calls an external service)
SELECT cron.schedule('archive-ai-logs', '0 4 * * 0', 'SELECT archive_ai_usage_logs()');
SELECT cron.schedule('cleanup-alerts', '0 3 * * *', 'SELECT cleanup_old_alerts()');
SELECT cron.schedule('expire-povprasevanja', '0 2 * * *', 'SELECT check_expired_povprasevanja()');
SELECT cron.schedule('refresh-ai-analytics', '30 3 * * *', 'SELECT public.refresh_ai_analytics();');
SELECT cron.schedule('reset-ai-quota', '0 0 * * *', 'SELECT reset_daily_ai_quota()');
