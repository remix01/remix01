-- Cost limits for signed-in users, admins and automatic jobs. One ledger row per scope and
-- period (UTC day or month). The amounts come from the server (lib/ai/budget.ts).
-- Guests are not here: ai_guest_budget stays the only record of their cost.
-- Only the server (service_role) may read or call anything here.

CREATE TABLE IF NOT EXISTS public.ai_budget_periods (
  scope        text NOT NULL,                        -- 'users', 'user:<id>', 'system', 'job:<name>[:<admin id>]'
  period       text NOT NULL CHECK (period IN ('day', 'month')),
  starts_on    date NOT NULL,
  user_id      uuid REFERENCES public.profiles (id) ON DELETE CASCADE,
  reserved_usd numeric(12, 6) NOT NULL DEFAULT 0 CHECK (reserved_usd >= 0),
  cost_usd     numeric(12, 6) NOT NULL DEFAULT 0 CHECK (cost_usd >= 0),
  calls        integer NOT NULL DEFAULT 0,
  over_limit   integer NOT NULL DEFAULT 0,           -- calls that were, or in measuring would be, refused by this row
  PRIMARY KEY (scope, period, starts_on)
);
CREATE INDEX IF NOT EXISTS idx_ai_budget_periods_user ON public.ai_budget_periods (user_id) WHERE user_id IS NOT NULL;

-- One row per paid call, so that settling is exact, safe to repeat and counted on the day of the reservation.
CREATE TABLE IF NOT EXISTS public.ai_budget_calls (
  request_id   uuid PRIMARY KEY,
  created_at   timestamptz NOT NULL DEFAULT now(),
  day          date NOT NULL,
  scopes       text[] NOT NULL,
  user_id      uuid REFERENCES public.profiles (id) ON DELETE CASCADE,
  model        text NOT NULL,
  reserved_usd numeric(12, 6) NOT NULL CHECK (reserved_usd >= 0),
  cost_usd     numeric(12, 6) CHECK (cost_usd >= 0), -- NULL until settled; the reservation then still counts
  over_limit   text                                  -- the limit this call went over while measuring
);
CREATE INDEX IF NOT EXISTS idx_ai_budget_calls_day ON public.ai_budget_calls (day);
CREATE INDEX IF NOT EXISTS idx_ai_budget_calls_user ON public.ai_budget_calls (user_id) WHERE user_id IS NOT NULL;

ALTER TABLE public.ai_budget_periods ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_budget_calls ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ai_budget_periods, public.ai_budget_calls FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.ai_budget_periods, public.ai_budget_calls TO service_role;

-- Reserves the highest possible cost of a call in every scope at once.
-- p_limits: [{"scope", "day", "month", "calls"}], amounts in USD, calls per day, absent = no limit.
-- p_tier_limits: {"start": {"day", "month"}, …}; the plan is read here, not taken from the caller.
-- Returns NULL if the call is within all limits, otherwise the first limit it goes over ('users/day').
-- With p_enforce such a call is refused and nothing is reserved; without it, it is reserved and only marked.
CREATE OR REPLACE FUNCTION public.reserve_ai_budget(
  p_request_id  uuid,
  p_max_cost    numeric,
  p_limits      jsonb,
  p_enforce     boolean,
  p_model       text,
  p_user_id     uuid DEFAULT NULL,
  p_tier_limits jsonb DEFAULT NULL
) RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_day    date := (now() AT TIME ZONE 'UTC')::date;
  v_limits jsonb := p_limits;
  v_tier   text;
  v_item   record;
  v_row    public.ai_budget_periods;
  v_hit    text;
  v_hit_scope  text;
  v_hit_period text;
