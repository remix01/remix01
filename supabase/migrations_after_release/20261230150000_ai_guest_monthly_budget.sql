-- Monthly limit for all visitors together, on top of the daily one (docs/AI_BUDGETS.md).
-- It uses the existing rows of ai_guest_budget; reserve_guest_budget itself stays as it is.
-- The application calls this only with AI_BUDGET_MODE=enforce. Months are UTC.

-- Returns 'reserved', or the limit that would be exceeded: 'day' or 'month'.
CREATE OR REPLACE FUNCTION public.reserve_guest_budget_monthly(
  p_request_id uuid,
  p_max_cost numeric,
  p_daily_limit numeric,
  p_monthly_limit numeric,
  p_model text,
  p_intent text DEFAULT NULL
) RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_month date := date_trunc('month', now() AT TIME ZONE 'UTC')::date;
  v_used numeric;
BEGIN
  IF p_max_cost IS NULL OR p_max_cost < 0 OR p_daily_limit IS NULL OR p_monthly_limit IS NULL THEN
    RAISE EXCEPTION 'cost and limits are required';
  END IF;

  -- One reservation at a time: each one sees the sum with all earlier ones.
  PERFORM pg_advisory_xact_lock(hashtext('ai_guest_budget'));

  SELECT coalesce(sum(cost_usd + reserved_usd), 0) INTO v_used
    FROM public.ai_guest_budget WHERE day >= v_month AND day < (v_month + interval '1 month')::date;
  IF v_used + p_max_cost > p_monthly_limit THEN
    RETURN 'month';
  END IF;

  RETURN CASE WHEN public.reserve_guest_budget(p_request_id, p_max_cost, p_daily_limit, p_model, p_intent)
    THEN 'reserved' ELSE 'day' END;
END;
$$;

REVOKE ALL ON FUNCTION public.reserve_guest_budget_monthly(uuid, numeric, numeric, numeric, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_guest_budget_monthly(uuid, numeric, numeric, numeric, text, text) TO service_role;
