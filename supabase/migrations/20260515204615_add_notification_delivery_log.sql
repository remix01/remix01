
-- Tracks every notification delivery attempt per channel
-- Used by admin /api/admin/notifications endpoint for observability
CREATE TABLE IF NOT EXISTS notification_delivery_log (
  id              uuid        DEFAULT gen_random_uuid() PRIMARY KEY,
  correlation_id  text        NOT NULL,
  user_id         uuid        REFERENCES auth.users(id) ON DELETE CASCADE,
  channel         text        NOT NULL CHECK (channel IN ('in_app', 'push', 'email')),
  status          text        NOT NULL CHECK (status IN ('success', 'failed', 'retry_exhausted')),
  attempt_count   int         NOT NULL DEFAULT 1,
  last_error      text,
  metadata        jsonb       DEFAULT '{}'::jsonb,
  created_at      timestamptz DEFAULT now()
);

CREATE INDEX idx_ndl_correlation   ON notification_delivery_log (correlation_id);
CREATE INDEX idx_ndl_user_status   ON notification_delivery_log (user_id, status);
CREATE INDEX idx_ndl_created_at    ON notification_delivery_log (created_at DESC);
CREATE INDEX idx_ndl_status        ON notification_delivery_log (status, created_at DESC);

-- RLS: admins via service role only
ALTER TABLE notification_delivery_log ENABLE ROW LEVEL SECURITY;
CREATE POLICY "service_role_full_access" ON notification_delivery_log
  USING (true) WITH CHECK (true);
