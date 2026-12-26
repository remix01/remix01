-- Daily AI budget for visitors who are not signed in. Their calls cannot go to
-- ai_usage_logs (user_id is required there). No IP address or message text is stored.
-- Days are UTC. Only the server (service_role) may read or call anything here.

CREATE TABLE IF NOT EXISTS public.ai_guest_budget (
  day          date PRIMARY KEY,
  reserved_usd numeric(12, 6) NOT NULL DEFAULT 0 CHECK (reserved_usd >= 0),
  cost_usd     numeric(12, 6) NOT NULL DEFAULT 0 CHECK (cost_usd >= 0),
  calls        integer NOT NULL DEFAULT 0
);

-- One row per reservation, so that settling is exact, safe to repeat and
-- counted on the day of the reservation even after midnight.
CREATE TABLE IF NOT EXISTS public.ai_guest_calls (
  request_id   uuid PRIMARY KEY,
  day          date NOT NULL,
  reserved_usd numeric(12, 6) NOT NULL CHECK (reserved_usd >= 0),
  cost_usd     numeric(12, 6) CHECK (cost_usd >= 0), -- NULL until settled
  model        text NOT NULL,
  intent       text
);
CREATE INDEX IF NOT EXISTS idx_ai_guest_calls_day ON public.ai_guest_calls (day);

ALTER TABLE public.ai_guest_budget ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_guest_calls ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ai_guest_budget, public.ai_guest_calls FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.ai_guest_budget, public.ai_guest_calls TO service_role;

-- Reserves the highest possible cost of a call. Returns false, and reserves
-- nothing, if spent + reserved + this call would exceed the daily limit.
CREATE OR REPLACE FUNCTION public.reserve_guest_budget(
  p_request_id uuid,
  p_max_cost numeric,
  p_daily_limit numeric,
  p_model text,
  p_intent text DEFAULT NULL
) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_day date := (now() AT TIME ZONE 'UTC')::date;
BEGIN
  IF p_max_cost IS NULL OR p_max_cost < 0 OR p_daily_limit IS NULL THEN
    RETURN false;
  END IF;

  INSERT INTO public.ai_guest_budget (day) VALUES (v_day) ON CONFLICT (day) DO NOTHING;

  -- The row lock makes concurrent reservations wait for each other.
  UPDATE public.ai_guest_budget
     SET reserved_usd = reserved_usd + p_max_cost,
         calls = calls + 1
   WHERE day = v_day
     AND cost_usd + reserved_usd + p_max_cost <= p_daily_limit;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  INSERT INTO public.ai_guest_calls (request_id, day, reserved_usd, model, intent)
  VALUES (p_request_id, v_day, p_max_cost, p_model, p_intent);
  RETURN true;
END;
$$;

-- Replaces the reservation with the actual cost. A second call does nothing.
CREATE OR REPLACE FUNCTION public.settle_guest_budget(
  p_request_id uuid,
  p_actual_cost numeric
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_call public.ai_guest_calls;
BEGIN
  UPDATE public.ai_guest_calls
     SET cost_usd = p_actual_cost
   WHERE request_id = p_request_id AND cost_usd IS NULL AND p_actual_cost IS NOT NULL
  RETURNING * INTO v_call;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  UPDATE public.ai_guest_budget
     SET reserved_usd = reserved_usd - v_call.reserved_usd,
         cost_usd = cost_usd + p_actual_cost
   WHERE day = v_call.day;
END;
$$;

REVOKE ALL ON FUNCTION public.reserve_guest_budget(uuid, numeric, numeric, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.settle_guest_budget(uuid, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_guest_budget(uuid, numeric, numeric, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.settle_guest_budget(uuid, numeric) TO service_role;