BEGIN
  IF p_request_id IS NULL OR p_max_cost IS NULL OR p_max_cost < 0 OR p_enforce IS NULL
     OR jsonb_typeof(p_limits) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'reserve_ai_budget: invalid arguments';
  END IF;

  IF p_user_id IS NOT NULL THEN
    SELECT lower(subscription_tier) INTO v_tier FROM public.profiles WHERE id = p_user_id;
    v_limits := v_limits || jsonb_build_array(
      coalesce(p_tier_limits -> v_tier, p_tier_limits -> 'start') || jsonb_build_object('scope', 'user:' || p_user_id));
  END IF;
  IF jsonb_array_length(v_limits) = 0 OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_limits) l WHERE l ->> 'scope' IS NULL) THEN
    RAISE EXCEPTION 'reserve_ai_budget: a call needs a scope';
  END IF;

  -- Always in the same order, so that concurrent calls wait for each other and never deadlock.
  FOR v_item IN
    SELECT l ->> 'scope' AS scope, p.period, p.starts_on,
           (l ->> p.period)::numeric AS max_usd,
           CASE WHEN p.period = 'day' THEN (l ->> 'calls')::integer END AS max_calls
      FROM jsonb_array_elements(v_limits) l,
           (VALUES ('day', v_day), ('month', date_trunc('month', v_day)::date)) AS p (period, starts_on)
     ORDER BY (l ->> 'scope') COLLATE "C", p.period
  LOOP
    INSERT INTO public.ai_budget_periods (scope, period, starts_on, user_id)
    VALUES (v_item.scope, v_item.period, v_item.starts_on,
            CASE WHEN v_item.scope = 'user:' || p_user_id THEN p_user_id END)
    ON CONFLICT DO NOTHING;

    SELECT * INTO v_row FROM public.ai_budget_periods
     WHERE scope = v_item.scope AND period = v_item.period AND starts_on = v_item.starts_on
       FOR UPDATE;

    IF v_hit IS NULL AND (v_row.cost_usd + v_row.reserved_usd + p_max_cost > v_item.max_usd
                          OR v_row.calls + 1 > v_item.max_calls) THEN
      v_hit_scope := v_item.scope;
      v_hit_period := v_item.period;
      v_hit := v_item.scope || '/' || v_item.period;
    END IF;
  END LOOP;

  IF v_hit IS NOT NULL THEN
    UPDATE public.ai_budget_periods SET over_limit = over_limit + 1
     WHERE scope = v_hit_scope AND period = v_hit_period
       AND starts_on = CASE v_hit_period WHEN 'day' THEN v_day ELSE date_trunc('month', v_day)::date END;
    IF p_enforce THEN
      RETURN v_hit;
    END IF;
  END IF;

  -- The primary key stops a repeated request id; the whole reservation is then undone.
  INSERT INTO public.ai_budget_calls (request_id, day, scopes, user_id, model, reserved_usd, over_limit)
  SELECT p_request_id, v_day, array_agg(l ->> 'scope'), p_user_id, p_model, p_max_cost, v_hit
    FROM jsonb_array_elements(v_limits) l;

  UPDATE public.ai_budget_periods
     SET reserved_usd = reserved_usd + p_max_cost, calls = calls + 1
   WHERE scope IN (SELECT l ->> 'scope' FROM jsonb_array_elements(v_limits) l)
     AND ((period = 'day' AND starts_on = v_day) OR (period = 'month' AND starts_on = date_trunc('month', v_day)::date));
  RETURN v_hit;
END;
$$;

-- Replaces the reservation with the actual cost. A second call does nothing.
CREATE OR REPLACE FUNCTION public.settle_ai_budget(p_request_id uuid, p_actual_cost numeric) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_call public.ai_budget_calls;
BEGIN
  UPDATE public.ai_budget_calls SET cost_usd = p_actual_cost
   WHERE request_id = p_request_id AND cost_usd IS NULL AND p_actual_cost IS NOT NULL
  RETURNING * INTO v_call;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  -- The same order of locks as in reserve_ai_budget
  PERFORM 1 FROM public.ai_budget_periods
    WHERE scope = ANY (v_call.scopes)
      AND ((period = 'day' AND starts_on = v_call.day) OR (period = 'month' AND starts_on = date_trunc('month', v_call.day)::date))
    ORDER BY scope COLLATE "C", period FOR UPDATE;
  UPDATE public.ai_budget_periods
     SET reserved_usd = reserved_usd - v_call.reserved_usd, cost_usd = cost_usd + p_actual_cost
   WHERE scope = ANY (v_call.scopes)
     AND ((period = 'day' AND starts_on = v_call.day) OR (period = 'month' AND starts_on = date_trunc('month', v_call.day)::date));
END;
$$;

REVOKE ALL ON FUNCTION public.reserve_ai_budget(uuid, numeric, jsonb, boolean, text, uuid, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.settle_ai_budget(uuid, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_ai_budget(uuid, numeric, jsonb, boolean, text, uuid, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.settle_ai_budget(uuid, numeric) TO service_role;
