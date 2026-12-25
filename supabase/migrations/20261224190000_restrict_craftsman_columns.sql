-- 0.1 Craftsman data, second step.
-- DEPLOY ORDER: apply only after the application release that no longer reads
-- these columns with a user session is live. The previous release uses
-- select('*') on obrtnik_profiles and would get "permission denied".

-- The parties to a request may see each other's craftsman contact
CREATE OR REPLACE FUNCTION public.is_my_craftsman(p_obrtnik_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.povprasevanja pov
    WHERE pov.narocnik_id = (SELECT auth.uid())
      AND (
        pov.obrtnik_id = p_obrtnik_id
        OR EXISTS (
          SELECT 1 FROM public.ponudbe p
          WHERE p.povprasevanje_id = pov.id
            AND p.obrtnik_id = p_obrtnik_id
            AND p.status <> 'draft'
        )
      )
  ) OR EXISTS (
    -- the craftsman wrote to me first; writing to them does not open the contact
    SELECT 1 FROM public.sporocila s
    WHERE s.sender_id = p_obrtnik_id AND s.receiver_id = (SELECT auth.uid())
  );
$$;
REVOKE ALL ON FUNCTION public.is_my_craftsman(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_my_craftsman(uuid) TO authenticated, service_role;

-- Rows: verified craftsmen, own row, own request's craftsman, admin
DROP POLICY IF EXISTS "Public can view obrtnik_profiles" ON public.obrtnik_profiles;
DROP POLICY IF EXISTS "Customers read their craftsman" ON public.obrtnik_profiles;
CREATE POLICY "Customers read their craftsman" ON public.obrtnik_profiles
  FOR SELECT TO authenticated USING (public.is_my_craftsman(id));

-- Columns: no billing, contact, moderation or lead-quota data for user sessions
REVOKE SELECT ON public.obrtnik_profiles FROM anon, authenticated;
GRANT SELECT (
  id, business_name, description, tagline, ajpes_id, is_verified, verification_status, verified_at,
  avg_rating, total_reviews, response_time_hours, is_available, created_at, updated_at,
  enable_instant_offers, subscription_tier, plan_type, portfolio_cover_url, hourly_rate,
  service_radius_km, years_experience, working_since, website_url, facebook_url, instagram_url,
  profile_status, is_claimed, visibility, location_city, category_id, is_online, is_busy,
  last_seen_at, vacation_mode
) ON public.obrtnik_profiles TO anon, authenticated;

-- profiles: e-mail, phone and Stripe id of craftsmen were readable by anyone
DROP POLICY IF EXISTS "profiles_public_obrtnik_read" ON public.profiles;
DROP POLICY IF EXISTS "Customers read their craftsman contact" ON public.profiles;
CREATE POLICY "Customers read their craftsman contact" ON public.profiles
  FOR SELECT TO authenticated USING (public.is_my_craftsman(id));

NOTIFY pgrst, 'reload schema';
