CREATE OR REPLACE FUNCTION public.protect_profile_columns()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF current_user NOT IN ('anon', 'authenticated') OR public.is_admin() THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.role IS NOT NULL AND NEW.role NOT IN ('narocnik', 'obrtnik') THEN
      NEW.role := NULL;
    END IF;
    NEW.subscription_tier := 'start';
    NEW.stripe_customer_id := NULL;
    NEW.credit_balance := 0;
    NEW.is_suspended := false;
    NEW.flagged := false;
    NEW.ai_messages_used_today := 0;
    NEW.ai_total_tokens_used := 0;
    NEW.ai_total_cost_usd := 0;
    RETURN NEW;
  END IF;

  -- A new account may pick its role once
  IF NEW.role IS DISTINCT FROM OLD.role
     AND NOT (OLD.role IS NULL AND NEW.role IN ('narocnik', 'obrtnik')) THEN
    RAISE EXCEPTION 'Tega polja ni dovoljeno spreminjati: role' USING ERRCODE = '42501';
  END IF;

  IF (NEW.id, NEW.subscription_tier, NEW.stripe_customer_id, NEW.credit_balance,
      NEW.is_suspended, NEW.flagged, NEW.ai_messages_used_today,
      NEW.ai_messages_reset_at, NEW.ai_total_tokens_used, NEW.ai_total_cost_usd)
     IS DISTINCT FROM
     (OLD.id, OLD.subscription_tier, OLD.stripe_customer_id, OLD.credit_balance,
      OLD.is_suspended, OLD.flagged, OLD.ai_messages_used_today,
      OLD.ai_messages_reset_at, OLD.ai_total_tokens_used, OLD.ai_total_cost_usd) THEN
    RAISE EXCEPTION 'Tega polja ni dovoljeno spreminjati' USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_profile_columns ON public.profiles;
CREATE TRIGGER trg_protect_profile_columns
  BEFORE INSERT OR UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.protect_profile_columns();

CREATE OR REPLACE FUNCTION public.protect_obrtnik_profile_columns()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF current_user NOT IN ('anon', 'authenticated') OR public.is_admin() THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.subscription_tier := 'start';
    NEW.plan_type := 'START';
    NEW.stripe_customer_id := NULL;
    NEW.stripe_subscription_id := NULL;
    NEW.is_verified := false;
    NEW.verification_status := 'pending';
    NEW.verified_at := NULL;
    NEW.blocked_reason := NULL;
    NEW.avg_rating := 0;
    NEW.total_reviews := 0;
    NEW.active_lead_count := 0;
    NEW.daily_leads_today := 0;
    RETURN NEW;
  END IF;

  IF (NEW.id, NEW.subscription_tier, NEW.plan_type, NEW.stripe_customer_id,
      NEW.stripe_subscription_id, NEW.is_verified, NEW.verification_status,
      NEW.verified_at, NEW.blocked_reason, NEW.avg_rating, NEW.total_reviews,
      NEW.active_lead_count, NEW.daily_leads_today, NEW.daily_leads_reset_at,
      NEW.last_lead_assigned_at)
     IS DISTINCT FROM
     (OLD.id, OLD.subscription_tier, OLD.plan_type, OLD.stripe_customer_id,
      OLD.stripe_subscription_id, OLD.is_verified, OLD.verification_status,
      OLD.verified_at, OLD.blocked_reason, OLD.avg_rating, OLD.total_reviews,
      OLD.active_lead_count, OLD.daily_leads_today, OLD.daily_leads_reset_at,
      OLD.last_lead_assigned_at) THEN
    RAISE EXCEPTION 'Tega polja ni dovoljeno spreminjati' USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_obrtnik_profile_columns ON public.obrtnik_profiles;
CREATE TRIGGER trg_protect_obrtnik_profile_columns
  BEFORE INSERT OR UPDATE ON public.obrtnik_profiles
  FOR EACH ROW EXECUTE FUNCTION public.protect_obrtnik_profile_columns();;
