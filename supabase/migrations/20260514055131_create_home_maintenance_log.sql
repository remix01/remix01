CREATE TABLE IF NOT EXISTS public.home_maintenance_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  event_name TEXT NOT NULL,
  performed_at DATE NOT NULL,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_home_maintenance_log_user
  ON public.home_maintenance_log(user_id, performed_at DESC);

ALTER TABLE public.home_maintenance_log ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can manage own home maintenance logs"
  ON public.home_maintenance_log FOR ALL
  TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());;
