SET statement_timeout = 0;

SET lock_timeout = 0;

SET idle_in_transaction_session_timeout = 0;

SET client_encoding = 'UTF8';

SET standard_conforming_strings = on;

SELECT pg_catalog.set_config('search_path', '', false);

SET check_function_bodies = false;

SET xmloption = content;

SET client_min_messages = warning;

SET row_security = off;

CREATE EXTENSION IF NOT EXISTS "pg_cron" WITH SCHEMA "pg_catalog";

CREATE EXTENSION IF NOT EXISTS "pg_net" WITH SCHEMA "extensions";

COMMENT ON SCHEMA "public" IS 'standard public schema';

CREATE SCHEMA IF NOT EXISTS "stripe";

ALTER SCHEMA "stripe" OWNER TO "postgres";

COMMENT ON SCHEMA "stripe" IS '{"status":"installed","oldVersion":"1.0.19","newVersion":"1.0.31"}';

CREATE EXTENSION IF NOT EXISTS "btree_gist" WITH SCHEMA "stripe";

CREATE EXTENSION IF NOT EXISTS "hypopg" WITH SCHEMA "extensions";

CREATE EXTENSION IF NOT EXISTS "index_advisor" WITH SCHEMA "extensions";

CREATE EXTENSION IF NOT EXISTS "pg_graphql" WITH SCHEMA "graphql";

CREATE EXTENSION IF NOT EXISTS "pg_stat_statements" WITH SCHEMA "extensions";

CREATE EXTENSION IF NOT EXISTS "pg_trgm" WITH SCHEMA "extensions";

CREATE EXTENSION IF NOT EXISTS "pgcrypto" WITH SCHEMA "extensions";

CREATE EXTENSION IF NOT EXISTS "pgmq";

CREATE EXTENSION IF NOT EXISTS "postgis" WITH SCHEMA "extensions";

CREATE EXTENSION IF NOT EXISTS "supabase_vault" WITH SCHEMA "vault";

CREATE EXTENSION IF NOT EXISTS "unaccent" WITH SCHEMA "extensions";

CREATE EXTENSION IF NOT EXISTS "uuid-ossp" WITH SCHEMA "extensions";

CREATE EXTENSION IF NOT EXISTS "vector" WITH SCHEMA "extensions";

CREATE TYPE "public"."Vloga" AS ENUM (
    'SUPER_ADMIN',
    'MODERATOR',
    'OPERATER'
);

ALTER TYPE "public"."Vloga" OWNER TO "postgres";

CREATE TYPE "public"."admin_role" AS ENUM (
    'SUPER_ADMIN',
    'MODERATOR',
    'OPERATER'
);

ALTER TYPE "public"."admin_role" OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."accept_task"("p_task_id" "uuid", "p_worker_id" "uuid") RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE v_lock uuid;
BEGIN
  SELECT worker_id INTO v_lock FROM task_locks WHERE task_id = p_task_id;
  IF v_lock IS NULL OR v_lock <> p_worker_id THEN RETURN false; END IF;
  UPDATE tasks SET status = 'accepted', accepted_at = now()
    WHERE id = p_task_id AND assigned_to = p_worker_id;
  INSERT INTO task_events(task_id, event_type, actor_id)
    VALUES (p_task_id, 'accepted', p_worker_id);
  RETURN true;
END;
$$;

ALTER FUNCTION "public"."accept_task"("p_task_id" "uuid", "p_worker_id" "uuid") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."archive_ai_usage_logs"() RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  -- Summarize old logs to cost summary
  INSERT INTO public.agent_cost_summary (user_id, agent_type, date, messages, tokens_in, tokens_out, cost_usd)
  SELECT 
    user_id,
    COALESCE(agent_type, 'unknown'),
    created_at::date,
    COUNT(*),
    SUM(tokens_input),
    SUM(tokens_output),
    SUM(cost_usd)
  FROM public.ai_usage_logs
  WHERE created_at < NOW() - INTERVAL '90 days'
  GROUP BY user_id, COALESCE(agent_type, 'unknown'), created_at::date
  ON CONFLICT DO NOTHING;
  
  -- Delete archived logs
  DELETE FROM public.ai_usage_logs
  WHERE created_at < NOW() - INTERVAL '90 days';
END;
$$;

ALTER FUNCTION "public"."archive_ai_usage_logs"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."can_access_povprasevanje"("pov_id" "uuid", "check_user_id" "uuid" DEFAULT "auth"."uid"()) RETURNS boolean
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  pov_record RECORD;
BEGIN
  SELECT narocnik_id, obrtnik_id, status INTO pov_record
  FROM public.povprasevanja WHERE id = pov_id;
  
  IF NOT FOUND THEN RETURN FALSE; END IF;
  
  -- Owner always has access
  IF pov_record.narocnik_id = check_user_id THEN RETURN TRUE; END IF;
  
  -- Assigned obrtnik has access
  IF pov_record.obrtnik_id = check_user_id THEN RETURN TRUE; END IF;
  
  -- Obrtnik can see open povprasevanja
  IF pov_record.status = 'odprto' AND is_obrtnik(check_user_id) THEN RETURN TRUE; END IF;
  
  -- Admin has access
  IF is_admin() THEN RETURN TRUE; END IF;
  
  RETURN FALSE;
END;
$$;

ALTER FUNCTION "public"."can_access_povprasevanje"("pov_id" "uuid", "check_user_id" "uuid") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."check_ai_quota"("check_user_id" "uuid" DEFAULT "auth"."uid"()) RETURNS boolean
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  user_tier TEXT;
  daily_limit INT;
  used_today INT;
BEGIN
  -- Get user tier
  SELECT subscription_tier INTO user_tier 
  FROM public.profiles WHERE id = check_user_id;
  
  IF user_tier IS NULL THEN user_tier := 'start'; END IF;
  
  daily_limit := get_ai_daily_limit(user_tier);
  
  -- Count today's usage
  SELECT COALESCE(COUNT(*), 0) INTO used_today
  FROM public.ai_usage_logs
  WHERE user_id = check_user_id
  AND created_at >= CURRENT_DATE;
  
  RETURN used_today < daily_limit;
END;
$$;

ALTER FUNCTION "public"."check_ai_quota"("check_user_id" "uuid") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."check_expired_povprasevanja"() RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  UPDATE public.povprasevanja
  SET status = 'preklicano'
  WHERE status = 'odprto'
  AND created_at < NOW() - INTERVAL '30 days';
END;
$$;

ALTER FUNCTION "public"."check_expired_povprasevanja"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."claim_task"("p_task_id" "uuid", "p_worker_id" "uuid") RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE v_exists int;
BEGIN
  SELECT count(*) INTO v_exists FROM task_locks WHERE task_id = p_task_id;
  IF v_exists > 0 THEN RETURN false; END IF;
  INSERT INTO task_locks(task_id, worker_id) VALUES (p_task_id, p_worker_id);
  UPDATE tasks SET status = 'assigned', assigned_to = p_worker_id
    WHERE id = p_task_id AND status = 'published';
  INSERT INTO task_events(task_id, event_type, actor_id)
    VALUES (p_task_id, 'assigned', p_worker_id);
  RETURN true;
END;
$$;

ALTER FUNCTION "public"."claim_task"("p_task_id" "uuid", "p_worker_id" "uuid") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."cleanup_old_alerts"() RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  -- Pobriši rešene alerte starejše od 30 dni
  DELETE FROM public.alert_log
  WHERE resolved = true
    AND created_at < now() - INTERVAL '30 days';

  -- Avtomatsko reši alerte starejše od 48h
  UPDATE public.alert_log
  SET resolved = true,
      resolved_at = now()
  WHERE resolved = false
    AND created_at < now() - INTERVAL '48 hours'
    AND severity NOT IN ('critical', 'high');
END;
$$;

ALTER FUNCTION "public"."cleanup_old_alerts"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."complete_task"("p_task_id" "uuid", "p_worker_id" "uuid") RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  UPDATE tasks SET status = 'completed', completed_at = now()
    WHERE id = p_task_id AND assigned_to = p_worker_id AND status = 'active';
  DELETE FROM task_locks WHERE task_id = p_task_id;
  INSERT INTO task_events(task_id, event_type, actor_id)
    VALUES (p_task_id, 'completed', p_worker_id);
  RETURN true;
END;
$$;

ALTER FUNCTION "public"."complete_task"("p_task_id" "uuid", "p_worker_id" "uuid") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."escrow_auto_release"() RETURNS integer
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_count int := 0;
  v_hold RECORD;
BEGIN
  FOR v_hold IN
    SELECT id, task_id, amount, payment_intent_id
    FROM public.escrow_holds
    WHERE status = 'held'
      AND created_at < now() - INTERVAL '7 days'
      AND NOT EXISTS (
        SELECT 1 FROM public.escrow_transactions
        WHERE hold_id = escrow_holds.id
          AND type IN ('release', 'refund')
          AND status = 'completed'
      )
  LOOP
    -- Označi hold kot sproščen
    UPDATE public.escrow_holds
    SET status = 'released', released_at = now()
    WHERE id = v_hold.id;

    -- Zapiši transakcijo
    INSERT INTO public.escrow_transactions(
      hold_id, task_id, amount, type, status, reference
    ) VALUES (
      v_hold.id, v_hold.task_id, v_hold.amount,
      'release', 'completed', 'auto-release-7d'
    );

    -- Audit log
    PERFORM public.log_escrow_action(
      NULL, v_hold.id, 'auto_released',
      jsonb_build_object('status', 'held'),
      jsonb_build_object('status', 'released', 'reason', 'auto-release after 7 days')
    );

    v_count := v_count + 1;
  END LOOP;

  RETURN v_count;
END;
$$;

ALTER FUNCTION "public"."escrow_auto_release"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."expire_tasks"() RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  UPDATE tasks SET status = 'expired'
    WHERE status = 'published' AND published_at < now() - interval '2 hours';
  INSERT INTO task_events(task_id, event_type)
    SELECT id, 'expired' FROM tasks WHERE status = 'expired';
END;
$$;

ALTER FUNCTION "public"."expire_tasks"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."f_ai_daily_usage_admin"() RETURNS TABLE("user_id" "uuid", "agent_type" "text", "usage_date" "date", "call_count" bigint, "total_input_tokens" bigint, "total_output_tokens" bigint, "total_cost" numeric, "total_tool_calls" bigint, "avg_response_time_ms" double precision)
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
  SELECT
    a.user_id,
    a.agent_type,
    date(a.created_at) AS usage_date,
    count(*) AS call_count,
    sum(a.tokens_input)::bigint AS total_input_tokens,
    sum(a.tokens_output)::bigint AS total_output_tokens,
    sum(a.cost_usd) AS total_cost,
    sum(a.tool_calls_count)::bigint AS total_tool_calls,
    avg(a.response_time_ms)::double precision AS avg_response_time_ms
  FROM public.ai_usage_logs a
  WHERE (
    is_admin() OR (auth.role() = 'service_role')
  )
  GROUP BY a.user_id, a.agent_type, date(a.created_at);
$$;

ALTER FUNCTION "public"."f_ai_daily_usage_admin"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_ai_daily_limit"("tier" "text" DEFAULT 'start'::"text") RETURNS integer
    LANGUAGE "sql" IMMUTABLE
    AS $$
  SELECT CASE 
    WHEN tier = 'pro' THEN 100
    ELSE 10  -- start tier
  END;
$$;

ALTER FUNCTION "public"."get_ai_daily_limit"("tier" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_obrtnik_with_categories"("obrtnik_uuid" "uuid") RETURNS TABLE("id" "uuid", "business_name" "text", "avg_rating" numeric, "total_reviews" integer, "categories" "jsonb")
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  RETURN QUERY
  SELECT op.id, op.business_name, op.avg_rating, op.total_reviews,
    COALESCE(
      jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'slug', c.slug))
      FILTER (WHERE c.id IS NOT NULL), '[]'::jsonb
    ) AS categories
  FROM obrtnik_profiles op
  LEFT JOIN obrtnik_categories oc ON oc.obrtnik_id = op.id
  LEFT JOIN categories c ON c.id = oc.category_id
  WHERE op.id = obrtnik_uuid
  GROUP BY op.id, op.business_name, op.avg_rating, op.total_reviews;
END;
$$;

ALTER FUNCTION "public"."get_obrtnik_with_categories"("obrtnik_uuid" "uuid") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_subscription_tier"("check_user_id" "uuid" DEFAULT "auth"."uid"()) RETURNS "text"
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT COALESCE(subscription_tier, 'start') 
  FROM public.profiles 
  WHERE id = check_user_id;
$$;

ALTER FUNCTION "public"."get_subscription_tier"("check_user_id" "uuid") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_user_role"("check_user_id" "uuid" DEFAULT "auth"."uid"()) RETURNS "text"
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT role FROM public.profiles WHERE id = check_user_id LIMIT 1;
$$;

ALTER FUNCTION "public"."get_user_role"("check_user_id" "uuid") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."github_create_file"("p_owner" "text", "p_repo" "text", "p_path" "text", "p_content" "text", "p_message" "text" DEFAULT NULL::"text", "p_branch" "text" DEFAULT 'main'::"text") RETURNS TABLE("request_id" bigint)
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_request_id BIGINT;
BEGIN
  -- Call edge function with action 'create' (new action type)
  SELECT net.http_post(
    url := 'https://whabaeatixtymbccwigu.supabase.co/functions/v1/github-file-patch',
    body := jsonb_build_object(
      'action', 'create',
      'owner', p_owner,
      'repo', p_repo,
      'path', p_path,
      'content', p_content,
      'message', COALESCE(p_message, 'Create ' || p_path),
      'branch', p_branch
    ),
    headers := jsonb_build_object('Content-Type', 'application/json'),
    timeout_milliseconds := 30000
  ) INTO v_request_id;

  RETURN QUERY SELECT v_request_id;
END;
$$;

ALTER FUNCTION "public"."github_create_file"("p_owner" "text", "p_repo" "text", "p_path" "text", "p_content" "text", "p_message" "text", "p_branch" "text") OWNER TO "postgres";

COMMENT ON FUNCTION "public"."github_create_file"("p_owner" "text", "p_repo" "text", "p_path" "text", "p_content" "text", "p_message" "text", "p_branch" "text") IS 'Creates a new file via edge function (requires updated edge function with create action).';

CREATE OR REPLACE FUNCTION "public"."github_create_file_direct"("p_token" "text", "p_owner" "text", "p_repo" "text", "p_path" "text", "p_content" "text", "p_message" "text" DEFAULT NULL::"text", "p_branch" "text" DEFAULT 'main'::"text") RETURNS TABLE("request_id" bigint)
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_api_url TEXT;
  v_encoded_path TEXT;
  v_content_base64 TEXT;
  v_commit_message TEXT;
  v_request_id BIGINT;
BEGIN
  -- Encode path properly
  v_encoded_path := github_encode_path(p_path);
  
  -- Build API URL
  v_api_url := format(
    'https://api.github.com/repos/%s/%s/contents/%s',
    p_owner,
    p_repo,
    v_encoded_path
  );

  -- Encode content to base64
  v_content_base64 := encode(convert_to(p_content, 'UTF8'), 'base64');

  -- Set commit message
  v_commit_message := COALESCE(p_message, 'Create ' || p_path);

  -- Make HTTP request to GitHub API (CREATE - no SHA needed)
  SELECT net.http_post(
    url := v_api_url,
    body := jsonb_build_object(
      'message', v_commit_message,
      'content', v_content_base64,
      'branch', p_branch
    ),
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || p_token,
      'Accept', 'application/vnd.github.v3+json',
      'Content-Type', 'application/json',
      'User-Agent', 'LiftGO-Supabase'
    ),
    timeout_milliseconds := 30000
  ) INTO v_request_id;

  RETURN QUERY SELECT v_request_id;
END;
$$;

ALTER FUNCTION "public"."github_create_file_direct"("p_token" "text", "p_owner" "text", "p_repo" "text", "p_path" "text", "p_content" "text", "p_message" "text", "p_branch" "text") OWNER TO "postgres";

COMMENT ON FUNCTION "public"."github_create_file_direct"("p_token" "text", "p_owner" "text", "p_repo" "text", "p_path" "text", "p_content" "text", "p_message" "text", "p_branch" "text") IS 'Creates a new file in GitHub. Requires token parameter.';

CREATE OR REPLACE FUNCTION "public"."github_encode_path"("p_path" "text") RETURNS "text"
    LANGUAGE "plpgsql" IMMUTABLE
    AS $$
DECLARE
  v_segments TEXT[];
  v_encoded_segments TEXT[];
  v_segment TEXT;
  i INT;
BEGIN
  -- Split path by /
  v_segments := string_to_array(p_path, '/');
  v_encoded_segments := ARRAY[]::TEXT[];
  
  -- Encode each segment (but keep / as separator)
  FOR i IN 1..array_length(v_segments, 1) LOOP
    v_segment := v_segments[i];
    -- URL encode special characters but keep alphanumerics, -, _, .
    -- Parentheses need encoding: ( -> %28, ) -> %29
    v_segment := replace(v_segment, '(', '%28');
    v_segment := replace(v_segment, ')', '%29');
    v_segment := replace(v_segment, ' ', '%20');
    v_encoded_segments := array_append(v_encoded_segments, v_segment);
  END LOOP;
  
  RETURN array_to_string(v_encoded_segments, '/');
END;
$$;

ALTER FUNCTION "public"."github_encode_path"("p_path" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."handle_new_partner"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  IF new.raw_user_meta_data ->> 'user_type' = 'partner' THEN
    -- Najprej nastavi role v profiles
    UPDATE public.profiles
    SET role = 'obrtnik'
    WHERE id = new.id;

    -- Vstavi v obrtnik_profiles (novi sistem)
    INSERT INTO public.obrtnik_profiles (id, business_name, subscription_tier, is_verified, is_available)
    VALUES (
      new.id,
      COALESCE(new.raw_user_meta_data ->> 'company_name', 'Neznano podjetje'),
      'start',
      false,
      true
    )
    ON CONFLICT (id) DO NOTHING;
  END IF;

  RETURN new;
END;
$$;

ALTER FUNCTION "public"."handle_new_partner"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."handle_new_user"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
begin
  insert into public.profiles (id, first_name, last_name, email)
  values (
    new.id,
    coalesce(new.raw_user_meta_data ->> 'first_name', null),
    coalesce(new.raw_user_meta_data ->> 'last_name', null),
    new.email
  )
  on conflict (id) do nothing;

  return new;
end;
$$;

ALTER FUNCTION "public"."handle_new_user"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."hybrid_search_tasks"("query_text" "text", "query_embedding" "extensions"."vector", "match_threshold" double precision DEFAULT 0.3, "match_count" integer DEFAULT 20) RETURNS TABLE("id" "uuid", "title" "text", "description" "text", "status" "text", "similarity" double precision)
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'extensions'
    AS $$
BEGIN
  RETURN QUERY
  SELECT
    t.id,
    t.title,
    t.description,
    t.status,
    GREATEST(
      1 - (t.embedding <=> query_embedding),
      similarity(
        unaccent(t.title || ' ' || COALESCE(t.description, '')),
        unaccent(query_text)
      )
    ) AS similarity
  FROM tasks t
  WHERE t.status = 'published'
    AND t.embedding IS NOT NULL
    AND (
      1 - (t.embedding <=> query_embedding) > match_threshold
      OR similarity(
           unaccent(t.title || ' ' || COALESCE(t.description, '')),
           unaccent(query_text)
         ) > 0.2
    )
  ORDER BY similarity DESC
  LIMIT match_count;
END;
$$;

ALTER FUNCTION "public"."hybrid_search_tasks"("query_text" "text", "query_embedding" "extensions"."vector", "match_threshold" double precision, "match_count" integer) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."hybrid_search_tasks"("query_text" "text", "query_embedding" "extensions"."vector", "keyword_weight" double precision DEFAULT 0.3, "semantic_weight" double precision DEFAULT 0.7, "match_count" integer DEFAULT 10) RETURNS TABLE("id" "uuid", "title" "text", "description" "text", "status" "text", "category_id" "uuid", "combined_score" double precision)
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  RETURN QUERY
  WITH semantic_results AS (
    SELECT 
      t.id,
      t.title,
      t.description,
      t.status,
      t.category_id,
      1 - (t.embedding <=> query_embedding) AS semantic_score
    FROM tasks t
    WHERE t.embedding IS NOT NULL
  ),
  keyword_results AS (
    SELECT 
      t.id,
      ts_rank(
        to_tsvector('simple', COALESCE(t.title, '') || ' ' || COALESCE(t.description, '')),
        plainto_tsquery('simple', query_text)
      ) AS keyword_score
    FROM tasks t
  )
  SELECT 
    sr.id,
    sr.title,
    sr.description,
    sr.status,
    sr.category_id,
    (sr.semantic_score * semantic_weight + COALESCE(kr.keyword_score, 0) * keyword_weight) AS combined_score
  FROM semantic_results sr
  LEFT JOIN keyword_results kr ON sr.id = kr.id
  WHERE sr.semantic_score > 0.5 OR kr.keyword_score > 0.1
  ORDER BY combined_score DESC
  LIMIT match_count;
END;
$$;

ALTER FUNCTION "public"."hybrid_search_tasks"("query_text" "text", "query_embedding" "extensions"."vector", "keyword_weight" double precision, "semantic_weight" double precision, "match_count" integer) OWNER TO "postgres";

COMMENT ON FUNCTION "public"."hybrid_search_tasks"("query_text" "text", "query_embedding" "extensions"."vector", "keyword_weight" double precision, "semantic_weight" double precision, "match_count" integer) IS 'Combined keyword + semantic search for tasks';

CREATE OR REPLACE FUNCTION "public"."increment_ai_usage"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  UPDATE public.profiles
  SET 
    ai_messages_used_today = ai_messages_used_today + 1,
    ai_total_tokens_used = ai_total_tokens_used + NEW.tokens_input + NEW.tokens_output,
    ai_total_cost_usd = ai_total_cost_usd + NEW.cost_usd
  WHERE id = NEW.user_id;
  
  RETURN NEW;
END;
$$;

ALTER FUNCTION "public"."increment_ai_usage"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."is_admin"() RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.admin_users
    WHERE auth_user_id = (SELECT auth.uid())
      AND aktiven = true
  );
$$;

ALTER FUNCTION "public"."is_admin"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."is_narocnik"("check_user_id" "uuid" DEFAULT "auth"."uid"()) RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles 
    WHERE id = check_user_id 
    AND role = 'narocnik'
  );
$$;

ALTER FUNCTION "public"."is_narocnik"("check_user_id" "uuid") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."is_obrtnik"("check_user_id" "uuid" DEFAULT "auth"."uid"()) RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.obrtnik_profiles 
    WHERE id = check_user_id
  );
$$;

ALTER FUNCTION "public"."is_obrtnik"("check_user_id" "uuid") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."is_own_profile"("profile_id" "uuid") RETURNS boolean
    LANGUAGE "sql" STABLE
    AS $$
  SELECT profile_id = auth.uid();
$$;

ALTER FUNCTION "public"."is_own_profile"("profile_id" "uuid") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."is_super_admin"() RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.admin_users
    WHERE auth_user_id = (SELECT auth.uid())
      AND vloga = 'SUPER_ADMIN'
      AND aktiven = true
  );
$$;

ALTER FUNCTION "public"."is_super_admin"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."link_admin_user_on_signup"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  -- Ko se nov auth user ustvari, preveri ali obstaja admin_users zapis z istim emailom
  UPDATE public.admin_users
  SET auth_user_id = NEW.id
  WHERE email = NEW.email
    AND auth_user_id IS NULL  -- samo če še ni povezan
    AND aktiven = true;
  
  RETURN NEW;
END;
$$;

ALTER FUNCTION "public"."link_admin_user_on_signup"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."log_escrow_action"("p_transaction_id" "uuid", "p_hold_id" "uuid", "p_action" "text", "p_old_state" "jsonb" DEFAULT NULL::"jsonb", "p_new_state" "jsonb" DEFAULT NULL::"jsonb", "p_performed_by" "uuid" DEFAULT NULL::"uuid") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  INSERT INTO public.escrow_audit_log(
    transaction_id, hold_id, action, old_state, new_state, performed_by
  ) VALUES (
    p_transaction_id, p_hold_id, p_action, p_old_state, p_new_state,
    COALESCE(p_performed_by, auth.uid())
  );
END;
$$;

ALTER FUNCTION "public"."log_escrow_action"("p_transaction_id" "uuid", "p_hold_id" "uuid", "p_action" "text", "p_old_state" "jsonb", "p_new_state" "jsonb", "p_performed_by" "uuid") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."match_obrtniki"("query_embedding" "extensions"."vector", "match_threshold" double precision DEFAULT 0.7, "match_count" integer DEFAULT 10) RETURNS TABLE("id" "uuid", "business_name" "text", "description" "text", "tagline" "text", "avg_rating" numeric, "is_available" boolean, "similarity" double precision)
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  RETURN QUERY
  SELECT 
    o.id,
    o.business_name,
    o.description,
    o.tagline,
    o.avg_rating,
    o.is_available,
    1 - (o.embedding <=> query_embedding) AS similarity
  FROM obrtnik_profiles o
  WHERE o.embedding IS NOT NULL
    AND o.is_available = true
    AND 1 - (o.embedding <=> query_embedding) > match_threshold
  ORDER BY o.embedding <=> query_embedding
  LIMIT match_count;
END;
$$;

ALTER FUNCTION "public"."match_obrtniki"("query_embedding" "extensions"."vector", "match_threshold" double precision, "match_count" integer) OWNER TO "postgres";

COMMENT ON FUNCTION "public"."match_obrtniki"("query_embedding" "extensions"."vector", "match_threshold" double precision, "match_count" integer) IS 'Semantic search for craftsmen profiles';

CREATE OR REPLACE FUNCTION "public"."match_ponudbe"("query_embedding" "extensions"."vector", "task_id" "uuid" DEFAULT NULL::"uuid", "match_threshold" double precision DEFAULT 0.6, "match_count" integer DEFAULT 10) RETURNS TABLE("id" "uuid", "povprasevanje_id" "uuid", "obrtnik_id" "uuid", "message" "text", "price_estimate" numeric, "status" "text", "similarity" double precision)
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  RETURN QUERY
  SELECT 
    p.id,
    p.povprasevanje_id,
    p.obrtnik_id,
    p.message,
    p.price_estimate,
    p.status,
    1 - (p.embedding <=> query_embedding) AS similarity
  FROM ponudbe p
  WHERE p.embedding IS NOT NULL
    AND (task_id IS NULL OR p.povprasevanje_id = task_id)
    AND 1 - (p.embedding <=> query_embedding) > match_threshold
  ORDER BY p.embedding <=> query_embedding
  LIMIT match_count;
END;
$$;

ALTER FUNCTION "public"."match_ponudbe"("query_embedding" "extensions"."vector", "task_id" "uuid", "match_threshold" double precision, "match_count" integer) OWNER TO "postgres";

COMMENT ON FUNCTION "public"."match_ponudbe"("query_embedding" "extensions"."vector", "task_id" "uuid", "match_threshold" double precision, "match_count" integer) IS 'Semantic search for offers';

CREATE OR REPLACE FUNCTION "public"."match_sporocila"("query_embedding" "extensions"."vector", "conversation_id" "uuid" DEFAULT NULL::"uuid", "match_threshold" double precision DEFAULT 0.6, "match_count" integer DEFAULT 20) RETURNS TABLE("id" "uuid", "povprasevanje_id" "uuid", "sender_id" "uuid", "message" "text", "created_at" timestamp with time zone, "similarity" double precision)
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  RETURN QUERY
  SELECT 
    s.id,
    s.povprasevanje_id,
    s.sender_id,
    s.message,
    s.created_at,
    1 - (s.embedding <=> query_embedding) AS similarity
  FROM sporocila s
  WHERE s.embedding IS NOT NULL
    AND (conversation_id IS NULL OR s.povprasevanje_id = conversation_id)
    AND 1 - (s.embedding <=> query_embedding) > match_threshold
  ORDER BY s.embedding <=> query_embedding
  LIMIT match_count;
END;
$$;

ALTER FUNCTION "public"."match_sporocila"("query_embedding" "extensions"."vector", "conversation_id" "uuid", "match_threshold" double precision, "match_count" integer) OWNER TO "postgres";

COMMENT ON FUNCTION "public"."match_sporocila"("query_embedding" "extensions"."vector", "conversation_id" "uuid", "match_threshold" double precision, "match_count" integer) IS 'Semantic search within conversation messages';

CREATE OR REPLACE FUNCTION "public"."match_tasks"("query_embedding" "extensions"."vector", "match_threshold" double precision DEFAULT 0.7, "match_count" integer DEFAULT 10) RETURNS TABLE("id" "uuid", "title" "text", "description" "text", "status" "text", "category_id" "uuid", "similarity" double precision)
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  RETURN QUERY
  SELECT 
    t.id,
    t.title,
    t.description,
    t.status,
    t.category_id,
    1 - (t.embedding <=> query_embedding) AS similarity
  FROM tasks t
  WHERE t.embedding IS NOT NULL
    AND 1 - (t.embedding <=> query_embedding) > match_threshold
  ORDER BY t.embedding <=> query_embedding
  LIMIT match_count;
END;
$$;

ALTER FUNCTION "public"."match_tasks"("query_embedding" "extensions"."vector", "match_threshold" double precision, "match_count" integer) OWNER TO "postgres";

COMMENT ON FUNCTION "public"."match_tasks"("query_embedding" "extensions"."vector", "match_threshold" double precision, "match_count" integer) IS 'Semantic search for tasks using pgvector cosine similarity';

CREATE OR REPLACE FUNCTION "public"."prevent_double_claim"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.tasks WHERE id = NEW.id AND status = 'claimed') THEN
    RAISE EXCEPTION 'Task already claimed';
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION "public"."prevent_double_claim"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."publish_task"("p_task_id" "uuid", "p_actor_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  UPDATE tasks SET status = 'published', published_at = now()
    WHERE id = p_task_id AND status = 'created';
  INSERT INTO task_events(task_id, event_type, actor_id)
    VALUES (p_task_id, 'published', p_actor_id);
END;
$$;

ALTER FUNCTION "public"."publish_task"("p_task_id" "uuid", "p_actor_id" "uuid") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."recalc_obrtnik_rating"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  target_obrtnik_id UUID;
BEGIN
  IF TG_OP = 'DELETE' THEN
    target_obrtnik_id := OLD.obrtnik_id;
  ELSE
    target_obrtnik_id := NEW.obrtnik_id;
  END IF;
  
  UPDATE public.obrtnik_profiles
  SET 
    avg_rating = COALESCE((
      SELECT ROUND(AVG(rating)::numeric, 2)
      FROM public.ocene 
      WHERE obrtnik_id = target_obrtnik_id
    ), 0),
    total_reviews = (
      SELECT COUNT(*)
      FROM public.ocene 
      WHERE obrtnik_id = target_obrtnik_id
    )
  WHERE id = target_obrtnik_id;
  
  RETURN COALESCE(NEW, OLD);
END;
$$;

ALTER FUNCTION "public"."recalc_obrtnik_rating"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."refresh_ai_analytics"() RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  REFRESH MATERIALIZED VIEW CONCURRENTLY ai_usage_analytics;
EXCEPTION WHEN OTHERS THEN
  REFRESH MATERIALIZED VIEW ai_usage_analytics;
END;
$$;

ALTER FUNCTION "public"."refresh_ai_analytics"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."reset_daily_ai_quota"() RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  UPDATE public.profiles
  SET 
    ai_messages_used_today = 0,
    ai_messages_reset_at = NOW()
  WHERE ai_messages_reset_at < CURRENT_DATE;
END;
$$;

ALTER FUNCTION "public"."reset_daily_ai_quota"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."rls_auto_enable"() RETURNS "event_trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'pg_catalog'
    AS $$
DECLARE
  cmd record;
BEGIN
  FOR cmd IN
    SELECT *
    FROM pg_event_trigger_ddl_commands()
    WHERE command_tag IN ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO')
      AND object_type IN ('table','partitioned table')
  LOOP
     IF cmd.schema_name IS NOT NULL AND cmd.schema_name IN ('public') AND cmd.schema_name NOT IN ('pg_catalog','information_schema') AND cmd.schema_name NOT LIKE 'pg_toast%' AND cmd.schema_name NOT LIKE 'pg_temp%' THEN
      BEGIN
        EXECUTE format('alter table if exists %s enable row level security', cmd.object_identity);
        RAISE LOG 'rls_auto_enable: enabled RLS on %', cmd.object_identity;
      EXCEPTION
        WHEN OTHERS THEN
          RAISE LOG 'rls_auto_enable: failed to enable RLS on %', cmd.object_identity;
      END;
     ELSE
        RAISE LOG 'rls_auto_enable: skip % (either system schema or not in enforced list: %.)', cmd.object_identity, cmd.schema_name;
     END IF;
  END LOOP;
END;
$$;

ALTER FUNCTION "public"."rls_auto_enable"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."set_hitl_updated_at"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

ALTER FUNCTION "public"."set_hitl_updated_at"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."set_updated_at"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
BEGIN NEW.updated_at = now(); RETURN NEW; END;
$$;

ALTER FUNCTION "public"."set_updated_at"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."set_updated_at_metadata"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

ALTER FUNCTION "public"."set_updated_at_metadata"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."start_task"("p_task_id" "uuid", "p_worker_id" "uuid") RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  UPDATE tasks SET status = 'active', started_at = now()
    WHERE id = p_task_id AND assigned_to = p_worker_id AND status = 'accepted';
  INSERT INTO task_events(task_id, event_type, actor_id)
    VALUES (p_task_id, 'started', p_worker_id);
  RETURN true;
END;
$$;

ALTER FUNCTION "public"."start_task"("p_task_id" "uuid", "p_worker_id" "uuid") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."tr_broadcast_notification"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  PERFORM realtime.broadcast_changes(
    ('user:' || COALESCE(NEW.user_id, OLD.user_id)::text || ':notifications'),
    TG_OP::text, TG_OP::text, TG_TABLE_NAME::text, TG_TABLE_SCHEMA::text, NEW, OLD
  );
  RETURN COALESCE(NEW, OLD);
END; $$;

ALTER FUNCTION "public"."tr_broadcast_notification"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."tr_broadcast_ponudba"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  PERFORM realtime.broadcast_changes(
    ('povp:' || COALESCE(NEW.povprasevanje_id, OLD.povprasevanje_id)::text || ':updates'),
    TG_OP::text, TG_OP::text, TG_TABLE_NAME::text, TG_TABLE_SCHEMA::text, NEW, OLD
  );
  RETURN COALESCE(NEW, OLD);
END; $$;

ALTER FUNCTION "public"."tr_broadcast_ponudba"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."tr_broadcast_povprasevanje"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  IF (TG_OP = 'INSERT') OR (TG_OP = 'UPDATE' AND NEW.status IS DISTINCT FROM OLD.status) THEN
    PERFORM realtime.broadcast_changes(
      ('povp:' || COALESCE(NEW.id, OLD.id)::text || ':updates'),
      TG_OP::text, TG_OP::text, TG_TABLE_NAME::text, TG_TABLE_SCHEMA::text, NEW, OLD
    );
  END IF;
  RETURN COALESCE(NEW, OLD);
END; $$;

ALTER FUNCTION "public"."tr_broadcast_povprasevanje"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."tr_broadcast_sporocila"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  PERFORM realtime.broadcast_changes(
    ('room:povp:' || COALESCE(NEW.povprasevanje_id, OLD.povprasevanje_id)::text || ':messages'),
    TG_OP::text, TG_OP::text, TG_TABLE_NAME::text, TG_TABLE_SCHEMA::text, NEW, OLD
  );
  RETURN COALESCE(NEW, OLD);
END; $$;

ALTER FUNCTION "public"."tr_broadcast_sporocila"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."update_admin_users_updated_at"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

ALTER FUNCTION "public"."update_admin_users_updated_at"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."update_agent_conversation_timestamp"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

ALTER FUNCTION "public"."update_agent_conversation_timestamp"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."update_obrtnik_avg_rating"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  UPDATE public.obrtnik_profiles
  SET 
    avg_rating = (
      SELECT COALESCE(ROUND(AVG(rating)::numeric, 2), 0)
      FROM public.ocene
      WHERE obrtnik_id = COALESCE(NEW.obrtnik_id, OLD.obrtnik_id)
        AND is_public = true
    ),
    total_reviews = (
      SELECT COUNT(*)
      FROM public.ocene
      WHERE obrtnik_id = COALESCE(NEW.obrtnik_id, OLD.obrtnik_id)
        AND is_public = true
    )
  WHERE id = COALESCE(NEW.obrtnik_id, OLD.obrtnik_id);
  
  RETURN COALESCE(NEW, OLD);
END;
$$;

ALTER FUNCTION "public"."update_obrtnik_avg_rating"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."update_obrtnik_rating"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  UPDATE public.obrtnik_profiles
  SET 
    avg_rating = (
      SELECT COALESCE(ROUND(AVG(rating)::numeric, 2), 0)
      FROM public.ocene
      WHERE obrtnik_id = NEW.obrtnik_id
        AND is_public = true
    ),
    total_reviews = (
      SELECT COUNT(*)
      FROM public.ocene
      WHERE obrtnik_id = NEW.obrtnik_id
        AND is_public = true
    )
  WHERE id = NEW.obrtnik_id;
  
  RETURN NEW;
END;
$$;

ALTER FUNCTION "public"."update_obrtnik_rating"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."update_povprasevanja_updated_at"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

ALTER FUNCTION "public"."update_povprasevanja_updated_at"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."update_profiles_updated_at"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  -- profiles tabela nima updated_at stolpca, ni operacije
  RETURN NEW;
END;
$$;

ALTER FUNCTION "public"."update_profiles_updated_at"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."update_sla_on_claim"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  INSERT INTO task_sla(task_id, published_at, deadline_at)
    VALUES (NEW.task_id, now(), now() + interval '2 hours');
  RETURN NEW;
END;
$$;

ALTER FUNCTION "public"."update_sla_on_claim"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."update_updated_at"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

ALTER FUNCTION "public"."update_updated_at"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."update_updated_at_column"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

ALTER FUNCTION "public"."update_updated_at_column"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."upsert_agent_cost_summary"("p_user_id" "uuid", "p_agent_type" "text", "p_tokens_in" integer, "p_tokens_out" integer, "p_cost_usd" numeric) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  INSERT INTO agent_cost_summary(user_id, agent_type, date, messages, tokens_in, tokens_out, cost_usd)
  VALUES (p_user_id, p_agent_type, CURRENT_DATE, 1, p_tokens_in, p_tokens_out, p_cost_usd)
  ON CONFLICT (user_id, agent_type, date)
  DO UPDATE SET
    messages   = agent_cost_summary.messages + 1,
    tokens_in  = agent_cost_summary.tokens_in + EXCLUDED.tokens_in,
    tokens_out = agent_cost_summary.tokens_out + EXCLUDED.tokens_out,
    cost_usd   = agent_cost_summary.cost_usd + EXCLUDED.cost_usd;
END;
$$;

ALTER FUNCTION "public"."upsert_agent_cost_summary"("p_user_id" "uuid", "p_agent_type" "text", "p_tokens_in" integer, "p_tokens_out" integer, "p_cost_usd" numeric) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "stripe"."check_rate_limit"("rate_key" "text", "max_requests" integer, "window_seconds" integer) RETURNS "void"
    LANGUAGE "plpgsql"
    AS $$
DECLARE
  now TIMESTAMPTZ := clock_timestamp();
  window_length INTERVAL := make_interval(secs => window_seconds);
  current_count INTEGER;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext(rate_key));

  INSERT INTO "stripe"."_rate_limits" (key, count, window_start)
  VALUES (rate_key, 1, now)
  ON CONFLICT (key) DO UPDATE
  SET count = CASE
                WHEN "_rate_limits".window_start + window_length <= now
                  THEN 1
                  ELSE "_rate_limits".count + 1
              END,
      window_start = CASE
                       WHEN "_rate_limits".window_start + window_length <= now
                         THEN now
                         ELSE "_rate_limits".window_start
                     END;

  SELECT count INTO current_count FROM "stripe"."_rate_limits" WHERE key = rate_key;

  IF current_count > max_requests THEN
    RAISE EXCEPTION 'Rate limit exceeded for %', rate_key;
  END IF;
END;
$$;

ALTER FUNCTION "stripe"."check_rate_limit"("rate_key" "text", "max_requests" integer, "window_seconds" integer) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "stripe"."set_updated_at"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
BEGIN
  -- Support both legacy "updated_at" and newer "_updated_at" columns.
  -- jsonb_populate_record silently ignores keys that are not present on NEW.
  NEW := jsonb_populate_record(
    NEW,
    jsonb_build_object(
      'updated_at', now(),
      '_updated_at', now()
    )
  );
  RETURN NEW;
END;
$$;

ALTER FUNCTION "stripe"."set_updated_at"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "stripe"."set_updated_at_metadata"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

ALTER FUNCTION "stripe"."set_updated_at_metadata"() OWNER TO "postgres";

SET default_tablespace = '';

SET default_table_access_method = "heap";

CREATE TABLE IF NOT EXISTS "public"."admin_audit_log" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "action" "text" NOT NULL,
    "admin_id" "text" NOT NULL,
    "target_id" "text",
    "target_type" "text",
    "details" "jsonb" DEFAULT '{}'::"jsonb",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE "public"."admin_audit_log" OWNER TO "postgres";

COMMENT ON TABLE "public"."admin_audit_log" IS 'Audit trail for admin actions (user flagging, monetization changes, etc.)';

CREATE TABLE IF NOT EXISTS "public"."admin_users" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "auth_user_id" "uuid",
    "email" "text" NOT NULL,
    "ime" "text" NOT NULL,
    "priimek" "text" NOT NULL,
    "vloga" "public"."admin_role" DEFAULT 'OPERATER'::"public"."admin_role" NOT NULL,
    "aktiven" boolean DEFAULT true NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "created_by" "uuid"
);

ALTER TABLE "public"."admin_users" OWNER TO "postgres";

COMMENT ON TABLE "public"."admin_users" IS 'Admin/employee accounts with role-based access control';

COMMENT ON COLUMN "public"."admin_users"."vloga" IS 'Admin role: SUPER_ADMIN (full access), MODERATOR (read/write, no delete), OPERATER (read only + basic status changes)';

CREATE TABLE IF NOT EXISTS "public"."agent_conversations" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "user_id" "uuid" NOT NULL,
    "messages" "jsonb" DEFAULT '[]'::"jsonb" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "updated_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."agent_conversations" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."agent_cost_summary" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "user_id" "uuid" NOT NULL,
    "agent_type" "text" NOT NULL,
    "date" "date" DEFAULT CURRENT_DATE NOT NULL,
    "messages" integer DEFAULT 0 NOT NULL,
    "tokens_in" bigint DEFAULT 0 NOT NULL,
    "tokens_out" bigint DEFAULT 0 NOT NULL,
    "cost_usd" numeric(12,8) DEFAULT 0 NOT NULL
);

ALTER TABLE "public"."agent_cost_summary" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."agent_definitions" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "agent_type" "text" NOT NULL,
    "display_name" "text" NOT NULL,
    "description" "text",
    "system_prompt" "text" NOT NULL,
    "model_preference" "text" DEFAULT 'auto'::"text",
    "required_tier" "text"[],
    "enabled" boolean DEFAULT true,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "updated_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."agent_definitions" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."agent_job_reports" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "obrtnik_id" "uuid" NOT NULL,
    "povprasevanje_id" "uuid",
    "ponudba_id" "uuid",
    "report_text" "text" NOT NULL,
    "report_data" "jsonb" DEFAULT '{}'::"jsonb",
    "sent_to_customer" boolean DEFAULT false NOT NULL,
    "customer_confirmed" boolean,
    "confirmed_at" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE "public"."agent_job_reports" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."agent_jobs" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "user_id" "uuid" NOT NULL,
    "agent_type" "text" NOT NULL,
    "job_type" "text" NOT NULL,
    "status" "text" DEFAULT 'pending'::"text" NOT NULL,
    "input_payload" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "result_payload" "jsonb",
    "error_message" "text",
    "tokens_input" integer DEFAULT 0 NOT NULL,
    "tokens_output" integer DEFAULT 0 NOT NULL,
    "cost_usd" numeric(10,8) DEFAULT 0 NOT NULL,
    "model_used" "text",
    "queued_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "started_at" timestamp with time zone,
    "completed_at" timestamp with time zone,
    "callback_url" "text",
    "qstash_msg_id" "text",
    CONSTRAINT "agent_jobs_status_check" CHECK (("status" = ANY (ARRAY['pending'::"text", 'processing'::"text", 'completed'::"text", 'failed'::"text"])))
);

ALTER TABLE "public"."agent_jobs" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."agent_logs" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "session_id" "text" NOT NULL,
    "user_id" "uuid",
    "level" "text" NOT NULL,
    "event" "text" NOT NULL,
    "tool" "text",
    "params" "jsonb",
    "result" "jsonb",
    "duration_ms" integer,
    "created_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."agent_logs" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."agent_matches" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "povprasevanje_id" "uuid" NOT NULL,
    "matches" "jsonb" DEFAULT '[]'::"jsonb" NOT NULL,
    "reasoning" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE "public"."agent_matches" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."agent_material_lists" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "agent_job_id" "uuid",
    "obrtnik_id" "uuid" NOT NULL,
    "povprasevanje_id" "uuid",
    "material_list" "jsonb" DEFAULT '[]'::"jsonb" NOT NULL,
    "total_min_eur" numeric(10,2),
    "total_max_eur" numeric(10,2),
    "suppliers" "text"[],
    "predracun_text" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE "public"."agent_material_lists" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."agent_quote_drafts" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "obrtnik_id" "uuid" NOT NULL,
    "povprasevanje_id" "uuid",
    "draft_text" "text" NOT NULL,
    "price_min" numeric(10,2),
    "price_max" numeric(10,2),
    "duration_text" "text",
    "cross_sell" "text"[],
    "context_used" "jsonb" DEFAULT '{}'::"jsonb",
    "status" "text" DEFAULT 'draft'::"text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "agent_quote_drafts_status_check" CHECK (("status" = ANY (ARRAY['draft'::"text", 'sent'::"text", 'archived'::"text"])))
);

ALTER TABLE "public"."agent_quote_drafts" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."agent_user_memory" (
    "user_id" "uuid" NOT NULL,
    "preferences" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "recent_activity" "jsonb" DEFAULT '[]'::"jsonb" NOT NULL,
    "summary" "text",
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE "public"."agent_user_memory" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."ai_agent_conversations" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "user_id" "uuid" NOT NULL,
    "agent_type" "text" NOT NULL,
    "context" "jsonb" DEFAULT '{}'::"jsonb",
    "messages" "jsonb" DEFAULT '[]'::"jsonb" NOT NULL,
    "status" "text" DEFAULT 'active'::"text",
    "created_at" timestamp with time zone DEFAULT "now"(),
    "updated_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."ai_agent_conversations" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."ai_usage_logs" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "user_id" "uuid" NOT NULL,
    "message_hash" "text",
    "user_message" "text",
    "model_used" "text" NOT NULL,
    "response_time_ms" integer,
    "tokens_input" integer DEFAULT 0 NOT NULL,
    "tokens_output" integer DEFAULT 0 NOT NULL,
    "tokens_cached" integer DEFAULT 0,
    "cost_usd" numeric(10,6) DEFAULT 0 NOT NULL,
    "response_cached" boolean DEFAULT false,
    "led_to_inquiry" boolean DEFAULT false,
    "inquiry_id" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"(),
    "agent_type" "text",
    "tool_calls_count" integer DEFAULT 0,
    "rag_context_used" boolean DEFAULT false,
    "rag_sources_count" integer DEFAULT 0
);

ALTER TABLE "public"."ai_usage_logs" OWNER TO "postgres";

CREATE MATERIALIZED VIEW "public"."ai_usage_analytics" AS
 SELECT "date_trunc"('day'::"text", "created_at") AS "date",
    "count"(*) AS "total_messages",
    "sum"(
        CASE
            WHEN "response_cached" THEN 1
            ELSE 0
        END) AS "cached_messages",
    "sum"("tokens_input") AS "total_tokens_input",
    "sum"("tokens_output") AS "total_tokens_output",
    "sum"("cost_usd") AS "total_cost_usd",
    "count"(DISTINCT "user_id") AS "unique_users",
    "sum"(
        CASE
            WHEN ("model_used" = 'haiku-4'::"text") THEN 1
            ELSE 0
        END) AS "haiku_count",
    "sum"(
        CASE
            WHEN ("model_used" = 'sonnet-4'::"text") THEN 1
            ELSE 0
        END) AS "sonnet_count",
    "sum"(
        CASE
            WHEN ("model_used" = 'haiku-4'::"text") THEN "cost_usd"
            ELSE (0)::numeric
        END) AS "haiku_cost",
    "sum"(
        CASE
            WHEN ("model_used" = 'sonnet-4'::"text") THEN "cost_usd"
            ELSE (0)::numeric
        END) AS "sonnet_cost"
   FROM "public"."ai_usage_logs"
  GROUP BY ("date_trunc"('day'::"text", "created_at"))
  WITH NO DATA;

ALTER MATERIALIZED VIEW "public"."ai_usage_analytics" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."alert_log" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "alert_type" "text" NOT NULL,
    "severity" "text" NOT NULL,
    "message" "text" NOT NULL,
    "metadata" "jsonb" DEFAULT '{}'::"jsonb",
    "channels_notified" "text"[] DEFAULT '{}'::"text"[],
    "resolved" boolean DEFAULT false,
    "resolved_at" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT "now"(),
    CONSTRAINT "alert_log_severity_check" CHECK (("severity" = ANY (ARRAY['warn'::"text", 'critical'::"text"])))
);

ALTER TABLE "public"."alert_log" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."analytics_events" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "event" "text" NOT NULL,
    "task_id" "uuid",
    "partner_id" "uuid",
    "category_id" "uuid",
    "region_lat" numeric(9,6),
    "region_lng" numeric(9,6),
    "top_score" numeric(5,2),
    "price" numeric(10,2),
    "final_price" numeric(10,2),
    "gross" numeric(10,2),
    "commission" numeric(10,2),
    "net" numeric(10,2),
    "occurred_at" timestamp with time zone NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."analytics_events" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."assignments" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "task_id" "uuid" NOT NULL,
    "worker_id" "text" NOT NULL,
    "assigned_at" timestamp with time zone DEFAULT "now"(),
    "assigned_by" "uuid",
    "status" "text" DEFAULT 'active'::"text",
    "completed_at" timestamp with time zone,
    "expires_at" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."assignments" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."calendar_connections" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "user_id" "uuid" NOT NULL,
    "provider" "text" NOT NULL,
    "access_token" "text" NOT NULL,
    "refresh_token" "text",
    "expires_at" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "updated_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."calendar_connections" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."categories" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "name" "text" NOT NULL,
    "slug" "text" NOT NULL,
    "icon_name" "text",
    "description" "text",
    "is_active" boolean DEFAULT true NOT NULL,
    "sort_order" integer DEFAULT 0,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE "public"."categories" OWNER TO "postgres";

COMMENT ON TABLE "public"."categories" IS 'Service categories for LiftGO marketplace';

CREATE TABLE IF NOT EXISTS "public"."commission_logs" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "partner_id" "uuid" NOT NULL,
    "inquiry_id" "uuid",
    "gross_amount_cents" integer DEFAULT 0 NOT NULL,
    "commission_cents" integer DEFAULT 0 NOT NULL,
    "partner_payout_cents" integer DEFAULT 0 NOT NULL,
    "status" "text" DEFAULT 'pending'::"text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "updated_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."commission_logs" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."conversation" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "twilio_conversation_sid" "text" NOT NULL,
    "status" "text" DEFAULT 'ACTIVE'::"text" NOT NULL,
    "participant_customer_sid" "text",
    "participant_craftworker_sid" "text",
    "contact_revealed_at" timestamp with time zone,
    "last_message_at" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "closed_at" timestamp with time zone,
    CONSTRAINT "conversation_status_check" CHECK (("status" = ANY (ARRAY['ACTIVE'::"text", 'CLOSED'::"text", 'SUSPENDED'::"text"])))
);

ALTER TABLE "public"."conversation" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."craftworker_profile" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "user_id" "uuid" NOT NULL,
    "package_type" "text" DEFAULT 'START'::"text" NOT NULL,
    "commission_rate" numeric(5,2) DEFAULT 10.00 NOT NULL,
    "commission_override" numeric(5,2),
    "stripe_account_id" "text",
    "stripe_onboarding_complete" boolean DEFAULT false NOT NULL,
    "total_jobs_completed" integer DEFAULT 0 NOT NULL,
    "avg_rating" numeric(3,2) DEFAULT 0 NOT NULL,
    "is_verified" boolean DEFAULT false NOT NULL,
    "verified_at" timestamp with time zone,
    "loyalty_points" integer DEFAULT 0 NOT NULL,
    "bypass_warnings" integer DEFAULT 0 NOT NULL,
    "is_suspended" boolean DEFAULT false NOT NULL,
    "suspended_at" timestamp with time zone,
    "suspended_reason" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "craftworker_profile_package_type_check" CHECK (("package_type" = ANY (ARRAY['START'::"text", 'PRO'::"text"])))
);

ALTER TABLE "public"."craftworker_profile" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."data_records" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "user_id" "uuid" NOT NULL,
    "title" "text" NOT NULL,
    "description" "text",
    "status" "text" DEFAULT 'active'::"text",
    "category" "text",
    "value" numeric,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "updated_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."data_records" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."escrow_audit_log" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "transaction_id" "uuid",
    "hold_id" "uuid",
    "action" "text" NOT NULL,
    "old_state" "jsonb",
    "new_state" "jsonb",
    "performed_by" "uuid",
    "ip_address" "inet",
    "user_agent" "text",
    "performed_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."escrow_audit_log" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."escrow_holds" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "task_id" "uuid",
    "amount" numeric NOT NULL,
    "status" "text" DEFAULT 'held'::"text" NOT NULL,
    "payment_intent_id" "text",
    "held_at" timestamp with time zone DEFAULT "now"(),
    "released_at" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT "now"(),
    CONSTRAINT "escrow_holds_amount_check" CHECK (("amount" > (0)::numeric)),
    CONSTRAINT "escrow_holds_status_check" CHECK (("status" = ANY (ARRAY['held'::"text", 'released'::"text", 'refunded'::"text", 'disputed'::"text"])))
);

ALTER TABLE "public"."escrow_holds" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."escrow_transactions" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "hold_id" "uuid",
    "task_id" "uuid",
    "user_id" "uuid",
    "amount" numeric(12,2) NOT NULL,
    "currency" "text" DEFAULT 'EUR'::"text" NOT NULL,
    "type" "text" NOT NULL,
    "status" "text" DEFAULT 'pending'::"text" NOT NULL,
    "stripe_payment_intent_id" "text",
    "stripe_transfer_id" "text",
    "reference" "text",
    "metadata" "jsonb",
    "created_at" timestamp with time zone DEFAULT "now"(),
    "processed_at" timestamp with time zone,
    CONSTRAINT "escrow_transactions_amount_check" CHECK (("amount" >= (0)::numeric)),
    CONSTRAINT "escrow_transactions_status_check" CHECK (("status" = ANY (ARRAY['pending'::"text", 'processing'::"text", 'completed'::"text", 'failed'::"text", 'reversed'::"text"]))),
    CONSTRAINT "escrow_transactions_type_check" CHECK (("type" = ANY (ARRAY['hold'::"text", 'release'::"text", 'refund'::"text", 'dispute'::"text", 'commission'::"text"])))
);

ALTER TABLE "public"."escrow_transactions" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."event_dlq" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "original_outbox_id" "uuid",
    "event_name" "text" NOT NULL,
    "payload" "jsonb" NOT NULL,
    "failure_reason" "text",
    "attempt_count" integer,
    "failed_at" timestamp with time zone DEFAULT "now"(),
    "resolved" boolean DEFAULT false,
    "resolved_at" timestamp with time zone,
    "resolved_by" "uuid"
);

ALTER TABLE "public"."event_dlq" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."event_log" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "event_name" "text" NOT NULL,
    "payload" "jsonb" NOT NULL,
    "emitted_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."event_log" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."event_outbox" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "event_name" "text" NOT NULL,
    "payload" "jsonb" NOT NULL,
    "idempotency_key" "text" NOT NULL,
    "status" "text" DEFAULT 'pending'::"text",
    "attempt_count" integer DEFAULT 0,
    "next_attempt_at" timestamp with time zone DEFAULT "now"(),
    "last_error" "text",
    "created_at" timestamp with time zone DEFAULT "now"(),
    "processed_at" timestamp with time zone,
    CONSTRAINT "event_outbox_status_check" CHECK (("status" = ANY (ARRAY['pending'::"text", 'processing'::"text", 'done'::"text", 'failed'::"text"])))
);

ALTER TABLE "public"."event_outbox" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."event_processing_log" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "idempotency_key" "text" NOT NULL,
    "consumer" "text" NOT NULL,
    "event_name" "text" NOT NULL,
    "entity_id" "text" NOT NULL,
    "processed_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."event_processing_log" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."hitl_approvals" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "execution_id" "text" NOT NULL,
    "agent_name" "text" NOT NULL,
    "description" "text" NOT NULL,
    "context" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "status" "text" DEFAULT 'pending'::"text" NOT NULL,
    "approver_id" "uuid",
    "approver_note" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "hitl_approvals_status_check" CHECK (("status" = ANY (ARRAY['pending'::"text", 'approved'::"text", 'rejected'::"text"])))
);

ALTER TABLE "public"."hitl_approvals" OWNER TO "postgres";

COMMENT ON TABLE "public"."hitl_approvals" IS 'Stores AI agent execution approval requests for the Human-in-the-Loop pattern. Created by lib/ai/patterns/human-in-the-loop.ts.';

COMMENT ON COLUMN "public"."hitl_approvals"."execution_id" IS 'Unique ID for an AI execution run. Used as a realtime filter key.';

COMMENT ON COLUMN "public"."hitl_approvals"."context" IS 'JSON context provided to the approver. May include task details, computed values, etc.';

COMMENT ON COLUMN "public"."hitl_approvals"."status" IS 'pending: awaiting human decision. approved: execution may continue. rejected: execution aborted.';

CREATE TABLE IF NOT EXISTS "public"."inquiries" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "service_type" "text" NOT NULL,
    "location" "text" NOT NULL,
    "email" "text" NOT NULL,
    "phone" "text" NOT NULL,
    "preferred_date" "text",
    "description" "text" NOT NULL,
    "status" "text" DEFAULT 'pending'::"text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE "public"."inquiries" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."job" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "title" "text" NOT NULL,
    "description" "text" NOT NULL,
    "category" "text" NOT NULL,
    "city" "text" NOT NULL,
    "estimated_value" numeric(10,2),
    "status" "text" DEFAULT 'PENDING'::"text" NOT NULL,
    "customer_id" "uuid" NOT NULL,
    "craftworker_id" "uuid",
    "payment_id" "uuid",
    "conversation_id" "uuid",
    "twilio_conversation_sid" "text",
    "risk_score" numeric(5,2) DEFAULT 0 NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "completed_at" timestamp with time zone,
    CONSTRAINT "job_status_check" CHECK (("status" = ANY (ARRAY['PENDING'::"text", 'MATCHED'::"text", 'IN_PROGRESS'::"text", 'AWAITING_CONFIRMATION'::"text", 'COMPLETED'::"text", 'DISPUTED'::"text", 'CANCELLED'::"text"])))
);

ALTER TABLE "public"."job" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."job_queue" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "type" "text" NOT NULL,
    "payload" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "status" "text" DEFAULT 'pending'::"text" NOT NULL,
    "attempts" integer DEFAULT 0 NOT NULL,
    "last_error" "text",
    "completed_at" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."job_queue" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."job_reports" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "obrtnik_id" "uuid" NOT NULL,
    "povprasevanje_id" "uuid",
    "ponudba_id" "uuid",
    "title" "text" NOT NULL,
    "work_performed" "text",
    "materials_used" "jsonb" DEFAULT '[]'::"jsonb",
    "photos" "text"[] DEFAULT '{}'::"text"[],
    "notes" "text",
    "ai_summary" "text",
    "ai_summary_sl" "text",
    "status" "text" DEFAULT 'draft'::"text" NOT NULL,
    "sent_to_customer" boolean DEFAULT false,
    "customer_confirmed_at" timestamp with time zone,
    "warranty_months" integer DEFAULT 0,
    "warranty_expires_at" "date",
    "total_cost" numeric(10,2),
    "duration_hours" numeric(6,2),
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "job_reports_status_check" CHECK (("status" = ANY (ARRAY['draft'::"text", 'sent'::"text", 'confirmed'::"text", 'archived'::"text"])))
);

ALTER TABLE "public"."job_reports" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."marketplace_events" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "event_type" "text" NOT NULL,
    "request_id" "uuid" NOT NULL,
    "partner_id" "uuid",
    "metadata" "jsonb" DEFAULT '{}'::"jsonb",
    "created_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."marketplace_events" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."matching_logs" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "request_id" "text" NOT NULL,
    "top_partner_id" "text",
    "top_score" numeric,
    "top_partner_tier" "text",
    "all_matches" "jsonb",
    "algorithm_version" "text",
    "execution_time_ms" integer,
    "created_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."matching_logs" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."materials_lists" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "obrtnik_id" "uuid" NOT NULL,
    "povprasevanje_id" "uuid",
    "job_report_id" "uuid",
    "title" "text" NOT NULL,
    "items" "jsonb" DEFAULT '[]'::"jsonb" NOT NULL,
    "total_estimated" numeric(10,2),
    "currency" "text" DEFAULT 'EUR'::"text",
    "status" "text" DEFAULT 'draft'::"text",
    "ai_generated" boolean DEFAULT true,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "materials_lists_status_check" CHECK (("status" = ANY (ARRAY['draft'::"text", 'ordered'::"text", 'delivered'::"text"])))
);

ALTER TABLE "public"."materials_lists" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."message" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "conversation_id" "uuid" NOT NULL,
    "sender_user_id" "uuid" NOT NULL,
    "body" "text" NOT NULL,
    "is_blocked" boolean DEFAULT false NOT NULL,
    "blocked_reason" "text",
    "twilio_message_sid" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE "public"."message" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."notifications" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "user_id" "uuid",
    "type" "text" NOT NULL,
    "title" "text",
    "message" "text",
    "body" "text",
    "read" boolean DEFAULT false,
    "data" "jsonb",
    "created_at" timestamp with time zone DEFAULT "now"(),
    "channel" "text" DEFAULT 'in_app'::"text",
    "action_url" "text"
);

ALTER TABLE "public"."notifications" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."obrtnik_availability" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "obrtnik_id" "uuid" NOT NULL,
    "day_of_week" smallint NOT NULL,
    "time_from" time without time zone DEFAULT '08:00:00'::time without time zone NOT NULL,
    "time_to" time without time zone DEFAULT '17:00:00'::time without time zone NOT NULL,
    "is_available" boolean DEFAULT true,
    CONSTRAINT "obrtnik_availability_day_of_week_check" CHECK ((("day_of_week" >= 0) AND ("day_of_week" <= 6)))
);

ALTER TABLE "public"."obrtnik_availability" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."obrtnik_categories" (
    "obrtnik_id" "uuid" NOT NULL,
    "category_id" "uuid" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE "public"."obrtnik_categories" OWNER TO "postgres";

COMMENT ON TABLE "public"."obrtnik_categories" IS 'Many-to-many relationship between obrtniki and categories (specialnosti)';

CREATE TABLE IF NOT EXISTS "public"."obrtnik_profiles" (
    "id" "uuid" NOT NULL,
    "business_name" "text" NOT NULL,
    "description" "text",
    "ajpes_id" "text",
    "is_verified" boolean DEFAULT false NOT NULL,
    "verification_status" "text" DEFAULT 'pending'::"text" NOT NULL,
    "avg_rating" numeric(3,2) DEFAULT 0,
    "total_reviews" integer DEFAULT 0,
    "response_time_hours" integer,
    "is_available" boolean DEFAULT true NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "enable_instant_offers" boolean DEFAULT false,
    "instant_offer_templates" "jsonb" DEFAULT '[]'::"jsonb",
    "subscription_tier" "text" DEFAULT 'start'::"text" NOT NULL,
    "stripe_subscription_id" "text",
    "stripe_customer_id" "text",
    "portfolio_cover_url" "text",
    "hourly_rate" numeric,
    "service_radius_km" integer DEFAULT 25,
    "years_experience" smallint,
    "working_since" "date",
    "tagline" "text",
    "website_url" "text",
    "facebook_url" "text",
    "instagram_url" "text",
    "phone" "text",
    "embedding" "extensions"."vector"(1536),
    "embedding_updated_at" timestamp with time zone,
    CONSTRAINT "obrtnik_profiles_avg_rating_check" CHECK ((("avg_rating" >= (0)::numeric) AND ("avg_rating" <= (5)::numeric))),
    CONSTRAINT "obrtnik_profiles_hourly_rate_check" CHECK (("hourly_rate" > (0)::numeric)),
    CONSTRAINT "obrtnik_profiles_subscription_tier_check" CHECK (("subscription_tier" = ANY (ARRAY['start'::"text", 'pro'::"text"]))),
    CONSTRAINT "obrtnik_profiles_verification_status_check" CHECK (("verification_status" = ANY (ARRAY['pending'::"text", 'verified'::"text", 'rejected'::"text"]))),
    CONSTRAINT "obrtnik_profiles_years_experience_check" CHECK (("years_experience" >= 0))
);

ALTER TABLE "public"."obrtnik_profiles" OWNER TO "postgres";

COMMENT ON TABLE "public"."obrtnik_profiles" IS 'Extended profile information for obrtniki (craftworkers)';

COMMENT ON COLUMN "public"."obrtnik_profiles"."subscription_tier" IS 'Subscription plan type: start (0€/mes, 10% provizija) or pro (29€/mes, 5% provizija)';

COMMENT ON COLUMN "public"."obrtnik_profiles"."stripe_subscription_id" IS 'Stripe subscription ID for PRO plan subscribers';

COMMENT ON COLUMN "public"."obrtnik_profiles"."stripe_customer_id" IS 'Stripe customer ID for billing management';

COMMENT ON COLUMN "public"."obrtnik_profiles"."phone" IS 'Business phone number for the craftsman';

CREATE TABLE IF NOT EXISTS "public"."profiles" (
    "id" "uuid" NOT NULL,
    "first_name" "text",
    "last_name" "text",
    "email" "text",
    "avatar_url" "text",
    "created_at" timestamp with time zone DEFAULT "now"(),
    "role" "text",
    "full_name" "text",
    "phone" "text",
    "location_city" "text",
    "location_region" "text",
    "ai_messages_used_today" integer DEFAULT 0,
    "ai_messages_reset_at" timestamp with time zone DEFAULT "now"(),
    "ai_total_tokens_used" bigint DEFAULT 0,
    "ai_total_cost_usd" numeric(10,4) DEFAULT 0,
    "subscription_tier" "text" DEFAULT 'start'::"text" NOT NULL,
    "stripe_customer_id" "text",
    "is_suspended" boolean DEFAULT false NOT NULL,
    "flagged" boolean DEFAULT false NOT NULL,
    CONSTRAINT "profiles_role_check" CHECK ((("role" IS NULL) OR ("role" = ANY (ARRAY['narocnik'::"text", 'obrtnik'::"text", 'admin'::"text"])))),
    CONSTRAINT "profiles_subscription_tier_check" CHECK (("subscription_tier" = ANY (ARRAY['start'::"text", 'pro'::"text"])))
);

ALTER TABLE "public"."profiles" OWNER TO "postgres";

COMMENT ON TABLE "public"."profiles" IS 'User profiles for both naročniki and obrtniki';

CREATE OR REPLACE VIEW "public"."obrtnik_public_view" WITH ("security_invoker"='true') AS
 SELECT "op"."id",
    "op"."business_name",
    "op"."description",
    "op"."tagline",
    "op"."is_verified",
    "op"."avg_rating",
    "op"."total_reviews",
    "op"."is_available",
    "op"."subscription_tier",
    "op"."hourly_rate",
    "op"."service_radius_km",
    "op"."years_experience",
    "op"."working_since",
    "op"."response_time_hours",
    "op"."portfolio_cover_url",
    "op"."website_url",
    "p"."full_name",
    "p"."first_name",
    "p"."last_name",
    "p"."avatar_url",
    "p"."location_city",
    "p"."location_region",
    "p"."phone"
   FROM ("public"."obrtnik_profiles" "op"
     JOIN "public"."profiles" "p" ON (("p"."id" = "op"."id")))
  WHERE ("op"."is_verified" = true);

ALTER VIEW "public"."obrtnik_public_view" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."obrtnik_reviews" (
    "id" "uuid" DEFAULT "extensions"."uuid_generate_v4"() NOT NULL,
    "obrtnik_id" "uuid" NOT NULL,
    "reviewer_id" "uuid" NOT NULL,
    "rating" integer,
    "comment" "text",
    "created_at" timestamp with time zone DEFAULT "now"(),
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "obrtnik_reviews_rating_check" CHECK ((("rating" >= 1) AND ("rating" <= 5)))
);

ALTER TABLE "public"."obrtnik_reviews" OWNER TO "postgres";

COMMENT ON TABLE "public"."obrtnik_reviews" IS 'Customer reviews and ratings for obrtniki';

CREATE TABLE IF NOT EXISTS "public"."ocene" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "ponudba_id" "uuid" NOT NULL,
    "narocnik_id" "uuid" NOT NULL,
    "obrtnik_id" "uuid" NOT NULL,
    "rating" integer NOT NULL,
    "comment" "text",
    "is_public" boolean DEFAULT true NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "quality_rating" smallint,
    "punctuality_rating" smallint,
    "price_rating" smallint,
    "photos" "text"[] DEFAULT '{}'::"text"[],
    "obrtnik_reply" "text",
    "replied_at" timestamp with time zone,
    CONSTRAINT "ocene_price_rating_check" CHECK ((("price_rating" >= 1) AND ("price_rating" <= 5))),
    CONSTRAINT "ocene_punctuality_rating_check" CHECK ((("punctuality_rating" >= 1) AND ("punctuality_rating" <= 5))),
    CONSTRAINT "ocene_quality_rating_check" CHECK ((("quality_rating" >= 1) AND ("quality_rating" <= 5))),
    CONSTRAINT "ocene_rating_check" CHECK ((("rating" >= 1) AND ("rating" <= 5)))
);

ALTER TABLE "public"."ocene" OWNER TO "postgres";

COMMENT ON TABLE "public"."ocene" IS 'Reviews from naročniki for obrtniki';

CREATE TABLE IF NOT EXISTS "public"."offers" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "partner_id" "uuid" NOT NULL,
    "request_id" "uuid" NOT NULL,
    "title" "text" NOT NULL,
    "description" "text" NOT NULL,
    "price" numeric,
    "estimated_duration" "text",
    "notes" "text",
    "status" "text" DEFAULT 'pending'::"text",
    "created_at" timestamp with time zone DEFAULT "timezone"('utc'::"text", "now"()),
    "updated_at" timestamp with time zone DEFAULT "timezone"('utc'::"text", "now"()),
    "payment_intent_id" "text",
    "payment_confirmed_at" timestamp with time zone,
    "payment_status" "text" DEFAULT 'pending'::"text"
);

ALTER TABLE "public"."offers" OWNER TO "postgres";

CREATE OR REPLACE VIEW "public"."partner_accounts" WITH ("security_invoker"='true') AS
 SELECT "op"."id" AS "user_id",
    "op"."id" AS "obrtnik_id",
    "op"."business_name",
    "op"."description",
    "op"."subscription_tier" AS "paket",
    "op"."stripe_subscription_id",
    "op"."stripe_customer_id",
    "op"."is_verified",
    "op"."avg_rating",
    "op"."total_reviews",
    "op"."is_available",
    "pr"."email",
    "pr"."phone",
    "pr"."location_city",
    "pr"."first_name",
    "pr"."last_name",
    "op"."created_at"
   FROM ("public"."obrtnik_profiles" "op"
     JOIN "public"."profiles" "pr" ON (("pr"."id" = "op"."id")));

ALTER VIEW "public"."partner_accounts" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."partner_paketi" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "obrtnik_id" "uuid" NOT NULL,
    "paket" "text" DEFAULT 'start'::"text" NOT NULL,
    "stripe_subscription_id" "text",
    "stripe_customer_id" "text",
    "status" "text" DEFAULT 'active'::"text" NOT NULL,
    "current_period_start" timestamp with time zone,
    "current_period_end" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "updated_at" timestamp with time zone DEFAULT "now"(),
    CONSTRAINT "partner_paketi_paket_check" CHECK (("paket" = ANY (ARRAY['start'::"text", 'pro'::"text"]))),
    CONSTRAINT "partner_paketi_status_check" CHECK (("status" = ANY (ARRAY['active'::"text", 'canceled'::"text", 'past_due'::"text", 'trialing'::"text"])))
);

ALTER TABLE "public"."partner_paketi" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."partners" (
    "id" "uuid" NOT NULL,
    "company_name" "text" NOT NULL,
    "description" "text",
    "phone_number" "text",
    "website" "text",
    "address" "text",
    "city" "text",
    "postal_code" "text",
    "category" "text",
    "rating" numeric DEFAULT 4.5,
    "verified" boolean DEFAULT false,
    "created_at" timestamp with time zone DEFAULT "timezone"('utc'::"text", "now"()),
    "updated_at" timestamp with time zone DEFAULT "timezone"('utc'::"text", "now"()),
    "stripe_account_id" "text",
    "stripe_onboarding_complete" boolean DEFAULT false,
    "subscription_plan" "text" DEFAULT 'START'::"text",
    "new_profile_id" "uuid",
    "migrated_at" timestamp with time zone,
    "user_id" "uuid"
);

ALTER TABLE "public"."partners" OWNER TO "postgres";

CREATE OR REPLACE VIEW "public"."partners_view" WITH ("security_invoker"='true') AS
 SELECT "op"."id",
    "op"."business_name" AS "company_name",
    "op"."description",
    "p"."phone" AS "phone_number",
    "op"."website_url" AS "website",
    "p"."location_city" AS "city",
    NULL::"text" AS "address",
    NULL::"text" AS "postal_code",
    'general'::"text" AS "category",
    "op"."avg_rating" AS "rating",
    "op"."is_verified" AS "verified",
    "op"."created_at",
    "op"."created_at" AS "updated_at",
    "op"."stripe_customer_id" AS "stripe_account_id",
        CASE
            WHEN ("op"."stripe_subscription_id" IS NOT NULL) THEN true
            ELSE false
        END AS "stripe_onboarding_complete",
    "op"."subscription_tier" AS "subscription_plan",
    "op"."id" AS "new_profile_id",
    NULL::timestamp with time zone AS "migrated_at",
    "op"."id" AS "user_id"
   FROM ("public"."obrtnik_profiles" "op"
     LEFT JOIN "public"."profiles" "p" ON (("p"."id" = "op"."id")));

ALTER VIEW "public"."partners_view" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."payment" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "amount" numeric(10,2) NOT NULL,
    "platform_fee" numeric(10,2) NOT NULL,
    "craftworker_payout" numeric(10,2) NOT NULL,
    "status" "text" DEFAULT 'UNPAID'::"text" NOT NULL,
    "stripe_payment_intent_id" "text",
    "stripe_transfer_id" "text",
    "held_at" timestamp with time zone,
    "released_at" timestamp with time zone,
    "refunded_at" timestamp with time zone,
    "dispute_reason" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "payment_status_check" CHECK (("status" = ANY (ARRAY['UNPAID'::"text", 'HELD'::"text", 'RELEASED'::"text", 'REFUNDED'::"text", 'DISPUTED'::"text"])))
);

ALTER TABLE "public"."payment" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."payouts" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "craftsman_id" "uuid" NOT NULL,
    "offer_id" "uuid",
    "amount" numeric(10,2) NOT NULL,
    "stripe_transfer_id" "text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "updated_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."payouts" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."ponudbe" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "povprasevanje_id" "uuid" NOT NULL,
    "obrtnik_id" "uuid" NOT NULL,
    "message" "text" NOT NULL,
    "price_estimate" numeric,
    "price_type" "text" DEFAULT 'ocena'::"text" NOT NULL,
    "available_date" "date",
    "status" "text" DEFAULT 'poslana'::"text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "validity_days" integer DEFAULT 7,
    "attachments" "text"[] DEFAULT '{}'::"text"[],
    "estimated_duration" "text",
    "accepted_at" timestamp with time zone,
    "embedding" "extensions"."vector"(1536),
    "embedding_updated_at" timestamp with time zone,
    CONSTRAINT "ponudbe_price_type_check" CHECK (("price_type" = ANY (ARRAY['fiksna'::"text", 'ocena'::"text", 'po_ogledu'::"text"]))),
    CONSTRAINT "ponudbe_status_check" CHECK (("status" = ANY (ARRAY['poslana'::"text", 'sprejeta'::"text", 'zavrnjena'::"text"])))
);

ALTER TABLE "public"."ponudbe" OWNER TO "postgres";

COMMENT ON TABLE "public"."ponudbe" IS 'Offers from obrtniki on service requests';

CREATE TABLE IF NOT EXISTS "public"."portfolio_items" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "obrtnik_id" "uuid" NOT NULL,
    "title" "text" NOT NULL,
    "description" "text",
    "image_urls" "text"[] DEFAULT '{}'::"text"[],
    "category" "text",
    "completed_at" "date",
    "price_approx" numeric,
    "duration_days" integer,
    "location_city" "text",
    "is_featured" boolean DEFAULT false,
    "sort_order" integer DEFAULT 0,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "updated_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."portfolio_items" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."povprasevanja" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "narocnik_id" "uuid",
    "category_id" "uuid",
    "title" "text" NOT NULL,
    "description" "text",
    "location_city" "text" NOT NULL,
    "location_region" "text",
    "location_notes" "text",
    "urgency" "text" DEFAULT 'normalno'::"text",
    "preferred_date_from" "date",
    "preferred_date_to" "date",
    "budget_min" numeric,
    "budget_max" numeric,
    "status" "text" DEFAULT 'odprto'::"text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "stranka_email" "text",
    "stranka_telefon" "text",
    "obrtnik_id" "uuid",
    "notified_at" timestamp with time zone,
    "attachments" "text"[] DEFAULT '{}'::"text"[],
    "lat" numeric,
    "lng" numeric,
    CONSTRAINT "povprasevanja_status_check" CHECK (("status" = ANY (ARRAY['odprto'::"text", 'v_teku'::"text", 'zakljuceno'::"text", 'preklicano'::"text"]))),
    CONSTRAINT "povprasevanja_urgency_check" CHECK (("urgency" = ANY (ARRAY['normalno'::"text", 'kmalu'::"text", 'nujno'::"text"])))
);

ALTER TABLE "public"."povprasevanja" OWNER TO "postgres";

COMMENT ON TABLE "public"."povprasevanja" IS 'Service requests from naročniki';

CREATE OR REPLACE VIEW "public"."povprasevanja_with_stats" AS
SELECT
    NULL::"uuid" AS "id",
    NULL::"uuid" AS "narocnik_id",
    NULL::"uuid" AS "category_id",
    NULL::"text" AS "title",
    NULL::"text" AS "description",
    NULL::"text" AS "location_city",
    NULL::"text" AS "location_region",
    NULL::"text" AS "location_notes",
    NULL::"text" AS "urgency",
    NULL::"date" AS "preferred_date_from",
    NULL::"date" AS "preferred_date_to",
    NULL::numeric AS "budget_min",
    NULL::numeric AS "budget_max",
    NULL::"text" AS "status",
    NULL::timestamp with time zone AS "created_at",
    NULL::timestamp with time zone AS "updated_at",
    NULL::"text" AS "stranka_email",
    NULL::"text" AS "stranka_telefon",
    NULL::"uuid" AS "obrtnik_id",
    NULL::timestamp with time zone AS "notified_at",
    NULL::"text"[] AS "attachments",
    NULL::numeric AS "lat",
    NULL::numeric AS "lng",
    NULL::bigint AS "ponudbe_count",
    NULL::bigint AS "sprejete_count",
    NULL::numeric AS "min_price",
    NULL::numeric AS "max_price";

ALTER VIEW "public"."povprasevanja_with_stats" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."push_subscriptions" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "user_id" "uuid",
    "endpoint" "text" NOT NULL,
    "p256dh" "text",
    "auth" "text",
    "created_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."push_subscriptions" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."risk_scores" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "povprasevanje_id" "uuid" NOT NULL,
    "score" integer DEFAULT 0 NOT NULL,
    "flags" "text"[] DEFAULT '{}'::"text"[],
    "triggered_alert" boolean DEFAULT false,
    "alert_level" "text" DEFAULT 'none'::"text",
    "checked_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."risk_scores" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."saga_instances" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "saga_type" "text" NOT NULL,
    "task_id" "uuid" NOT NULL,
    "current_step" integer DEFAULT 0,
    "status" "text" DEFAULT 'running'::"text",
    "completed_steps" "jsonb" DEFAULT '[]'::"jsonb",
    "compensation_log" "jsonb" DEFAULT '[]'::"jsonb",
    "error_message" "text",
    "created_at" timestamp with time zone DEFAULT "now"(),
    "updated_at" timestamp with time zone DEFAULT "now"(),
    CONSTRAINT "saga_instances_status_check" CHECK (("status" = ANY (ARRAY['running'::"text", 'completed'::"text", 'compensating'::"text", 'failed'::"text"])))
);

ALTER TABLE "public"."saga_instances" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."service_areas" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "obrtnik_id" "uuid" NOT NULL,
    "city" "text" NOT NULL,
    "region" "text",
    "radius_km" integer DEFAULT 25,
    "lat" numeric,
    "lng" numeric,
    "is_active" boolean DEFAULT true,
    "created_at" timestamp with time zone DEFAULT "now"(),
    CONSTRAINT "service_areas_radius_km_check" CHECK ((("radius_km" >= 5) AND ("radius_km" <= 200)))
);

ALTER TABLE "public"."service_areas" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."service_requests" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "narocnik_id" "uuid",
    "category_id" "uuid",
    "title" "text" NOT NULL,
    "description" "text",
    "location_city" "text" NOT NULL,
    "status" "text" DEFAULT 'pending'::"text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "updated_at" timestamp with time zone DEFAULT "now"(),
    CONSTRAINT "service_requests_status_check" CHECK (("status" = ANY (ARRAY['pending'::"text", 'matching'::"text", 'matched'::"text", 'completed'::"text", 'cancelled'::"text"])))
);

ALTER TABLE "public"."service_requests" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."sporocila" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "povprasevanje_id" "uuid" NOT NULL,
    "sender_id" "uuid" NOT NULL,
    "receiver_id" "uuid" NOT NULL,
    "message" "text" NOT NULL,
    "is_read" boolean DEFAULT false,
    "read_at" timestamp with time zone,
    "attachments" "text"[] DEFAULT '{}'::"text"[],
    "created_at" timestamp with time zone DEFAULT "now"(),
    "embedding" "extensions"."vector"(1536),
    "embedding_updated_at" timestamp with time zone
);

ALTER TABLE "public"."sporocila" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."task_events" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "task_id" "uuid",
    "event_type" "text" NOT NULL,
    "actor_id" "uuid",
    "payload" "jsonb",
    "created_at" timestamp without time zone DEFAULT "now"()
);

ALTER TABLE "public"."task_events" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."task_locks" (
    "task_id" "uuid" NOT NULL,
    "worker_id" "uuid" NOT NULL,
    "locked_at" timestamp without time zone DEFAULT "now"()
);

ALTER TABLE "public"."task_locks" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."task_queue_jobs" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "job_type" "text" NOT NULL,
    "payload" "jsonb" NOT NULL,
    "status" "text" DEFAULT 'pending'::"text",
    "attempt_count" integer DEFAULT 0,
    "max_attempts" integer DEFAULT 3,
    "next_attempt_at" timestamp with time zone DEFAULT "now"(),
    "error_message" "text",
    "created_at" timestamp with time zone DEFAULT "now"(),
    "completed_at" timestamp with time zone,
    CONSTRAINT "task_queue_jobs_status_check" CHECK (("status" = ANY (ARRAY['pending'::"text", 'processing'::"text", 'done'::"text", 'failed'::"text"])))
);

ALTER TABLE "public"."task_queue_jobs" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."task_sla" (
    "task_id" "uuid" NOT NULL,
    "published_at" timestamp without time zone,
    "deadline_at" timestamp without time zone,
    "escalated" boolean DEFAULT false
);

ALTER TABLE "public"."task_sla" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."tasks" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "title" "text" NOT NULL,
    "description" "text",
    "status" "text" DEFAULT 'created'::"text" NOT NULL,
    "created_by" "uuid" NOT NULL,
    "assigned_to" "uuid",
    "created_at" timestamp without time zone DEFAULT "now"(),
    "published_at" timestamp without time zone,
    "accepted_at" timestamp without time zone,
    "started_at" timestamp without time zone,
    "completed_at" timestamp without time zone,
    "cancelled_at" timestamp without time zone,
    "expires_at" timestamp without time zone,
    "expired_at" timestamp with time zone,
    "sla_expires_at" timestamp with time zone,
    "priority" "text",
    "customer_id" "uuid",
    "category_id" "uuid",
    "embedding" "extensions"."vector"(1536),
    "embedding_updated_at" timestamp with time zone
);

ALTER TABLE "public"."tasks" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."user" (
    "id" "uuid" NOT NULL,
    "email" "text" NOT NULL,
    "name" "text" NOT NULL,
    "phone" "text",
    "role" "text" DEFAULT 'CUSTOMER'::"text" NOT NULL,
    "stripe_customer_id" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "user_role_check" CHECK (("role" = ANY (ARRAY['CUSTOMER'::"text", 'CRAFTWORKER'::"text", 'ADMIN'::"text"])))
);

ALTER TABLE "public"."user" OWNER TO "postgres";

CREATE OR REPLACE VIEW "public"."v_agent_cost_by_day" WITH ("security_invoker"='true') AS
 SELECT "date",
    "agent_type",
    "sum"("messages") AS "messages",
    "sum"("tokens_in") AS "tokens_in",
    "sum"("tokens_out") AS "tokens_out",
    "sum"("cost_usd") AS "cost_usd"
   FROM "public"."agent_cost_summary"
  GROUP BY "date", "agent_type"
  ORDER BY "date" DESC;

ALTER VIEW "public"."v_agent_cost_by_day" OWNER TO "postgres";

CREATE OR REPLACE VIEW "public"."v_agent_cost_by_tier" WITH ("security_invoker"='true') AS
 SELECT "acs"."date",
    "acs"."agent_type",
    "p"."subscription_tier",
    "count"(DISTINCT "acs"."user_id") AS "users",
    "sum"("acs"."messages") AS "messages",
    "sum"("acs"."tokens_in") AS "tokens_in",
    "sum"("acs"."tokens_out") AS "tokens_out",
    "sum"("acs"."cost_usd") AS "cost_usd"
   FROM ("public"."agent_cost_summary" "acs"
     JOIN "public"."profiles" "p" ON (("p"."id" = "acs"."user_id")))
  GROUP BY "acs"."date", "acs"."agent_type", "p"."subscription_tier"
  ORDER BY "acs"."date" DESC;

ALTER VIEW "public"."v_agent_cost_by_tier" OWNER TO "postgres";

CREATE OR REPLACE VIEW "public"."v_agent_jobs_stats" WITH ("security_invoker"='true') AS
 SELECT "agent_type",
    "job_type",
    "status",
    "count"(*) AS "count",
    "avg"(EXTRACT(epoch FROM ("completed_at" - "started_at"))) AS "avg_duration_sec",
    "sum"("cost_usd") AS "total_cost_usd",
    "sum"(("tokens_input" + "tokens_output")) AS "total_tokens",
    "date_trunc"('day'::"text", "queued_at") AS "day"
   FROM "public"."agent_jobs"
  GROUP BY "agent_type", "job_type", "status", ("date_trunc"('day'::"text", "queued_at"))
  ORDER BY ("date_trunc"('day'::"text", "queued_at")) DESC;

ALTER VIEW "public"."v_agent_jobs_stats" OWNER TO "postgres";

CREATE OR REPLACE VIEW "public"."v_ai_daily_usage" AS
 SELECT "user_id",
    "agent_type",
    "date"("created_at") AS "usage_date",
    "count"(*) AS "call_count",
    "sum"("tokens_input") AS "total_input_tokens",
    "sum"("tokens_output") AS "total_output_tokens",
    "sum"("cost_usd") AS "total_cost",
    "sum"("tool_calls_count") AS "total_tool_calls",
    "avg"("response_time_ms") AS "avg_response_time_ms"
   FROM "public"."ai_usage_logs"
  GROUP BY "user_id", "agent_type", ("date"("created_at"));

ALTER VIEW "public"."v_ai_daily_usage" OWNER TO "postgres";

CREATE OR REPLACE VIEW "public"."v_ai_daily_usage_admin" AS
 SELECT "user_id",
    "agent_type",
    "usage_date",
    "call_count",
    "total_input_tokens",
    "total_output_tokens",
    "total_cost",
    "total_tool_calls",
    "avg_response_time_ms"
   FROM "public"."f_ai_daily_usage_admin"() "f_ai_daily_usage_admin"("user_id", "agent_type", "usage_date", "call_count", "total_input_tokens", "total_output_tokens", "total_cost", "total_tool_calls", "avg_response_time_ms");

ALTER VIEW "public"."v_ai_daily_usage_admin" OWNER TO "postgres";

COMMENT ON VIEW "public"."v_ai_daily_usage_admin" IS 'Admin-only: aggregated daily AI usage across all users and agent types';

CREATE OR REPLACE VIEW "public"."v_top_cost_users" WITH ("security_invoker"='true') AS
 SELECT "acs"."user_id",
    "p"."email",
    "p"."first_name",
    "p"."last_name",
    "p"."subscription_tier",
    "sum"("acs"."messages") AS "total_messages",
    "sum"(("acs"."tokens_in" + "acs"."tokens_out")) AS "total_tokens",
    "sum"("acs"."cost_usd") AS "total_cost_usd",
    "max"("acs"."date") AS "last_active"
   FROM ("public"."agent_cost_summary" "acs"
     JOIN "public"."profiles" "p" ON (("p"."id" = "acs"."user_id")))
  WHERE ("acs"."date" >= (CURRENT_DATE - '30 days'::interval))
  GROUP BY "acs"."user_id", "p"."email", "p"."first_name", "p"."last_name", "p"."subscription_tier"
  ORDER BY ("sum"("acs"."cost_usd")) DESC;

ALTER VIEW "public"."v_top_cost_users" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."violation" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "job_id" "uuid",
    "user_id" "uuid" NOT NULL,
    "type" "text" NOT NULL,
    "severity" "text" NOT NULL,
    "detected_content" "text" NOT NULL,
    "message_id" "uuid",
    "is_reviewed" boolean DEFAULT false NOT NULL,
    "reviewed_by" "text",
    "reviewed_at" timestamp with time zone,
    "action_taken" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "violation_severity_check" CHECK (("severity" = ANY (ARRAY['LOW'::"text", 'MEDIUM'::"text", 'HIGH'::"text", 'CRITICAL'::"text"]))),
    CONSTRAINT "violation_type_check" CHECK (("type" = ANY (ARRAY['PHONE_DETECTED'::"text", 'EMAIL_DETECTED'::"text", 'BYPASS_ATTEMPT'::"text", 'SUSPICIOUS_PATTERN'::"text"])))
);

ALTER TABLE "public"."violation" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."zaposleni" (
    "id" "text" DEFAULT ("gen_random_uuid"())::"text" NOT NULL,
    "email" "text" NOT NULL,
    "ime" "text" NOT NULL,
    "priimek" "text" NOT NULL,
    "vloga" "public"."Vloga" DEFAULT 'OPERATER'::"public"."Vloga" NOT NULL,
    "aktiven" boolean DEFAULT true NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "createdBy" "text",
    "skills" "text"[],
    "location" "text",
    "max_distance" integer,
    "availability" "jsonb"
);

ALTER TABLE "public"."zaposleni" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "stripe"."_managed_webhooks" (
    "id" "text" NOT NULL,
    "object" "text",
    "url" "text" NOT NULL,
    "enabled_events" "jsonb" NOT NULL,
    "description" "text",
    "enabled" boolean,
    "livemode" boolean,
    "metadata" "jsonb",
    "secret" "text" NOT NULL,
    "status" "text",
    "api_version" "text",
    "created" bigint,
    "last_synced_at" timestamp with time zone,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "account_id" "text" NOT NULL
);

ALTER TABLE "stripe"."_managed_webhooks" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "stripe"."_migrations" (
    "id" integer NOT NULL,
    "name" character varying(100) NOT NULL,
    "hash" character varying(40) NOT NULL,
    "executed_at" timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE "stripe"."_migrations" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "stripe"."_rate_limits" (
    "key" "text" NOT NULL,
    "count" integer DEFAULT 0 NOT NULL,
    "window_start" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE "stripe"."_rate_limits" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "stripe"."_sync_obj_runs" (
    "_account_id" "text" NOT NULL,
    "run_started_at" timestamp with time zone NOT NULL,
    "object" "text" NOT NULL,
    "status" "text" DEFAULT 'pending'::"text" NOT NULL,
    "started_at" timestamp with time zone,
    "completed_at" timestamp with time zone,
    "processed_count" integer DEFAULT 0 NOT NULL,
    "cursor" "text",
    "page_cursor" "text",
    "created_gte" integer DEFAULT 0 NOT NULL,
    "created_lte" integer DEFAULT 0 NOT NULL,
    "priority" integer DEFAULT 0 NOT NULL,
    "error_message" "text",
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "_sync_obj_runs_status_check" CHECK (("status" = ANY (ARRAY['pending'::"text", 'running'::"text", 'complete'::"text", 'error'::"text"])))
);

ALTER TABLE "stripe"."_sync_obj_runs" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "stripe"."_sync_runs" (
    "_account_id" "text" NOT NULL,
    "started_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "closed_at" timestamp with time zone,
    "max_concurrent" integer DEFAULT 3 NOT NULL,
    "triggered_by" "text",
    "error_message" "text",
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE "stripe"."_sync_runs" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "stripe"."accounts" (
    "_raw_data" "jsonb" NOT NULL,
    "id" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'id'::"text")) STORED NOT NULL,
    "api_key_hashes" "text"[] DEFAULT '{}'::"text"[] NOT NULL,
    "first_synced_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "_last_synced_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "_updated_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE "stripe"."accounts" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "stripe"."active_entitlements" (
    "_raw_data" "jsonb" NOT NULL,
    "_last_synced_at" timestamp with time zone,
    "_updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "_account_id" "text" NOT NULL,
    "id" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'id'::"text")) STORED NOT NULL,
    "customer" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'customer'::"text")) STORED,
    "feature" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'feature'::"text")) STORED,
    "livemode" boolean GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'livemode'::"text"), ''::"text"))::boolean) STORED,
    "lookup_key" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'lookup_key'::"text")) STORED,
    "object" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'object'::"text")) STORED
);

ALTER TABLE "stripe"."active_entitlements" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "stripe"."charges" (
    "_raw_data" "jsonb" NOT NULL,
    "_last_synced_at" timestamp with time zone,
    "_updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "_account_id" "text" NOT NULL,
    "id" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'id'::"text")) STORED NOT NULL,
    "amount" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'amount'::"text"), ''::"text"))::bigint) STORED,
    "amount_refunded" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'amount_refunded'::"text"), ''::"text"))::bigint) STORED,
    "application" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'application'::"text")) = 'object'::"text") AND (("_raw_data" -> 'application'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'application'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'application'::"text")
END) STORED,
    "application_fee" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'application_fee'::"text")) = 'object'::"text") AND (("_raw_data" -> 'application_fee'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'application_fee'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'application_fee'::"text")
END) STORED,
    "application_fee_amount" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'application_fee_amount'::"text"), ''::"text"))::bigint) STORED,
    "balance_transaction" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'balance_transaction'::"text")) = 'object'::"text") AND (("_raw_data" -> 'balance_transaction'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'balance_transaction'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'balance_transaction'::"text")
END) STORED,
    "billing_details" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'billing_details'::"text")) STORED,
    "calculated_statement_descriptor" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'calculated_statement_descriptor'::"text")) STORED,
    "captured" boolean GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'captured'::"text"), ''::"text"))::boolean) STORED,
    "created" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'created'::"text"), ''::"text"))::bigint) STORED,
    "currency" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'currency'::"text")) STORED,
    "customer" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'customer'::"text")) = 'object'::"text") AND (("_raw_data" -> 'customer'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'customer'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'customer'::"text")
END) STORED,
    "description" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'description'::"text")) STORED,
    "disputed" boolean GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'disputed'::"text"), ''::"text"))::boolean) STORED,
    "failure_code" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'failure_code'::"text")) STORED,
    "failure_message" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'failure_message'::"text")) STORED,
    "fraud_details" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'fraud_details'::"text")) STORED,
    "invoice" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'invoice'::"text")) = 'object'::"text") AND (("_raw_data" -> 'invoice'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'invoice'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'invoice'::"text")
END) STORED,
    "livemode" boolean GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'livemode'::"text"), ''::"text"))::boolean) STORED,
    "metadata" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'metadata'::"text")) STORED,
    "object" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'object'::"text")) STORED,
    "on_behalf_of" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'on_behalf_of'::"text")) = 'object'::"text") AND (("_raw_data" -> 'on_behalf_of'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'on_behalf_of'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'on_behalf_of'::"text")
END) STORED,
    "order" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'order'::"text")) = 'object'::"text") AND (("_raw_data" -> 'order'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'order'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'order'::"text")
END) STORED,
    "outcome" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'outcome'::"text")) STORED,
    "paid" boolean GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'paid'::"text"), ''::"text"))::boolean) STORED,
    "payment_intent" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'payment_intent'::"text")) = 'object'::"text") AND (("_raw_data" -> 'payment_intent'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'payment_intent'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'payment_intent'::"text")
END) STORED,
    "payment_method" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'payment_method'::"text")) STORED,
    "payment_method_details" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'payment_method_details'::"text")) STORED,
    "receipt_email" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'receipt_email'::"text")) STORED,
    "receipt_number" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'receipt_number'::"text")) STORED,
    "receipt_url" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'receipt_url'::"text")) STORED,
    "refunded" boolean GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'refunded'::"text"), ''::"text"))::boolean) STORED,
    "refunds" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'refunds'::"text")) STORED,
    "review" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'review'::"text")) = 'object'::"text") AND (("_raw_data" -> 'review'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'review'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'review'::"text")
END) STORED,
    "shipping" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'shipping'::"text")) STORED,
    "source_transfer" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'source_transfer'::"text")) = 'object'::"text") AND (("_raw_data" -> 'source_transfer'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'source_transfer'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'source_transfer'::"text")
END) STORED,
    "statement_descriptor" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'statement_descriptor'::"text")) STORED,
    "statement_descriptor_suffix" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'statement_descriptor_suffix'::"text")) STORED,
    "status" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'status'::"text")) STORED,
    "transfer" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'transfer'::"text")) = 'object'::"text") AND (("_raw_data" -> 'transfer'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'transfer'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'transfer'::"text")
END) STORED,
    "transfer_data" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'transfer_data'::"text")) STORED,
    "transfer_group" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'transfer_group'::"text")) STORED
);

ALTER TABLE "stripe"."charges" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "stripe"."checkout_session_line_items" (
    "_raw_data" "jsonb" NOT NULL,
    "_last_synced_at" timestamp with time zone,
    "_updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "_account_id" "text" NOT NULL,
    "id" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'id'::"text")) STORED NOT NULL,
    "amount_discount" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'amount_discount'::"text"), ''::"text"))::bigint) STORED,
    "amount_subtotal" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'amount_subtotal'::"text"), ''::"text"))::bigint) STORED,
    "amount_tax" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'amount_tax'::"text"), ''::"text"))::bigint) STORED,
    "amount_total" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'amount_total'::"text"), ''::"text"))::bigint) STORED,
    "checkout_session" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'checkout_session'::"text")) STORED,
    "currency" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'currency'::"text")) STORED,
    "description" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'description'::"text")) STORED,
    "discounts" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'discounts'::"text")) STORED,
    "object" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'object'::"text")) STORED,
    "price" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'price'::"text")) STORED,
    "quantity" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'quantity'::"text"), ''::"text"))::bigint) STORED,
    "taxes" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'taxes'::"text")) STORED
);

ALTER TABLE "stripe"."checkout_session_line_items" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "stripe"."checkout_sessions" (
    "_raw_data" "jsonb" NOT NULL,
    "_last_synced_at" timestamp with time zone,
    "_updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "_account_id" "text" NOT NULL,
    "id" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'id'::"text")) STORED NOT NULL,
    "allow_promotion_codes" boolean GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'allow_promotion_codes'::"text"), ''::"text"))::boolean) STORED,
    "amount_subtotal" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'amount_subtotal'::"text"), ''::"text"))::bigint) STORED,
    "amount_total" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'amount_total'::"text"), ''::"text"))::bigint) STORED,
    "billing_address_collection" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'billing_address_collection'::"text")) STORED,
    "cancel_url" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'cancel_url'::"text")) STORED,
    "client_reference_id" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'client_reference_id'::"text")) STORED,
    "currency" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'currency'::"text")) STORED,
    "customer" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'customer'::"text")) = 'object'::"text") AND (("_raw_data" -> 'customer'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'customer'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'customer'::"text")
END) STORED,
    "customer_email" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'customer_email'::"text")) STORED,
    "line_items" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'line_items'::"text")) STORED,
    "livemode" boolean GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'livemode'::"text"), ''::"text"))::boolean) STORED,
    "locale" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'locale'::"text")) STORED,
    "metadata" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'metadata'::"text")) STORED,
    "mode" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'mode'::"text")) STORED,
    "object" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'object'::"text")) STORED,
    "payment_intent" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'payment_intent'::"text")) = 'object'::"text") AND (("_raw_data" -> 'payment_intent'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'payment_intent'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'payment_intent'::"text")
END) STORED,
    "payment_method_types" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'payment_method_types'::"text")) STORED,
    "setup_intent" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'setup_intent'::"text")) = 'object'::"text") AND (("_raw_data" -> 'setup_intent'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'setup_intent'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'setup_intent'::"text")
END) STORED,
    "shipping" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'shipping'::"text")) STORED,
    "shipping_address_collection" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'shipping_address_collection'::"text")) STORED,
    "submit_type" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'submit_type'::"text")) STORED,
    "subscription" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'subscription'::"text")) = 'object'::"text") AND (("_raw_data" -> 'subscription'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'subscription'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'subscription'::"text")
END) STORED,
    "success_url" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'success_url'::"text")) STORED,
    "total_details" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'total_details'::"text")) STORED
);

ALTER TABLE "stripe"."checkout_sessions" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "stripe"."coupons" (
    "_raw_data" "jsonb" NOT NULL,
    "_last_synced_at" timestamp with time zone,
    "_updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "_account_id" "text" NOT NULL,
    "id" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'id'::"text")) STORED NOT NULL,
    "amount_off" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'amount_off'::"text"), ''::"text"))::bigint) STORED,
    "applies_to" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'applies_to'::"text")) STORED,
    "created" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'created'::"text"), ''::"text"))::bigint) STORED,
    "currency" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'currency'::"text")) STORED,
    "duration" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'duration'::"text")) STORED,
    "duration_in_months" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'duration_in_months'::"text"), ''::"text"))::bigint) STORED,
    "livemode" boolean GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'livemode'::"text"), ''::"text"))::boolean) STORED,
    "max_redemptions" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'max_redemptions'::"text"), ''::"text"))::bigint) STORED,
    "metadata" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'metadata'::"text")) STORED,
    "name" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'name'::"text")) STORED,
    "object" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'object'::"text")) STORED,
    "percent_off" numeric GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'percent_off'::"text"), ''::"text"))::numeric) STORED,
    "redeem_by" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'redeem_by'::"text"), ''::"text"))::bigint) STORED,
    "times_redeemed" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'times_redeemed'::"text"), ''::"text"))::bigint) STORED,
    "valid" boolean GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'valid'::"text"), ''::"text"))::boolean) STORED
);

ALTER TABLE "stripe"."coupons" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "stripe"."credit_notes" (
    "_raw_data" "jsonb" NOT NULL,
    "_last_synced_at" timestamp with time zone,
    "_updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "_account_id" "text" NOT NULL,
    "id" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'id'::"text")) STORED NOT NULL,
    "amount" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'amount'::"text"), ''::"text"))::bigint) STORED,
    "created" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'created'::"text"), ''::"text"))::bigint) STORED,
    "currency" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'currency'::"text")) STORED,
    "customer" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'customer'::"text")) = 'object'::"text") AND (("_raw_data" -> 'customer'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'customer'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'customer'::"text")
END) STORED,
    "customer_balance_transaction" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'customer_balance_transaction'::"text")) = 'object'::"text") AND (("_raw_data" -> 'customer_balance_transaction'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'customer_balance_transaction'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'customer_balance_transaction'::"text")
END) STORED,
    "discount_amount" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'discount_amount'::"text"), ''::"text"))::bigint) STORED,
    "discount_amounts" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'discount_amounts'::"text")) STORED,
    "invoice" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'invoice'::"text")) = 'object'::"text") AND (("_raw_data" -> 'invoice'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'invoice'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'invoice'::"text")
END) STORED,
    "lines" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'lines'::"text")) STORED,
    "livemode" boolean GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'livemode'::"text"), ''::"text"))::boolean) STORED,
    "memo" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'memo'::"text")) STORED,
    "metadata" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'metadata'::"text")) STORED,
    "number" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'number'::"text")) STORED,
    "object" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'object'::"text")) STORED,
    "out_of_band_amount" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'out_of_band_amount'::"text"), ''::"text"))::bigint) STORED,
    "pdf" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'pdf'::"text")) STORED,
    "reason" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'reason'::"text")) STORED,
    "refund" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'refund'::"text")) = 'object'::"text") AND (("_raw_data" -> 'refund'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'refund'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'refund'::"text")
END) STORED,
    "status" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'status'::"text")) STORED,
    "subtotal" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'subtotal'::"text"), ''::"text"))::bigint) STORED,
    "tax_amounts" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'tax_amounts'::"text")) STORED,
    "total" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'total'::"text"), ''::"text"))::bigint) STORED,
    "type" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'type'::"text")) STORED,
    "voided_at" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'voided_at'::"text"), ''::"text"))::bigint) STORED
);

ALTER TABLE "stripe"."credit_notes" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "stripe"."customers" (
    "_raw_data" "jsonb" NOT NULL,
    "_last_synced_at" timestamp with time zone,
    "_updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "_account_id" "text" NOT NULL,
    "id" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'id'::"text")) STORED NOT NULL,
    "address" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'address'::"text")) STORED,
    "balance" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'balance'::"text"), ''::"text"))::bigint) STORED,
    "created" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'created'::"text"), ''::"text"))::bigint) STORED,
    "currency" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'currency'::"text")) STORED,
    "default_source" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'default_source'::"text")) = 'object'::"text") AND (("_raw_data" -> 'default_source'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'default_source'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'default_source'::"text")
END) STORED,
    "deleted" boolean GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'deleted'::"text"), ''::"text"))::boolean) STORED,
    "delinquent" boolean GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'delinquent'::"text"), ''::"text"))::boolean) STORED,
    "description" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'description'::"text")) STORED,
    "discount" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'discount'::"text")) STORED,
    "email" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'email'::"text")) STORED,
    "invoice_prefix" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'invoice_prefix'::"text")) STORED,
    "invoice_settings" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'invoice_settings'::"text")) STORED,
    "livemode" boolean GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'livemode'::"text"), ''::"text"))::boolean) STORED,
    "metadata" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'metadata'::"text")) STORED,
    "name" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'name'::"text")) STORED,
    "next_invoice_sequence" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'next_invoice_sequence'::"text"), ''::"text"))::bigint) STORED,
    "object" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'object'::"text")) STORED,
    "phone" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'phone'::"text")) STORED,
    "preferred_locales" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'preferred_locales'::"text")) STORED,
    "shipping" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'shipping'::"text")) STORED,
    "sources" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'sources'::"text")) STORED,
    "subscriptions" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'subscriptions'::"text")) STORED,
    "tax_exempt" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'tax_exempt'::"text")) STORED,
    "tax_ids" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'tax_ids'::"text")) STORED
);

ALTER TABLE "stripe"."customers" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "stripe"."disputes" (
    "_raw_data" "jsonb" NOT NULL,
    "_last_synced_at" timestamp with time zone,
    "_updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "_account_id" "text" NOT NULL,
    "id" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'id'::"text")) STORED NOT NULL,
    "amount" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'amount'::"text"), ''::"text"))::bigint) STORED,
    "balance_transactions" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'balance_transactions'::"text")) STORED,
    "charge" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'charge'::"text")) = 'object'::"text") AND (("_raw_data" -> 'charge'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'charge'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'charge'::"text")
END) STORED,
    "created" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'created'::"text"), ''::"text"))::bigint) STORED,
    "currency" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'currency'::"text")) STORED,
    "evidence" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'evidence'::"text")) STORED,
    "evidence_details" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'evidence_details'::"text")) STORED,
    "is_charge_refundable" boolean GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'is_charge_refundable'::"text"), ''::"text"))::boolean) STORED,
    "livemode" boolean GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'livemode'::"text"), ''::"text"))::boolean) STORED,
    "metadata" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'metadata'::"text")) STORED,
    "object" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'object'::"text")) STORED,
    "payment_intent" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'payment_intent'::"text")) = 'object'::"text") AND (("_raw_data" -> 'payment_intent'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'payment_intent'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'payment_intent'::"text")
END) STORED,
    "reason" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'reason'::"text")) STORED,
    "status" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'status'::"text")) STORED
);

ALTER TABLE "stripe"."disputes" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "stripe"."early_fraud_warnings" (
    "_raw_data" "jsonb" NOT NULL,
    "_last_synced_at" timestamp with time zone,
    "_updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "_account_id" "text" NOT NULL,
    "id" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'id'::"text")) STORED NOT NULL,
    "actionable" boolean GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'actionable'::"text"), ''::"text"))::boolean) STORED,
    "charge" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'charge'::"text")) = 'object'::"text") AND (("_raw_data" -> 'charge'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'charge'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'charge'::"text")
END) STORED,
    "created" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'created'::"text"), ''::"text"))::bigint) STORED,
    "fraud_type" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'fraud_type'::"text")) STORED,
    "livemode" boolean GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'livemode'::"text"), ''::"text"))::boolean) STORED,
    "object" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'object'::"text")) STORED,
    "payment_intent" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'payment_intent'::"text")) STORED
);

ALTER TABLE "stripe"."early_fraud_warnings" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "stripe"."features" (
    "_raw_data" "jsonb" NOT NULL,
    "_last_synced_at" timestamp with time zone,
    "_updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "_account_id" "text" NOT NULL,
    "id" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'id'::"text")) STORED NOT NULL,
    "active" boolean GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'active'::"text"), ''::"text"))::boolean) STORED,
    "livemode" boolean GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'livemode'::"text"), ''::"text"))::boolean) STORED,
    "lookup_key" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'lookup_key'::"text")) STORED,
    "metadata" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'metadata'::"text")) STORED,
    "name" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'name'::"text")) STORED,
    "object" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'object'::"text")) STORED
);

ALTER TABLE "stripe"."features" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "stripe"."invoices" (
    "_raw_data" "jsonb" NOT NULL,
    "_last_synced_at" timestamp with time zone,
    "_updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "_account_id" "text" NOT NULL,
    "id" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'id'::"text")) STORED NOT NULL,
    "account_country" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'account_country'::"text")) STORED,
    "account_name" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'account_name'::"text")) STORED,
    "amount_due" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'amount_due'::"text"), ''::"text"))::bigint) STORED,
    "amount_paid" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'amount_paid'::"text"), ''::"text"))::bigint) STORED,
    "amount_remaining" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'amount_remaining'::"text"), ''::"text"))::bigint) STORED,
    "application_fee_amount" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'application_fee_amount'::"text"), ''::"text"))::bigint) STORED,
    "attempt_count" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'attempt_count'::"text"), ''::"text"))::bigint) STORED,
    "attempted" boolean GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'attempted'::"text"), ''::"text"))::boolean) STORED,
    "auto_advance" boolean GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'auto_advance'::"text"), ''::"text"))::boolean) STORED,
    "billing_reason" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'billing_reason'::"text")) STORED,
    "charge" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'charge'::"text")) = 'object'::"text") AND (("_raw_data" -> 'charge'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'charge'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'charge'::"text")
END) STORED,
    "collection_method" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'collection_method'::"text")) STORED,
    "created" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'created'::"text"), ''::"text"))::bigint) STORED,
    "currency" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'currency'::"text")) STORED,
    "custom_fields" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'custom_fields'::"text")) STORED,
    "customer" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'customer'::"text")) = 'object'::"text") AND (("_raw_data" -> 'customer'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'customer'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'customer'::"text")
END) STORED,
    "customer_address" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'customer_address'::"text")) STORED,
    "customer_email" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'customer_email'::"text")) STORED,
    "customer_name" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'customer_name'::"text")) STORED,
    "customer_phone" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'customer_phone'::"text")) STORED,
    "customer_shipping" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'customer_shipping'::"text")) STORED,
    "customer_tax_exempt" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'customer_tax_exempt'::"text")) STORED,
    "customer_tax_ids" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'customer_tax_ids'::"text")) STORED,
    "default_payment_method" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'default_payment_method'::"text")) = 'object'::"text") AND (("_raw_data" -> 'default_payment_method'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'default_payment_method'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'default_payment_method'::"text")
END) STORED,
    "default_source" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'default_source'::"text")) = 'object'::"text") AND (("_raw_data" -> 'default_source'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'default_source'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'default_source'::"text")
END) STORED,
    "default_tax_rates" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'default_tax_rates'::"text")) STORED,
    "description" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'description'::"text")) STORED,
    "discount" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'discount'::"text")) STORED,
    "discounts" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'discounts'::"text")) STORED,
    "due_date" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'due_date'::"text"), ''::"text"))::bigint) STORED,
    "ending_balance" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'ending_balance'::"text"), ''::"text"))::bigint) STORED,
    "footer" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'footer'::"text")) STORED,
    "hosted_invoice_url" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'hosted_invoice_url'::"text")) STORED,
    "invoice_pdf" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'invoice_pdf'::"text")) STORED,
    "lines" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'lines'::"text")) STORED,
    "livemode" boolean GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'livemode'::"text"), ''::"text"))::boolean) STORED,
    "metadata" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'metadata'::"text")) STORED,
    "next_payment_attempt" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'next_payment_attempt'::"text"), ''::"text"))::bigint) STORED,
    "number" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'number'::"text")) STORED,
    "object" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'object'::"text")) STORED,
    "paid" boolean GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'paid'::"text"), ''::"text"))::boolean) STORED,
    "payment_intent" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'payment_intent'::"text")) = 'object'::"text") AND (("_raw_data" -> 'payment_intent'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'payment_intent'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'payment_intent'::"text")
END) STORED,
    "period_end" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'period_end'::"text"), ''::"text"))::bigint) STORED,
    "period_start" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'period_start'::"text"), ''::"text"))::bigint) STORED,
    "post_payment_credit_notes_amount" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'post_payment_credit_notes_amount'::"text"), ''::"text"))::bigint) STORED,
    "pre_payment_credit_notes_amount" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'pre_payment_credit_notes_amount'::"text"), ''::"text"))::bigint) STORED,
    "receipt_number" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'receipt_number'::"text")) STORED,
    "starting_balance" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'starting_balance'::"text"), ''::"text"))::bigint) STORED,
    "statement_descriptor" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'statement_descriptor'::"text")) STORED,
    "status" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'status'::"text")) STORED,
    "status_transitions" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'status_transitions'::"text")) STORED,
    "subscription" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'subscription'::"text")) = 'object'::"text") AND (("_raw_data" -> 'subscription'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'subscription'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'subscription'::"text")
END) STORED,
    "subscription_proration_date" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'subscription_proration_date'::"text"), ''::"text"))::bigint) STORED,
    "subtotal" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'subtotal'::"text"), ''::"text"))::bigint) STORED,
    "tax" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'tax'::"text"), ''::"text"))::bigint) STORED,
    "threshold_reason" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'threshold_reason'::"text")) STORED,
    "total" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'total'::"text"), ''::"text"))::bigint) STORED,
    "total_discount_amounts" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'total_discount_amounts'::"text")) STORED,
    "total_tax_amounts" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'total_tax_amounts'::"text")) STORED,
    "transfer_data" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'transfer_data'::"text")) STORED,
    "webhooks_delivered_at" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'webhooks_delivered_at'::"text"), ''::"text"))::bigint) STORED
);

ALTER TABLE "stripe"."invoices" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "stripe"."payment_intents" (
    "_raw_data" "jsonb" NOT NULL,
    "_last_synced_at" timestamp with time zone,
    "_updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "_account_id" "text" NOT NULL,
    "id" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'id'::"text")) STORED NOT NULL,
    "amount" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'amount'::"text"), ''::"text"))::bigint) STORED,
    "amount_capturable" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'amount_capturable'::"text"), ''::"text"))::bigint) STORED,
    "amount_received" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'amount_received'::"text"), ''::"text"))::bigint) STORED,
    "application" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'application'::"text")) = 'object'::"text") AND (("_raw_data" -> 'application'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'application'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'application'::"text")
END) STORED,
    "application_fee_amount" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'application_fee_amount'::"text"), ''::"text"))::bigint) STORED,
    "canceled_at" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'canceled_at'::"text"), ''::"text"))::bigint) STORED,
    "cancellation_reason" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'cancellation_reason'::"text")) STORED,
    "capture_method" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'capture_method'::"text")) STORED,
    "charges" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'charges'::"text")) STORED,
    "client_secret" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'client_secret'::"text")) STORED,
    "confirmation_method" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'confirmation_method'::"text")) STORED,
    "created" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'created'::"text"), ''::"text"))::bigint) STORED,
    "currency" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'currency'::"text")) STORED,
    "customer" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'customer'::"text")) = 'object'::"text") AND (("_raw_data" -> 'customer'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'customer'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'customer'::"text")
END) STORED,
    "description" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'description'::"text")) STORED,
    "invoice" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'invoice'::"text")) = 'object'::"text") AND (("_raw_data" -> 'invoice'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'invoice'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'invoice'::"text")
END) STORED,
    "last_payment_error" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'last_payment_error'::"text")) STORED,
    "livemode" boolean GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'livemode'::"text"), ''::"text"))::boolean) STORED,
    "metadata" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'metadata'::"text")) STORED,
    "next_action" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'next_action'::"text")) STORED,
    "object" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'object'::"text")) STORED,
    "on_behalf_of" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'on_behalf_of'::"text")) = 'object'::"text") AND (("_raw_data" -> 'on_behalf_of'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'on_behalf_of'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'on_behalf_of'::"text")
END) STORED,
    "payment_method" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'payment_method'::"text")) = 'object'::"text") AND (("_raw_data" -> 'payment_method'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'payment_method'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'payment_method'::"text")
END) STORED,
    "payment_method_options" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'payment_method_options'::"text")) STORED,
    "payment_method_types" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'payment_method_types'::"text")) STORED,
    "receipt_email" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'receipt_email'::"text")) STORED,
    "review" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'review'::"text")) = 'object'::"text") AND (("_raw_data" -> 'review'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'review'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'review'::"text")
END) STORED,
    "setup_future_usage" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'setup_future_usage'::"text")) STORED,
    "shipping" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'shipping'::"text")) STORED,
    "statement_descriptor" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'statement_descriptor'::"text")) STORED,
    "statement_descriptor_suffix" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'statement_descriptor_suffix'::"text")) STORED,
    "status" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'status'::"text")) STORED,
    "transfer_data" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'transfer_data'::"text")) STORED,
    "transfer_group" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'transfer_group'::"text")) STORED
);

ALTER TABLE "stripe"."payment_intents" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "stripe"."payment_methods" (
    "_raw_data" "jsonb" NOT NULL,
    "_last_synced_at" timestamp with time zone,
    "_updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "_account_id" "text" NOT NULL,
    "id" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'id'::"text")) STORED NOT NULL,
    "alipay" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'alipay'::"text")) STORED,
    "au_becs_debit" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'au_becs_debit'::"text")) STORED,
    "bacs_debit" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'bacs_debit'::"text")) STORED,
    "bancontact" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'bancontact'::"text")) STORED,
    "billing_details" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'billing_details'::"text")) STORED,
    "card" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'card'::"text")) STORED,
    "card_present" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'card_present'::"text")) STORED,
    "created" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'created'::"text"), ''::"text"))::bigint) STORED,
    "customer" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'customer'::"text")) = 'object'::"text") AND (("_raw_data" -> 'customer'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'customer'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'customer'::"text")
END) STORED,
    "eps" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'eps'::"text")) STORED,
    "fpx" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'fpx'::"text")) STORED,
    "giropay" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'giropay'::"text")) STORED,
    "ideal" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'ideal'::"text")) STORED,
    "interac_present" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'interac_present'::"text")) STORED,
    "livemode" boolean GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'livemode'::"text"), ''::"text"))::boolean) STORED,
    "metadata" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'metadata'::"text")) STORED,
    "object" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'object'::"text")) STORED,
    "p24" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'p24'::"text")) STORED,
    "sepa_debit" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'sepa_debit'::"text")) STORED,
    "type" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'type'::"text")) STORED
);

ALTER TABLE "stripe"."payment_methods" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "stripe"."plans" (
    "_raw_data" "jsonb" NOT NULL,
    "_last_synced_at" timestamp with time zone,
    "_updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "_account_id" "text" NOT NULL,
    "id" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'id'::"text")) STORED NOT NULL,
    "active" boolean GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'active'::"text"), ''::"text"))::boolean) STORED,
    "aggregate_usage" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'aggregate_usage'::"text")) STORED,
    "amount" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'amount'::"text"), ''::"text"))::bigint) STORED,
    "amount_decimal" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'amount_decimal'::"text")) STORED,
    "billing_scheme" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'billing_scheme'::"text")) STORED,
    "created" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'created'::"text"), ''::"text"))::bigint) STORED,
    "currency" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'currency'::"text")) STORED,
    "interval" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'interval'::"text")) STORED,
    "interval_count" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'interval_count'::"text"), ''::"text"))::bigint) STORED,
    "livemode" boolean GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'livemode'::"text"), ''::"text"))::boolean) STORED,
    "metadata" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'metadata'::"text")) STORED,
    "nickname" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'nickname'::"text")) STORED,
    "object" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'object'::"text")) STORED,
    "product" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'product'::"text")) = 'object'::"text") AND (("_raw_data" -> 'product'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'product'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'product'::"text")
END) STORED,
    "tiers" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'tiers'::"text")) STORED,
    "tiers_mode" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'tiers_mode'::"text")) STORED,
    "transform_usage" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'transform_usage'::"text")) STORED,
    "trial_period_days" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'trial_period_days'::"text"), ''::"text"))::bigint) STORED,
    "usage_type" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'usage_type'::"text")) STORED
);

ALTER TABLE "stripe"."plans" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "stripe"."prices" (
    "_raw_data" "jsonb" NOT NULL,
    "_last_synced_at" timestamp with time zone,
    "_updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "_account_id" "text" NOT NULL,
    "id" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'id'::"text")) STORED NOT NULL,
    "active" boolean GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'active'::"text"), ''::"text"))::boolean) STORED,
    "billing_scheme" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'billing_scheme'::"text")) STORED,
    "created" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'created'::"text"), ''::"text"))::bigint) STORED,
    "currency" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'currency'::"text")) STORED,
    "livemode" boolean GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'livemode'::"text"), ''::"text"))::boolean) STORED,
    "lookup_key" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'lookup_key'::"text")) STORED,
    "metadata" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'metadata'::"text")) STORED,
    "nickname" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'nickname'::"text")) STORED,
    "object" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'object'::"text")) STORED,
    "product" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'product'::"text")) = 'object'::"text") AND (("_raw_data" -> 'product'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'product'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'product'::"text")
END) STORED,
    "recurring" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'recurring'::"text")) STORED,
    "tiers" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'tiers'::"text")) STORED,
    "tiers_mode" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'tiers_mode'::"text")) STORED,
    "transform_quantity" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'transform_quantity'::"text")) STORED,
    "type" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'type'::"text")) STORED,
    "unit_amount" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'unit_amount'::"text"), ''::"text"))::bigint) STORED,
    "unit_amount_decimal" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'unit_amount_decimal'::"text")) STORED
);

ALTER TABLE "stripe"."prices" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "stripe"."products" (
    "_raw_data" "jsonb" NOT NULL,
    "_last_synced_at" timestamp with time zone,
    "_updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "_account_id" "text" NOT NULL,
    "id" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'id'::"text")) STORED NOT NULL,
    "active" boolean GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'active'::"text"), ''::"text"))::boolean) STORED,
    "attributes" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'attributes'::"text")) STORED,
    "caption" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'caption'::"text")) STORED,
    "created" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'created'::"text"), ''::"text"))::bigint) STORED,
    "deactivate_on" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'deactivate_on'::"text")) STORED,
    "description" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'description'::"text")) STORED,
    "images" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'images'::"text")) STORED,
    "livemode" boolean GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'livemode'::"text"), ''::"text"))::boolean) STORED,
    "metadata" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'metadata'::"text")) STORED,
    "name" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'name'::"text")) STORED,
    "object" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'object'::"text")) STORED,
    "package_dimensions" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'package_dimensions'::"text")) STORED,
    "shippable" boolean GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'shippable'::"text"), ''::"text"))::boolean) STORED,
    "statement_descriptor" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'statement_descriptor'::"text")) STORED,
    "type" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'type'::"text")) STORED,
    "unit_label" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'unit_label'::"text")) STORED,
    "updated" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'updated'::"text"), ''::"text"))::bigint) STORED,
    "url" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'url'::"text")) STORED
);

ALTER TABLE "stripe"."products" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "stripe"."refunds" (
    "_raw_data" "jsonb" NOT NULL,
    "_last_synced_at" timestamp with time zone,
    "_updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "_account_id" "text" NOT NULL,
    "id" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'id'::"text")) STORED NOT NULL,
    "amount" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'amount'::"text"), ''::"text"))::bigint) STORED,
    "balance_transaction" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'balance_transaction'::"text")) = 'object'::"text") AND (("_raw_data" -> 'balance_transaction'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'balance_transaction'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'balance_transaction'::"text")
END) STORED,
    "charge" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'charge'::"text")) = 'object'::"text") AND (("_raw_data" -> 'charge'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'charge'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'charge'::"text")
END) STORED,
    "created" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'created'::"text"), ''::"text"))::bigint) STORED,
    "currency" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'currency'::"text")) STORED,
    "description" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'description'::"text")) STORED,
    "failure_balance_transaction" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'failure_balance_transaction'::"text")) = 'object'::"text") AND (("_raw_data" -> 'failure_balance_transaction'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'failure_balance_transaction'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'failure_balance_transaction'::"text")
END) STORED,
    "failure_reason" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'failure_reason'::"text")) STORED,
    "metadata" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'metadata'::"text")) STORED,
    "object" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'object'::"text")) STORED,
    "payment_intent" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'payment_intent'::"text")) = 'object'::"text") AND (("_raw_data" -> 'payment_intent'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'payment_intent'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'payment_intent'::"text")
END) STORED,
    "reason" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'reason'::"text")) STORED,
    "receipt_number" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'receipt_number'::"text")) STORED,
    "source_transfer_reversal" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'source_transfer_reversal'::"text")) = 'object'::"text") AND (("_raw_data" -> 'source_transfer_reversal'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'source_transfer_reversal'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'source_transfer_reversal'::"text")
END) STORED,
    "status" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'status'::"text")) STORED,
    "transfer_reversal" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'transfer_reversal'::"text")) = 'object'::"text") AND (("_raw_data" -> 'transfer_reversal'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'transfer_reversal'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'transfer_reversal'::"text")
END) STORED
);

ALTER TABLE "stripe"."refunds" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "stripe"."reviews" (
    "_raw_data" "jsonb" NOT NULL,
    "_last_synced_at" timestamp with time zone,
    "_updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "_account_id" "text" NOT NULL,
    "id" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'id'::"text")) STORED NOT NULL,
    "billing_zip" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'billing_zip'::"text")) STORED,
    "charge" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'charge'::"text")) = 'object'::"text") AND (("_raw_data" -> 'charge'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'charge'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'charge'::"text")
END) STORED,
    "closed_reason" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'closed_reason'::"text")) STORED,
    "created" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'created'::"text"), ''::"text"))::bigint) STORED,
    "ip_address" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'ip_address'::"text")) STORED,
    "ip_address_location" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'ip_address_location'::"text")) STORED,
    "livemode" boolean GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'livemode'::"text"), ''::"text"))::boolean) STORED,
    "object" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'object'::"text")) STORED,
    "open" boolean GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'open'::"text"), ''::"text"))::boolean) STORED,
    "opened_reason" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'opened_reason'::"text")) STORED,
    "payment_intent" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'payment_intent'::"text")) = 'object'::"text") AND (("_raw_data" -> 'payment_intent'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'payment_intent'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'payment_intent'::"text")
END) STORED,
    "reason" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'reason'::"text")) STORED,
    "session" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'session'::"text")) STORED
);

ALTER TABLE "stripe"."reviews" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "stripe"."setup_intents" (
    "_raw_data" "jsonb" NOT NULL,
    "_last_synced_at" timestamp with time zone,
    "_updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "_account_id" "text" NOT NULL,
    "id" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'id'::"text")) STORED NOT NULL,
    "application" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'application'::"text")) = 'object'::"text") AND (("_raw_data" -> 'application'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'application'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'application'::"text")
END) STORED,
    "cancellation_reason" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'cancellation_reason'::"text")) STORED,
    "client_secret" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'client_secret'::"text")) STORED,
    "created" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'created'::"text"), ''::"text"))::bigint) STORED,
    "customer" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'customer'::"text")) = 'object'::"text") AND (("_raw_data" -> 'customer'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'customer'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'customer'::"text")
END) STORED,
    "description" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'description'::"text")) STORED,
    "last_setup_error" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'last_setup_error'::"text")) STORED,
    "livemode" boolean GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'livemode'::"text"), ''::"text"))::boolean) STORED,
    "mandate" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'mandate'::"text")) = 'object'::"text") AND (("_raw_data" -> 'mandate'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'mandate'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'mandate'::"text")
END) STORED,
    "metadata" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'metadata'::"text")) STORED,
    "next_action" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'next_action'::"text")) STORED,
    "object" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'object'::"text")) STORED,
    "on_behalf_of" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'on_behalf_of'::"text")) = 'object'::"text") AND (("_raw_data" -> 'on_behalf_of'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'on_behalf_of'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'on_behalf_of'::"text")
END) STORED,
    "payment_method" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'payment_method'::"text")) = 'object'::"text") AND (("_raw_data" -> 'payment_method'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'payment_method'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'payment_method'::"text")
END) STORED,
    "payment_method_options" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'payment_method_options'::"text")) STORED,
    "payment_method_types" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'payment_method_types'::"text")) STORED,
    "single_use_mandate" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'single_use_mandate'::"text")) = 'object'::"text") AND (("_raw_data" -> 'single_use_mandate'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'single_use_mandate'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'single_use_mandate'::"text")
END) STORED,
    "status" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'status'::"text")) STORED,
    "usage" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'usage'::"text")) STORED
);

ALTER TABLE "stripe"."setup_intents" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "stripe"."subscription_items" (
    "_raw_data" "jsonb" NOT NULL,
    "_last_synced_at" timestamp with time zone,
    "_updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "_account_id" "text" NOT NULL,
    "id" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'id'::"text")) STORED NOT NULL,
    "billing_thresholds" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'billing_thresholds'::"text")) STORED,
    "created" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'created'::"text"), ''::"text"))::bigint) STORED,
    "deleted" boolean GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'deleted'::"text"), ''::"text"))::boolean) STORED,
    "metadata" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'metadata'::"text")) STORED,
    "object" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'object'::"text")) STORED,
    "price" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'price'::"text")) STORED,
    "quantity" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'quantity'::"text"), ''::"text"))::bigint) STORED,
    "subscription" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'subscription'::"text")) STORED,
    "tax_rates" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'tax_rates'::"text")) STORED
);

ALTER TABLE "stripe"."subscription_items" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "stripe"."subscription_schedules" (
    "_raw_data" "jsonb" NOT NULL,
    "_last_synced_at" timestamp with time zone,
    "_updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "_account_id" "text" NOT NULL,
    "id" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'id'::"text")) STORED NOT NULL,
    "canceled_at" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'canceled_at'::"text"), ''::"text"))::bigint) STORED,
    "completed_at" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'completed_at'::"text"), ''::"text"))::bigint) STORED,
    "created" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'created'::"text"), ''::"text"))::bigint) STORED,
    "current_phase" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'current_phase'::"text")) STORED,
    "customer" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'customer'::"text")) = 'object'::"text") AND (("_raw_data" -> 'customer'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'customer'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'customer'::"text")
END) STORED,
    "default_settings" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'default_settings'::"text")) STORED,
    "end_behavior" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'end_behavior'::"text")) STORED,
    "livemode" boolean GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'livemode'::"text"), ''::"text"))::boolean) STORED,
    "metadata" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'metadata'::"text")) STORED,
    "object" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'object'::"text")) STORED,
    "phases" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'phases'::"text")) STORED,
    "released_at" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'released_at'::"text"), ''::"text"))::bigint) STORED,
    "released_subscription" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'released_subscription'::"text")) STORED,
    "status" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'status'::"text")) STORED,
    "subscription" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'subscription'::"text")) = 'object'::"text") AND (("_raw_data" -> 'subscription'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'subscription'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'subscription'::"text")
END) STORED
);

ALTER TABLE "stripe"."subscription_schedules" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "stripe"."subscriptions" (
    "_raw_data" "jsonb" NOT NULL,
    "_last_synced_at" timestamp with time zone,
    "_updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "_account_id" "text" NOT NULL,
    "id" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'id'::"text")) STORED NOT NULL,
    "application_fee_percent" numeric GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'application_fee_percent'::"text"), ''::"text"))::numeric) STORED,
    "billing_cycle_anchor" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'billing_cycle_anchor'::"text"), ''::"text"))::bigint) STORED,
    "billing_thresholds" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'billing_thresholds'::"text")) STORED,
    "cancel_at" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'cancel_at'::"text"), ''::"text"))::bigint) STORED,
    "cancel_at_period_end" boolean GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'cancel_at_period_end'::"text"), ''::"text"))::boolean) STORED,
    "canceled_at" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'canceled_at'::"text"), ''::"text"))::bigint) STORED,
    "collection_method" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'collection_method'::"text")) STORED,
    "created" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'created'::"text"), ''::"text"))::bigint) STORED,
    "current_period_end" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'current_period_end'::"text"), ''::"text"))::bigint) STORED,
    "current_period_start" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'current_period_start'::"text"), ''::"text"))::bigint) STORED,
    "customer" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'customer'::"text")) = 'object'::"text") AND (("_raw_data" -> 'customer'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'customer'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'customer'::"text")
END) STORED,
    "days_until_due" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'days_until_due'::"text"), ''::"text"))::bigint) STORED,
    "default_payment_method" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'default_payment_method'::"text")) = 'object'::"text") AND (("_raw_data" -> 'default_payment_method'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'default_payment_method'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'default_payment_method'::"text")
END) STORED,
    "default_source" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'default_source'::"text")) = 'object'::"text") AND (("_raw_data" -> 'default_source'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'default_source'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'default_source'::"text")
END) STORED,
    "default_tax_rates" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'default_tax_rates'::"text")) STORED,
    "discount" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'discount'::"text")) STORED,
    "ended_at" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'ended_at'::"text"), ''::"text"))::bigint) STORED,
    "items" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'items'::"text")) STORED,
    "latest_invoice" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'latest_invoice'::"text")) = 'object'::"text") AND (("_raw_data" -> 'latest_invoice'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'latest_invoice'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'latest_invoice'::"text")
END) STORED,
    "livemode" boolean GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'livemode'::"text"), ''::"text"))::boolean) STORED,
    "metadata" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'metadata'::"text")) STORED,
    "next_pending_invoice_item_invoice" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'next_pending_invoice_item_invoice'::"text"), ''::"text"))::bigint) STORED,
    "object" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'object'::"text")) STORED,
    "pause_collection" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'pause_collection'::"text")) STORED,
    "pending_invoice_item_interval" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'pending_invoice_item_interval'::"text")) STORED,
    "pending_setup_intent" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'pending_setup_intent'::"text")) = 'object'::"text") AND (("_raw_data" -> 'pending_setup_intent'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'pending_setup_intent'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'pending_setup_intent'::"text")
END) STORED,
    "pending_update" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'pending_update'::"text")) STORED,
    "quantity" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'quantity'::"text"), ''::"text"))::bigint) STORED,
    "schedule" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'schedule'::"text")) = 'object'::"text") AND (("_raw_data" -> 'schedule'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'schedule'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'schedule'::"text")
END) STORED,
    "start_date" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'start_date'::"text"), ''::"text"))::bigint) STORED,
    "status" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'status'::"text")) STORED,
    "transfer_data" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'transfer_data'::"text")) STORED,
    "trial_end" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'trial_end'::"text"), ''::"text"))::bigint) STORED,
    "trial_start" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'trial_start'::"text"), ''::"text"))::bigint) STORED
);

ALTER TABLE "stripe"."subscriptions" OWNER TO "postgres";

CREATE OR REPLACE VIEW "stripe"."sync_obj_progress" AS
 SELECT "_account_id" AS "account_id",
    "run_started_at",
    "object",
    "round"(((100.0 * ("count"(*) FILTER (WHERE ("status" = 'complete'::"text")))::numeric) / (NULLIF("count"(*), 0))::numeric), 1) AS "pct_complete",
    COALESCE("sum"("processed_count"), (0)::bigint) AS "processed"
   FROM "stripe"."_sync_obj_runs" "r"
  WHERE ("run_started_at" = ( SELECT "max"("s"."started_at") AS "max"
           FROM "stripe"."_sync_runs" "s"
          WHERE ("s"."_account_id" = "r"."_account_id")))
  GROUP BY "_account_id", "run_started_at", "object";

ALTER VIEW "stripe"."sync_obj_progress" OWNER TO "postgres";

CREATE OR REPLACE VIEW "stripe"."sync_runs" AS
 SELECT "r"."_account_id" AS "account_id",
    "r"."started_at",
    "r"."closed_at",
    "r"."triggered_by",
    "r"."max_concurrent",
    COALESCE("sum"("o"."processed_count"), (0)::bigint) AS "total_processed",
    "count"("o".*) AS "total_objects",
    "count"(*) FILTER (WHERE ("o"."status" = 'complete'::"text")) AS "complete_count",
    "count"(*) FILTER (WHERE ("o"."status" = 'error'::"text")) AS "error_count",
    "count"(*) FILTER (WHERE ("o"."status" = 'running'::"text")) AS "running_count",
    "count"(*) FILTER (WHERE ("o"."status" = 'pending'::"text")) AS "pending_count",
    "string_agg"("o"."error_message", '; '::"text") FILTER (WHERE ("o"."error_message" IS NOT NULL)) AS "error_message",
        CASE
            WHEN (("r"."closed_at" IS NULL) AND ("count"(*) FILTER (WHERE ("o"."status" = 'running'::"text")) > 0)) THEN 'running'::"text"
            WHEN (("r"."closed_at" IS NULL) AND (("count"("o".*) = 0) OR ("count"("o".*) = "count"(*) FILTER (WHERE ("o"."status" = 'pending'::"text"))))) THEN 'pending'::"text"
            WHEN ("r"."closed_at" IS NULL) THEN 'running'::"text"
            WHEN ("count"(*) FILTER (WHERE ("o"."status" = 'error'::"text")) > 0) THEN 'error'::"text"
            ELSE 'complete'::"text"
        END AS "status"
   FROM ("stripe"."_sync_runs" "r"
     LEFT JOIN "stripe"."_sync_obj_runs" "o" ON ((("o"."_account_id" = "r"."_account_id") AND ("o"."run_started_at" = "r"."started_at"))))
  GROUP BY "r"."_account_id", "r"."started_at", "r"."closed_at", "r"."triggered_by", "r"."max_concurrent";

ALTER VIEW "stripe"."sync_runs" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "stripe"."tax_ids" (
    "_raw_data" "jsonb" NOT NULL,
    "_last_synced_at" timestamp with time zone,
    "_updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "_account_id" "text" NOT NULL,
    "id" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'id'::"text")) STORED NOT NULL,
    "country" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'country'::"text")) STORED,
    "created" bigint GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'created'::"text"), ''::"text"))::bigint) STORED,
    "customer" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("jsonb_typeof"(("_raw_data" -> 'customer'::"text")) = 'object'::"text") AND (("_raw_data" -> 'customer'::"text") ? 'id'::"text")) THEN (("_raw_data" -> 'customer'::"text") ->> 'id'::"text")
    ELSE ("_raw_data" ->> 'customer'::"text")
END) STORED,
    "livemode" boolean GENERATED ALWAYS AS ((NULLIF(("_raw_data" ->> 'livemode'::"text"), ''::"text"))::boolean) STORED,
    "object" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'object'::"text")) STORED,
    "type" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'type'::"text")) STORED,
    "value" "text" GENERATED ALWAYS AS (("_raw_data" ->> 'value'::"text")) STORED,
    "verification" "jsonb" GENERATED ALWAYS AS (("_raw_data" -> 'verification'::"text")) STORED
);

ALTER TABLE "stripe"."tax_ids" OWNER TO "postgres";

ALTER TABLE ONLY "public"."zaposleni"
    ADD CONSTRAINT "Zaposleni_email_key" UNIQUE ("email");

ALTER TABLE ONLY "public"."zaposleni"
    ADD CONSTRAINT "Zaposleni_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."admin_audit_log"
    ADD CONSTRAINT "admin_audit_log_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."admin_users"
    ADD CONSTRAINT "admin_users_auth_user_id_key" UNIQUE ("auth_user_id");

ALTER TABLE ONLY "public"."admin_users"
    ADD CONSTRAINT "admin_users_email_key" UNIQUE ("email");

ALTER TABLE ONLY "public"."admin_users"
    ADD CONSTRAINT "admin_users_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."agent_conversations"
    ADD CONSTRAINT "agent_conversations_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."agent_conversations"
    ADD CONSTRAINT "agent_conversations_user_id_key" UNIQUE ("user_id");

ALTER TABLE ONLY "public"."agent_cost_summary"
    ADD CONSTRAINT "agent_cost_summary_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."agent_cost_summary"
    ADD CONSTRAINT "agent_cost_summary_user_id_agent_type_date_key" UNIQUE ("user_id", "agent_type", "date");

ALTER TABLE ONLY "public"."agent_definitions"
    ADD CONSTRAINT "agent_definitions_agent_type_key" UNIQUE ("agent_type");

ALTER TABLE ONLY "public"."agent_definitions"
    ADD CONSTRAINT "agent_definitions_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."agent_job_reports"
    ADD CONSTRAINT "agent_job_reports_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."agent_jobs"
    ADD CONSTRAINT "agent_jobs_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."agent_logs"
    ADD CONSTRAINT "agent_logs_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."agent_matches"
    ADD CONSTRAINT "agent_matches_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."agent_material_lists"
    ADD CONSTRAINT "agent_material_lists_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."agent_quote_drafts"
    ADD CONSTRAINT "agent_quote_drafts_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."agent_user_memory"
    ADD CONSTRAINT "agent_user_memory_pkey" PRIMARY KEY ("user_id");

ALTER TABLE ONLY "public"."ai_agent_conversations"
    ADD CONSTRAINT "ai_agent_conversations_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."ai_usage_logs"
    ADD CONSTRAINT "ai_usage_logs_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."alert_log"
    ADD CONSTRAINT "alert_log_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."analytics_events"
    ADD CONSTRAINT "analytics_events_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."assignments"
    ADD CONSTRAINT "assignments_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."calendar_connections"
    ADD CONSTRAINT "calendar_connections_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."categories"
    ADD CONSTRAINT "categories_name_key" UNIQUE ("name");

ALTER TABLE ONLY "public"."categories"
    ADD CONSTRAINT "categories_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."categories"
    ADD CONSTRAINT "categories_slug_key" UNIQUE ("slug");

ALTER TABLE ONLY "public"."commission_logs"
    ADD CONSTRAINT "commission_logs_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."conversation"
    ADD CONSTRAINT "conversation_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."conversation"
    ADD CONSTRAINT "conversation_twilio_conversation_sid_key" UNIQUE ("twilio_conversation_sid");

ALTER TABLE ONLY "public"."craftworker_profile"
    ADD CONSTRAINT "craftworker_profile_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."craftworker_profile"
    ADD CONSTRAINT "craftworker_profile_user_id_key" UNIQUE ("user_id");

ALTER TABLE ONLY "public"."data_records"
    ADD CONSTRAINT "data_records_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."escrow_audit_log"
    ADD CONSTRAINT "escrow_audit_log_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."escrow_holds"
    ADD CONSTRAINT "escrow_holds_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."escrow_transactions"
    ADD CONSTRAINT "escrow_transactions_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."event_dlq"
    ADD CONSTRAINT "event_dlq_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."event_log"
    ADD CONSTRAINT "event_log_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."event_outbox"
    ADD CONSTRAINT "event_outbox_idempotency_key_key" UNIQUE ("idempotency_key");

ALTER TABLE ONLY "public"."event_outbox"
    ADD CONSTRAINT "event_outbox_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."event_processing_log"
    ADD CONSTRAINT "event_processing_log_idempotency_key_key" UNIQUE ("idempotency_key");

ALTER TABLE ONLY "public"."event_processing_log"
    ADD CONSTRAINT "event_processing_log_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."hitl_approvals"
    ADD CONSTRAINT "hitl_approvals_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."inquiries"
    ADD CONSTRAINT "inquiries_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."job"
    ADD CONSTRAINT "job_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."job_queue"
    ADD CONSTRAINT "job_queue_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."job_reports"
    ADD CONSTRAINT "job_reports_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."marketplace_events"
    ADD CONSTRAINT "marketplace_events_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."matching_logs"
    ADD CONSTRAINT "matching_logs_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."materials_lists"
    ADD CONSTRAINT "materials_lists_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."message"
    ADD CONSTRAINT "message_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."notifications"
    ADD CONSTRAINT "notifications_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."obrtnik_availability"
    ADD CONSTRAINT "obrtnik_availability_obrtnik_id_day_of_week_key" UNIQUE ("obrtnik_id", "day_of_week");

ALTER TABLE ONLY "public"."obrtnik_availability"
    ADD CONSTRAINT "obrtnik_availability_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."obrtnik_categories"
    ADD CONSTRAINT "obrtnik_categories_pkey" PRIMARY KEY ("obrtnik_id", "category_id");

ALTER TABLE ONLY "public"."obrtnik_profiles"
    ADD CONSTRAINT "obrtnik_profiles_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."obrtnik_reviews"
    ADD CONSTRAINT "obrtnik_reviews_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."ocene"
    ADD CONSTRAINT "ocene_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."ocene"
    ADD CONSTRAINT "ocene_ponudba_id_key" UNIQUE ("ponudba_id");

ALTER TABLE ONLY "public"."offers"
    ADD CONSTRAINT "offers_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."partner_paketi"
    ADD CONSTRAINT "partner_paketi_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."partners"
    ADD CONSTRAINT "partners_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."payment"
    ADD CONSTRAINT "payment_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."payment"
    ADD CONSTRAINT "payment_stripe_payment_intent_id_key" UNIQUE ("stripe_payment_intent_id");

ALTER TABLE ONLY "public"."payouts"
    ADD CONSTRAINT "payouts_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."payouts"
    ADD CONSTRAINT "payouts_stripe_transfer_id_key" UNIQUE ("stripe_transfer_id");

ALTER TABLE ONLY "public"."ponudbe"
    ADD CONSTRAINT "ponudbe_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."ponudbe"
    ADD CONSTRAINT "ponudbe_povprasevanje_id_obrtnik_id_key" UNIQUE ("povprasevanje_id", "obrtnik_id");

ALTER TABLE ONLY "public"."portfolio_items"
    ADD CONSTRAINT "portfolio_items_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."povprasevanja"
    ADD CONSTRAINT "povprasevanja_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."profiles"
    ADD CONSTRAINT "profiles_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."profiles"
    ADD CONSTRAINT "profiles_stripe_customer_id_key" UNIQUE ("stripe_customer_id");

ALTER TABLE ONLY "public"."push_subscriptions"
    ADD CONSTRAINT "push_subscriptions_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."push_subscriptions"
    ADD CONSTRAINT "push_subscriptions_user_id_endpoint_key" UNIQUE ("user_id", "endpoint");

ALTER TABLE ONLY "public"."risk_scores"
    ADD CONSTRAINT "risk_scores_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."risk_scores"
    ADD CONSTRAINT "risk_scores_povprasevanje_id_key" UNIQUE ("povprasevanje_id");

ALTER TABLE ONLY "public"."saga_instances"
    ADD CONSTRAINT "saga_instances_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."service_areas"
    ADD CONSTRAINT "service_areas_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."service_requests"
    ADD CONSTRAINT "service_requests_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."sporocila"
    ADD CONSTRAINT "sporocila_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."task_events"
    ADD CONSTRAINT "task_events_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."task_locks"
    ADD CONSTRAINT "task_locks_pkey" PRIMARY KEY ("task_id");

ALTER TABLE ONLY "public"."task_queue_jobs"
    ADD CONSTRAINT "task_queue_jobs_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."task_sla"
    ADD CONSTRAINT "task_sla_pkey" PRIMARY KEY ("task_id");

ALTER TABLE ONLY "public"."tasks"
    ADD CONSTRAINT "tasks_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."user"
    ADD CONSTRAINT "user_email_key" UNIQUE ("email");

ALTER TABLE ONLY "public"."user"
    ADD CONSTRAINT "user_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."violation"
    ADD CONSTRAINT "violation_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "stripe"."_managed_webhooks"
    ADD CONSTRAINT "_managed_webhooks_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "stripe"."_migrations"
    ADD CONSTRAINT "_migrations_name_key" UNIQUE ("name");

ALTER TABLE ONLY "stripe"."_migrations"
    ADD CONSTRAINT "_migrations_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "stripe"."_rate_limits"
    ADD CONSTRAINT "_rate_limits_pkey" PRIMARY KEY ("key");

ALTER TABLE ONLY "stripe"."_sync_obj_runs"
    ADD CONSTRAINT "_sync_obj_runs_pkey" PRIMARY KEY ("_account_id", "run_started_at", "object", "created_gte", "created_lte");

ALTER TABLE ONLY "stripe"."_sync_runs"
    ADD CONSTRAINT "_sync_runs_pkey" PRIMARY KEY ("_account_id", "started_at");

ALTER TABLE ONLY "stripe"."accounts"
    ADD CONSTRAINT "accounts_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "stripe"."active_entitlements"
    ADD CONSTRAINT "active_entitlements_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "stripe"."charges"
    ADD CONSTRAINT "charges_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "stripe"."checkout_session_line_items"
    ADD CONSTRAINT "checkout_session_line_items_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "stripe"."checkout_sessions"
    ADD CONSTRAINT "checkout_sessions_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "stripe"."coupons"
    ADD CONSTRAINT "coupons_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "stripe"."credit_notes"
    ADD CONSTRAINT "credit_notes_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "stripe"."customers"
    ADD CONSTRAINT "customers_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "stripe"."disputes"
    ADD CONSTRAINT "disputes_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "stripe"."early_fraud_warnings"
    ADD CONSTRAINT "early_fraud_warnings_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "stripe"."features"
    ADD CONSTRAINT "features_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "stripe"."invoices"
    ADD CONSTRAINT "invoices_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "stripe"."_managed_webhooks"
    ADD CONSTRAINT "managed_webhooks_url_account_unique" UNIQUE ("url", "account_id");

ALTER TABLE ONLY "stripe"."_sync_runs"
    ADD CONSTRAINT "one_active_run_per_account_triggered_by" EXCLUDE USING "btree" ("_account_id" WITH =, COALESCE("triggered_by", 'default'::"text") WITH =) WHERE (("closed_at" IS NULL));

ALTER TABLE ONLY "stripe"."payment_intents"
    ADD CONSTRAINT "payment_intents_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "stripe"."payment_methods"
    ADD CONSTRAINT "payment_methods_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "stripe"."plans"
    ADD CONSTRAINT "plans_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "stripe"."prices"
    ADD CONSTRAINT "prices_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "stripe"."products"
    ADD CONSTRAINT "products_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "stripe"."refunds"
    ADD CONSTRAINT "refunds_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "stripe"."reviews"
    ADD CONSTRAINT "reviews_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "stripe"."setup_intents"
    ADD CONSTRAINT "setup_intents_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "stripe"."subscription_items"
    ADD CONSTRAINT "subscription_items_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "stripe"."subscription_schedules"
    ADD CONSTRAINT "subscription_schedules_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "stripe"."subscriptions"
    ADD CONSTRAINT "subscriptions_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "stripe"."tax_ids"
    ADD CONSTRAINT "tax_ids_pkey" PRIMARY KEY ("id");

CREATE INDEX "Zaposleni_aktiven_idx" ON "public"."zaposleni" USING "btree" ("aktiven");

CREATE INDEX "Zaposleni_createdAt_idx" ON "public"."zaposleni" USING "btree" ("createdAt");

CREATE INDEX "Zaposleni_vloga_idx" ON "public"."zaposleni" USING "btree" ("vloga");

CREATE INDEX "data_records_user_id_idx" ON "public"."data_records" USING "btree" ("user_id");

CREATE INDEX "idx_admin_audit_log_action" ON "public"."admin_audit_log" USING "btree" ("action");

CREATE INDEX "idx_admin_audit_log_admin_id" ON "public"."admin_audit_log" USING "btree" ("admin_id");

CREATE INDEX "idx_admin_audit_log_created_at" ON "public"."admin_audit_log" USING "btree" ("created_at" DESC);

CREATE INDEX "idx_admin_users_auth_user_id" ON "public"."admin_users" USING "btree" ("auth_user_id");

CREATE INDEX "idx_admin_users_created_by" ON "public"."admin_users" USING "btree" ("created_by");

CREATE INDEX "idx_admin_users_email" ON "public"."admin_users" USING "btree" ("email");

CREATE INDEX "idx_ae_event_occurred" ON "public"."analytics_events" USING "btree" ("event", "occurred_at" DESC);

CREATE INDEX "idx_ae_partner_id" ON "public"."analytics_events" USING "btree" ("partner_id");

CREATE INDEX "idx_ae_task_id" ON "public"."analytics_events" USING "btree" ("task_id");

CREATE INDEX "idx_agent_conversations_user_id" ON "public"."agent_conversations" USING "btree" ("user_id");

CREATE INDEX "idx_agent_cost_agent" ON "public"."agent_cost_summary" USING "btree" ("agent_type", "date" DESC);

CREATE INDEX "idx_agent_cost_user_date" ON "public"."agent_cost_summary" USING "btree" ("user_id", "date" DESC);

CREATE INDEX "idx_agent_jobs_queued" ON "public"."agent_jobs" USING "btree" ("queued_at" DESC);

CREATE INDEX "idx_agent_jobs_status" ON "public"."agent_jobs" USING "btree" ("status");

CREATE INDEX "idx_agent_jobs_status_queued" ON "public"."agent_jobs" USING "btree" ("status", "queued_at") WHERE ("status" = ANY (ARRAY['pending'::"text", 'processing'::"text"]));

CREATE INDEX "idx_agent_jobs_type" ON "public"."agent_jobs" USING "btree" ("agent_type", "job_type");

CREATE INDEX "idx_agent_jobs_user" ON "public"."agent_jobs" USING "btree" ("user_id");

CREATE INDEX "idx_agent_logs_event" ON "public"."agent_logs" USING "btree" ("event", "created_at" DESC);

CREATE INDEX "idx_agent_logs_session" ON "public"."agent_logs" USING "btree" ("session_id");

CREATE INDEX "idx_agent_logs_user" ON "public"."agent_logs" USING "btree" ("user_id", "created_at" DESC);

CREATE INDEX "idx_agent_matches_created_at" ON "public"."agent_matches" USING "btree" ("created_at" DESC);

CREATE INDEX "idx_agent_matches_povprasevanje_id" ON "public"."agent_matches" USING "btree" ("povprasevanje_id");

CREATE UNIQUE INDEX "idx_ai_analytics_date" ON "public"."ai_usage_analytics" USING "btree" ("date");

CREATE INDEX "idx_ai_logs_hash" ON "public"."ai_usage_logs" USING "btree" ("message_hash") WHERE ("message_hash" IS NOT NULL);

CREATE INDEX "idx_ai_logs_user_date" ON "public"."ai_usage_logs" USING "btree" ("user_id", "created_at" DESC);

CREATE INDEX "idx_ai_usage_cost" ON "public"."ai_usage_logs" USING "btree" ("cost_usd" DESC) WHERE ("cost_usd" > (0)::numeric);

CREATE INDEX "idx_ai_usage_created" ON "public"."ai_usage_logs" USING "btree" ("created_at" DESC);

CREATE INDEX "idx_ai_usage_logs_agent_type" ON "public"."ai_usage_logs" USING "btree" ("agent_type");

CREATE INDEX "idx_ai_usage_logs_user_date" ON "public"."ai_usage_logs" USING "btree" ("user_id", "created_at" DESC);

CREATE INDEX "idx_al_type_created" ON "public"."alert_log" USING "btree" ("alert_type", "created_at" DESC);

CREATE INDEX "idx_al_unresolved" ON "public"."alert_log" USING "btree" ("resolved", "severity") WHERE ("resolved" = false);

CREATE INDEX "idx_alert_log_created_resolved" ON "public"."alert_log" USING "btree" ("created_at", "resolved");

CREATE INDEX "idx_assignments_assigned_by" ON "public"."assignments" USING "btree" ("assigned_by");

CREATE INDEX "idx_assignments_task" ON "public"."assignments" USING "btree" ("task_id");

CREATE INDEX "idx_assignments_worker" ON "public"."assignments" USING "btree" ("worker_id");

CREATE INDEX "idx_availability_obrtnik" ON "public"."obrtnik_availability" USING "btree" ("obrtnik_id");

CREATE INDEX "idx_calendar_connections_user_id" ON "public"."calendar_connections" USING "btree" ("user_id");

CREATE INDEX "idx_categories_active" ON "public"."categories" USING "btree" ("is_active", "sort_order");

CREATE INDEX "idx_categories_name_trgm" ON "public"."categories" USING "gin" ("name" "extensions"."gin_trgm_ops");

CREATE INDEX "idx_commission_logs_created_at" ON "public"."commission_logs" USING "btree" ("created_at");

CREATE INDEX "idx_commission_logs_partner_id" ON "public"."commission_logs" USING "btree" ("partner_id");

CREATE INDEX "idx_commission_logs_status" ON "public"."commission_logs" USING "btree" ("status");

CREATE INDEX "idx_conversation_status" ON "public"."conversation" USING "btree" ("status");

CREATE INDEX "idx_conversation_twilio_sid" ON "public"."conversation" USING "btree" ("twilio_conversation_sid");

CREATE INDEX "idx_craftworker_profile_suspended" ON "public"."craftworker_profile" USING "btree" ("is_suspended");

CREATE INDEX "idx_craftworker_profile_user_id" ON "public"."craftworker_profile" USING "btree" ("user_id");

CREATE INDEX "idx_craftworker_profile_verified" ON "public"."craftworker_profile" USING "btree" ("is_verified");

CREATE INDEX "idx_epl_processed_at" ON "public"."event_processing_log" USING "btree" ("processed_at");

CREATE INDEX "idx_escrow_audit_hold_id" ON "public"."escrow_audit_log" USING "btree" ("hold_id");

CREATE INDEX "idx_escrow_audit_performed" ON "public"."escrow_audit_log" USING "btree" ("performed_at" DESC);

CREATE INDEX "idx_escrow_audit_tx_id" ON "public"."escrow_audit_log" USING "btree" ("transaction_id");

CREATE INDEX "idx_escrow_holds_created_at" ON "public"."escrow_holds" USING "btree" ("created_at");

CREATE INDEX "idx_escrow_holds_status" ON "public"."escrow_holds" USING "btree" ("status");

CREATE INDEX "idx_escrow_holds_task_id" ON "public"."escrow_holds" USING "btree" ("task_id");

CREATE INDEX "idx_escrow_tx_hold_id" ON "public"."escrow_transactions" USING "btree" ("hold_id");

CREATE INDEX "idx_escrow_tx_status" ON "public"."escrow_transactions" USING "btree" ("status", "created_at" DESC);

CREATE INDEX "idx_escrow_tx_task_id" ON "public"."escrow_transactions" USING "btree" ("task_id");

CREATE INDEX "idx_escrow_tx_type" ON "public"."escrow_transactions" USING "btree" ("type", "created_at" DESC);

CREATE INDEX "idx_escrow_tx_user_id" ON "public"."escrow_transactions" USING "btree" ("user_id");

CREATE INDEX "idx_event_dlq_original_outbox_id" ON "public"."event_dlq" USING "btree" ("original_outbox_id");

CREATE INDEX "idx_event_log_name" ON "public"."event_log" USING "btree" ("event_name", "emitted_at" DESC);

CREATE INDEX "idx_event_log_payload_task" ON "public"."event_log" USING "gin" ("payload" "jsonb_path_ops");

CREATE INDEX "idx_hitl_approvals_approver_id" ON "public"."hitl_approvals" USING "btree" ("approver_id") WHERE ("approver_id" IS NOT NULL);

CREATE INDEX "idx_hitl_approvals_created_at" ON "public"."hitl_approvals" USING "btree" ("created_at" DESC);

CREATE INDEX "idx_hitl_approvals_execution_id" ON "public"."hitl_approvals" USING "btree" ("execution_id");

CREATE INDEX "idx_hitl_approvals_status" ON "public"."hitl_approvals" USING "btree" ("status") WHERE ("status" = 'pending'::"text");

CREATE INDEX "idx_job_craftworker_id" ON "public"."job" USING "btree" ("craftworker_id");

CREATE INDEX "idx_job_created_at" ON "public"."job" USING "btree" ("created_at" DESC);

CREATE INDEX "idx_job_customer_id" ON "public"."job" USING "btree" ("customer_id");

CREATE INDEX "idx_job_queue_status" ON "public"."job_queue" USING "btree" ("status", "attempts", "created_at");

CREATE INDEX "idx_job_reports_obrtnik" ON "public"."job_reports" USING "btree" ("obrtnik_id");

CREATE INDEX "idx_job_reports_povp" ON "public"."job_reports" USING "btree" ("povprasevanje_id");

CREATE INDEX "idx_job_reports_status" ON "public"."job_reports" USING "btree" ("status");

CREATE INDEX "idx_job_status" ON "public"."job" USING "btree" ("status");

CREATE INDEX "idx_material_lists_obrtnik" ON "public"."agent_material_lists" USING "btree" ("obrtnik_id");

CREATE INDEX "idx_materials_obrtnik" ON "public"."materials_lists" USING "btree" ("obrtnik_id");

CREATE INDEX "idx_materials_povp" ON "public"."materials_lists" USING "btree" ("povprasevanje_id");

CREATE INDEX "idx_me_request_id" ON "public"."marketplace_events" USING "btree" ("request_id", "created_at" DESC);

CREATE INDEX "idx_message_conversation_id" ON "public"."message" USING "btree" ("conversation_id");

CREATE INDEX "idx_message_created_at" ON "public"."message" USING "btree" ("created_at");

CREATE INDEX "idx_message_sender_user_id" ON "public"."message" USING "btree" ("sender_user_id");

CREATE INDEX "idx_notifications_user_read" ON "public"."notifications" USING "btree" ("user_id", "read", "created_at" DESC);

CREATE INDEX "idx_notifications_user_unread" ON "public"."notifications" USING "btree" ("user_id", "read") WHERE ("read" = false);

CREATE INDEX "idx_obrtnik_available" ON "public"."obrtnik_profiles" USING "btree" ("is_available");

CREATE INDEX "idx_obrtnik_categories_category_id" ON "public"."obrtnik_categories" USING "btree" ("category_id");

CREATE INDEX "idx_obrtnik_categories_obrtnik" ON "public"."obrtnik_categories" USING "btree" ("obrtnik_id");

CREATE INDEX "idx_obrtnik_profiles_business_trgm" ON "public"."obrtnik_profiles" USING "gin" ("business_name" "extensions"."gin_trgm_ops") WHERE ("business_name" IS NOT NULL);

CREATE INDEX "idx_obrtnik_profiles_embedding" ON "public"."obrtnik_profiles" USING "hnsw" ("embedding" "extensions"."vector_cosine_ops");

CREATE INDEX "idx_obrtnik_profiles_stripe_subscription_id" ON "public"."obrtnik_profiles" USING "btree" ("stripe_subscription_id") WHERE ("stripe_subscription_id" IS NOT NULL);

CREATE INDEX "idx_obrtnik_profiles_subscription_tier" ON "public"."obrtnik_profiles" USING "btree" ("subscription_tier");

CREATE INDEX "idx_obrtnik_rating" ON "public"."obrtnik_profiles" USING "btree" ("avg_rating" DESC);

CREATE INDEX "idx_obrtnik_reviews_created_at" ON "public"."obrtnik_reviews" USING "btree" ("created_at" DESC);

CREATE INDEX "idx_obrtnik_reviews_obrtnik_id" ON "public"."obrtnik_reviews" USING "btree" ("obrtnik_id");

CREATE INDEX "idx_obrtnik_reviews_rating" ON "public"."obrtnik_reviews" USING "btree" ("rating");

CREATE INDEX "idx_obrtnik_reviews_reviewer_id" ON "public"."obrtnik_reviews" USING "btree" ("reviewer_id");

CREATE INDEX "idx_obrtnik_stripe_customer" ON "public"."obrtnik_profiles" USING "btree" ("stripe_customer_id") WHERE ("stripe_customer_id" IS NOT NULL);

CREATE INDEX "idx_obrtnik_verified" ON "public"."obrtnik_profiles" USING "btree" ("is_verified");

CREATE INDEX "idx_obrtnik_verified_available" ON "public"."obrtnik_profiles" USING "btree" ("is_verified", "is_available") WHERE (("is_verified" = true) AND ("is_available" = true));

CREATE INDEX "idx_ocene_created" ON "public"."ocene" USING "btree" ("created_at" DESC);

CREATE INDEX "idx_ocene_narocnik_id" ON "public"."ocene" USING "btree" ("narocnik_id");

CREATE INDEX "idx_ocene_obrtnik" ON "public"."ocene" USING "btree" ("obrtnik_id");

CREATE INDEX "idx_ocene_ponudba" ON "public"."ocene" USING "btree" ("ponudba_id");

CREATE INDEX "idx_ocene_public" ON "public"."ocene" USING "btree" ("is_public");

CREATE INDEX "idx_offers_partner_id" ON "public"."offers" USING "btree" ("partner_id");

CREATE INDEX "idx_offers_payment_intent_id" ON "public"."offers" USING "btree" ("payment_intent_id");

CREATE INDEX "idx_offers_request_id" ON "public"."offers" USING "btree" ("request_id");

CREATE INDEX "idx_partner_paketi_obrtnik_id" ON "public"."partner_paketi" USING "btree" ("obrtnik_id");

CREATE INDEX "idx_partner_paketi_status" ON "public"."partner_paketi" USING "btree" ("status");

CREATE INDEX "idx_partners_new_profile_id" ON "public"."partners" USING "btree" ("new_profile_id");

CREATE INDEX "idx_partners_user_id" ON "public"."partners" USING "btree" ("user_id");

CREATE INDEX "idx_payment_status" ON "public"."payment" USING "btree" ("status");

CREATE INDEX "idx_payment_stripe_payment_intent" ON "public"."payment" USING "btree" ("stripe_payment_intent_id");

CREATE INDEX "idx_payouts_craftsman_id" ON "public"."payouts" USING "btree" ("craftsman_id");

CREATE INDEX "idx_payouts_offer_id" ON "public"."payouts" USING "btree" ("offer_id");

CREATE INDEX "idx_payouts_stripe_transfer_id" ON "public"."payouts" USING "btree" ("stripe_transfer_id");

CREATE INDEX "idx_ponudbe_created" ON "public"."ponudbe" USING "btree" ("created_at" DESC);

CREATE INDEX "idx_ponudbe_embedding" ON "public"."ponudbe" USING "hnsw" ("embedding" "extensions"."vector_cosine_ops");

CREATE INDEX "idx_ponudbe_obrtnik" ON "public"."ponudbe" USING "btree" ("obrtnik_id");

CREATE INDEX "idx_ponudbe_obrtnik_povp" ON "public"."ponudbe" USING "btree" ("obrtnik_id", "povprasevanje_id");

CREATE INDEX "idx_ponudbe_povprasevanje" ON "public"."ponudbe" USING "btree" ("povprasevanje_id");

CREATE INDEX "idx_ponudbe_status" ON "public"."ponudbe" USING "btree" ("status");

CREATE INDEX "idx_ponudbe_status_created" ON "public"."ponudbe" USING "btree" ("status", "created_at" DESC);

CREATE INDEX "idx_portfolio_featured" ON "public"."portfolio_items" USING "btree" ("obrtnik_id", "is_featured") WHERE ("is_featured" = true);

CREATE INDEX "idx_portfolio_obrtnik" ON "public"."portfolio_items" USING "btree" ("obrtnik_id");

CREATE INDEX "idx_povprasevanja_category" ON "public"."povprasevanja" USING "btree" ("category_id");

CREATE INDEX "idx_povprasevanja_created" ON "public"."povprasevanja" USING "btree" ("created_at" DESC);

CREATE INDEX "idx_povprasevanja_desc_trgm" ON "public"."povprasevanja" USING "gin" ("description" "extensions"."gin_trgm_ops");

CREATE INDEX "idx_povprasevanja_location" ON "public"."povprasevanja" USING "btree" ("location_city", "location_region");

CREATE INDEX "idx_povprasevanja_narocnik" ON "public"."povprasevanja" USING "btree" ("narocnik_id");

CREATE INDEX "idx_povprasevanja_narocnik_id" ON "public"."povprasevanja" USING "btree" ("narocnik_id");

CREATE INDEX "idx_povprasevanja_obrtnik_id" ON "public"."povprasevanja" USING "btree" ("obrtnik_id");

CREATE INDEX "idx_povprasevanja_open_cat" ON "public"."povprasevanja" USING "btree" ("category_id", "created_at" DESC) WHERE ("status" = 'odprto'::"text");

CREATE INDEX "idx_povprasevanja_status" ON "public"."povprasevanja" USING "btree" ("status");

CREATE INDEX "idx_povprasevanja_status_created" ON "public"."povprasevanja" USING "btree" ("status", "created_at" DESC);

CREATE INDEX "idx_povprasevanja_title_trgm" ON "public"."povprasevanja" USING "gin" ("title" "extensions"."gin_trgm_ops");

CREATE INDEX "idx_profiles_created_at" ON "public"."profiles" USING "btree" ("created_at" DESC);

CREATE INDEX "idx_profiles_email" ON "public"."profiles" USING "btree" ("email") WHERE ("email" IS NOT NULL);

CREATE INDEX "idx_profiles_is_suspended" ON "public"."profiles" USING "btree" ("is_suspended") WHERE ("is_suspended" = true);

CREATE INDEX "idx_profiles_role" ON "public"."profiles" USING "btree" ("role");

CREATE INDEX "idx_profiles_subscription_tier" ON "public"."profiles" USING "btree" ("subscription_tier");

CREATE INDEX "idx_quote_drafts_obrtnik" ON "public"."agent_quote_drafts" USING "btree" ("obrtnik_id");

CREATE INDEX "idx_quote_drafts_povp" ON "public"."agent_quote_drafts" USING "btree" ("povprasevanje_id");

CREATE INDEX "idx_saga_instances_task_id" ON "public"."saga_instances" USING "btree" ("task_id");

CREATE UNIQUE INDEX "idx_saga_task_type" ON "public"."saga_instances" USING "btree" ("task_id", "saga_type") WHERE ("status" = 'running'::"text");

CREATE INDEX "idx_service_areas_obrtnik" ON "public"."service_areas" USING "btree" ("obrtnik_id");

CREATE INDEX "idx_service_requests_created_at" ON "public"."service_requests" USING "btree" ("created_at");

CREATE INDEX "idx_service_requests_narocnik_id" ON "public"."service_requests" USING "btree" ("narocnik_id");

CREATE INDEX "idx_service_requests_status" ON "public"."service_requests" USING "btree" ("status");

CREATE INDEX "idx_sporocila_created" ON "public"."sporocila" USING "btree" ("created_at" DESC);

CREATE INDEX "idx_sporocila_embedding" ON "public"."sporocila" USING "hnsw" ("embedding" "extensions"."vector_cosine_ops");

CREATE INDEX "idx_sporocila_is_read" ON "public"."sporocila" USING "btree" ("is_read") WHERE ("is_read" = false);

CREATE INDEX "idx_sporocila_message_trgm" ON "public"."sporocila" USING "gin" ("message" "extensions"."gin_trgm_ops") WHERE ("message" IS NOT NULL);

CREATE INDEX "idx_sporocila_povprasevanje" ON "public"."sporocila" USING "btree" ("povprasevanje_id");

CREATE INDEX "idx_sporocila_receiver" ON "public"."sporocila" USING "btree" ("receiver_id");

CREATE INDEX "idx_sporocila_sender" ON "public"."sporocila" USING "btree" ("sender_id");

CREATE INDEX "idx_sporocila_sender_receiver" ON "public"."sporocila" USING "btree" ("sender_id", "receiver_id");

CREATE INDEX "idx_sporocila_unread_receiver" ON "public"."sporocila" USING "btree" ("receiver_id", "created_at" DESC) WHERE ("is_read" = false);

CREATE INDEX "idx_task_events_actor_id" ON "public"."task_events" USING "btree" ("actor_id");

CREATE INDEX "idx_task_events_task_id" ON "public"."task_events" USING "btree" ("task_id");

CREATE INDEX "idx_task_locks_worker" ON "public"."task_locks" USING "btree" ("worker_id");

CREATE INDEX "idx_task_queue_jobs_next_attempt" ON "public"."task_queue_jobs" USING "btree" ("next_attempt_at") WHERE ("status" = 'pending'::"text");

CREATE INDEX "idx_task_queue_jobs_status" ON "public"."task_queue_jobs" USING "btree" ("status") WHERE ("status" = 'pending'::"text");

CREATE INDEX "idx_task_queue_next_attempt" ON "public"."task_queue_jobs" USING "btree" ("status", "next_attempt_at") WHERE ("status" = 'pending'::"text");

CREATE INDEX "idx_tasks_category_id" ON "public"."tasks" USING "btree" ("category_id");

CREATE INDEX "idx_tasks_customer_id" ON "public"."tasks" USING "btree" ("customer_id");

CREATE INDEX "idx_tasks_embedding" ON "public"."tasks" USING "hnsw" ("embedding" "extensions"."vector_cosine_ops");

CREATE INDEX "idx_tasks_sla_expires_at" ON "public"."tasks" USING "btree" ("sla_expires_at") WHERE ("expired_at" IS NULL);

CREATE INDEX "idx_tasks_status" ON "public"."tasks" USING "btree" ("status");

CREATE INDEX "idx_tqj_status_next" ON "public"."task_queue_jobs" USING "btree" ("status", "next_attempt_at") WHERE ("status" = ANY (ARRAY['pending'::"text", 'failed'::"text"]));

CREATE INDEX "idx_user_email" ON "public"."user" USING "btree" ("email");

CREATE INDEX "idx_user_role" ON "public"."user" USING "btree" ("role");

CREATE INDEX "idx_violation_created_at" ON "public"."violation" USING "btree" ("created_at" DESC);

CREATE INDEX "idx_violation_job_id" ON "public"."violation" USING "btree" ("job_id");

CREATE INDEX "idx_violation_severity" ON "public"."violation" USING "btree" ("severity");

CREATE INDEX "idx_violation_user_id" ON "public"."violation" USING "btree" ("user_id");

CREATE INDEX "inquiries_email_idx" ON "public"."inquiries" USING "btree" ("email");

CREATE INDEX "notifications_read_idx" ON "public"."notifications" USING "btree" ("user_id", "read");

CREATE INDEX "notifications_user_id_idx" ON "public"."notifications" USING "btree" ("user_id");

CREATE UNIQUE INDEX "partners_user_id_idx" ON "public"."partners" USING "btree" ("user_id");

CREATE INDEX "push_subscriptions_user_id_idx" ON "public"."push_subscriptions" USING "btree" ("user_id");

CREATE INDEX "idx_accounts_api_key_hashes" ON "stripe"."accounts" USING "gin" ("api_key_hashes");

CREATE INDEX "idx_active_entitlements_account_id" ON "stripe"."active_entitlements" USING "btree" ("_account_id");

CREATE INDEX "idx_charges_account_id" ON "stripe"."charges" USING "btree" ("_account_id");

CREATE INDEX "idx_checkout_session_line_items_account_id" ON "stripe"."checkout_session_line_items" USING "btree" ("_account_id");

CREATE INDEX "idx_checkout_sessions_account_id" ON "stripe"."checkout_sessions" USING "btree" ("_account_id");

CREATE INDEX "idx_coupons_account_id" ON "stripe"."coupons" USING "btree" ("_account_id");

CREATE INDEX "idx_credit_notes_account_id" ON "stripe"."credit_notes" USING "btree" ("_account_id");

CREATE INDEX "idx_customers_account_id" ON "stripe"."customers" USING "btree" ("_account_id");

CREATE INDEX "idx_disputes_account_id" ON "stripe"."disputes" USING "btree" ("_account_id");

CREATE INDEX "idx_early_fraud_warnings_account_id" ON "stripe"."early_fraud_warnings" USING "btree" ("_account_id");

CREATE INDEX "idx_features_account_id" ON "stripe"."features" USING "btree" ("_account_id");

CREATE INDEX "idx_invoices_account_id" ON "stripe"."invoices" USING "btree" ("_account_id");

CREATE INDEX "idx_managed_webhooks_enabled" ON "stripe"."_managed_webhooks" USING "btree" ("enabled");

CREATE INDEX "idx_managed_webhooks_status" ON "stripe"."_managed_webhooks" USING "btree" ("status");

CREATE INDEX "idx_payment_intents_account_id" ON "stripe"."payment_intents" USING "btree" ("_account_id");

CREATE INDEX "idx_payment_methods_account_id" ON "stripe"."payment_methods" USING "btree" ("_account_id");

CREATE INDEX "idx_plans_account_id" ON "stripe"."plans" USING "btree" ("_account_id");

CREATE INDEX "idx_prices_account_id" ON "stripe"."prices" USING "btree" ("_account_id");

CREATE INDEX "idx_products_account_id" ON "stripe"."products" USING "btree" ("_account_id");

CREATE INDEX "idx_refunds_account_id" ON "stripe"."refunds" USING "btree" ("_account_id");

CREATE INDEX "idx_reviews_account_id" ON "stripe"."reviews" USING "btree" ("_account_id");

CREATE INDEX "idx_setup_intents_account_id" ON "stripe"."setup_intents" USING "btree" ("_account_id");

CREATE INDEX "idx_subscription_items_account_id" ON "stripe"."subscription_items" USING "btree" ("_account_id");

CREATE INDEX "idx_subscription_schedules_account_id" ON "stripe"."subscription_schedules" USING "btree" ("_account_id");

CREATE INDEX "idx_subscriptions_account_id" ON "stripe"."subscriptions" USING "btree" ("_account_id");

CREATE INDEX "idx_sync_obj_runs_priority" ON "stripe"."_sync_obj_runs" USING "btree" ("_account_id", "run_started_at", "status", "priority");

CREATE INDEX "idx_sync_obj_runs_status" ON "stripe"."_sync_obj_runs" USING "btree" ("_account_id", "run_started_at", "status");

CREATE INDEX "idx_sync_runs_account_status" ON "stripe"."_sync_runs" USING "btree" ("_account_id", "closed_at");

CREATE INDEX "idx_tax_ids_account_id" ON "stripe"."tax_ids" USING "btree" ("_account_id");

CREATE OR REPLACE VIEW "public"."povprasevanja_with_stats" WITH ("security_invoker"='true') AS
 SELECT "pov"."id",
    "pov"."narocnik_id",
    "pov"."category_id",
    "pov"."title",
    "pov"."description",
    "pov"."location_city",
    "pov"."location_region",
    "pov"."location_notes",
    "pov"."urgency",
    "pov"."preferred_date_from",
    "pov"."preferred_date_to",
    "pov"."budget_min",
    "pov"."budget_max",
    "pov"."status",
    "pov"."created_at",
    "pov"."updated_at",
    "pov"."stranka_email",
    "pov"."stranka_telefon",
    "pov"."obrtnik_id",
    "pov"."notified_at",
    "pov"."attachments",
    "pov"."lat",
    "pov"."lng",
    "count"("pon"."id") AS "ponudbe_count",
    "count"(
        CASE
            WHEN ("pon"."status" = 'sprejeta'::"text") THEN 1
            ELSE NULL::integer
        END) AS "sprejete_count",
    "min"("pon"."price_estimate") AS "min_price",
    "max"("pon"."price_estimate") AS "max_price"
   FROM ("public"."povprasevanja" "pov"
     LEFT JOIN "public"."ponudbe" "pon" ON (("pon"."povprasevanje_id" = "pov"."id")))
  GROUP BY "pov"."id";

CREATE RULE "escrow_audit_no_delete" AS
    ON DELETE TO "public"."escrow_audit_log" DO INSTEAD NOTHING;

CREATE RULE "escrow_audit_no_update" AS
    ON UPDATE TO "public"."escrow_audit_log" DO INSTEAD NOTHING;

CREATE OR REPLACE TRIGGER "trg_agent_conversations_updated_at" BEFORE UPDATE ON "public"."agent_conversations" FOR EACH ROW EXECUTE FUNCTION "public"."update_agent_conversation_timestamp"();

CREATE OR REPLACE TRIGGER "trg_ai_usage_increment" AFTER INSERT ON "public"."ai_usage_logs" FOR EACH ROW EXECUTE FUNCTION "public"."increment_ai_usage"();

CREATE OR REPLACE TRIGGER "trg_broadcast_notification" AFTER INSERT OR UPDATE ON "public"."notifications" FOR EACH ROW EXECUTE FUNCTION "public"."tr_broadcast_notification"();

CREATE OR REPLACE TRIGGER "trg_broadcast_ponudba" AFTER INSERT OR DELETE OR UPDATE ON "public"."ponudbe" FOR EACH ROW EXECUTE FUNCTION "public"."tr_broadcast_ponudba"();

CREATE OR REPLACE TRIGGER "trg_broadcast_povprasevanje" AFTER INSERT OR UPDATE ON "public"."povprasevanja" FOR EACH ROW EXECUTE FUNCTION "public"."tr_broadcast_povprasevanje"();

CREATE OR REPLACE TRIGGER "trg_broadcast_sporocila" AFTER INSERT OR UPDATE ON "public"."sporocila" FOR EACH ROW EXECUTE FUNCTION "public"."tr_broadcast_sporocila"();

CREATE OR REPLACE TRIGGER "trg_craftworker_profile_updated_at" BEFORE UPDATE ON "public"."craftworker_profile" FOR EACH ROW EXECUTE FUNCTION "public"."set_updated_at"();

CREATE OR REPLACE TRIGGER "trg_hitl_approvals_updated_at" BEFORE UPDATE ON "public"."hitl_approvals" FOR EACH ROW EXECUTE FUNCTION "public"."set_hitl_updated_at"();

CREATE OR REPLACE TRIGGER "trg_job_updated_at" BEFORE UPDATE ON "public"."job" FOR EACH ROW EXECUTE FUNCTION "public"."set_updated_at"();

CREATE OR REPLACE TRIGGER "trg_payment_updated_at" BEFORE UPDATE ON "public"."payment" FOR EACH ROW EXECUTE FUNCTION "public"."set_updated_at"();

CREATE OR REPLACE TRIGGER "trg_povprasevanja_updated_at" BEFORE UPDATE ON "public"."povprasevanja" FOR EACH ROW EXECUTE FUNCTION "public"."update_updated_at"();

CREATE OR REPLACE TRIGGER "trg_profiles_updated_at" BEFORE UPDATE ON "public"."profiles" FOR EACH ROW EXECUTE FUNCTION "public"."update_updated_at"();

CREATE OR REPLACE TRIGGER "trg_task_claim" AFTER INSERT ON "public"."task_locks" FOR EACH ROW EXECUTE FUNCTION "public"."update_sla_on_claim"();

CREATE OR REPLACE TRIGGER "trg_task_lock" BEFORE INSERT ON "public"."task_locks" FOR EACH ROW EXECUTE FUNCTION "public"."prevent_double_claim"();

CREATE OR REPLACE TRIGGER "trg_user_updated_at" BEFORE UPDATE ON "public"."user" FOR EACH ROW EXECUTE FUNCTION "public"."set_updated_at"();

CREATE OR REPLACE TRIGGER "trigger_update_calendar_connections_updated_at" BEFORE UPDATE ON "public"."calendar_connections" FOR EACH ROW EXECUTE FUNCTION "public"."update_updated_at_column"();

CREATE OR REPLACE TRIGGER "trigger_update_obrtnik_avg_rating" AFTER INSERT OR DELETE OR UPDATE ON "public"."obrtnik_reviews" FOR EACH ROW EXECUTE FUNCTION "public"."update_obrtnik_avg_rating"();

COMMENT ON TRIGGER "trigger_update_obrtnik_avg_rating" ON "public"."obrtnik_reviews" IS 'Auto-updates avg_rating and total_reviews in obrtnik_profiles';

CREATE OR REPLACE TRIGGER "update_admin_users_updated_at" BEFORE UPDATE ON "public"."admin_users" FOR EACH ROW EXECUTE FUNCTION "public"."update_admin_users_updated_at"();

CREATE OR REPLACE TRIGGER "update_inquiries_updated_at" BEFORE UPDATE ON "public"."inquiries" FOR EACH ROW EXECUTE FUNCTION "public"."update_updated_at_column"();

CREATE OR REPLACE TRIGGER "update_obrtnik_rating_on_delete" AFTER DELETE ON "public"."ocene" FOR EACH ROW EXECUTE FUNCTION "public"."update_obrtnik_avg_rating"();

CREATE OR REPLACE TRIGGER "update_obrtnik_rating_on_insert" AFTER INSERT ON "public"."ocene" FOR EACH ROW EXECUTE FUNCTION "public"."update_obrtnik_avg_rating"();

CREATE OR REPLACE TRIGGER "update_obrtnik_rating_on_update" AFTER UPDATE ON "public"."ocene" FOR EACH ROW EXECUTE FUNCTION "public"."update_obrtnik_avg_rating"();

CREATE OR REPLACE TRIGGER "update_portfolio_updated_at" BEFORE UPDATE ON "public"."portfolio_items" FOR EACH ROW EXECUTE FUNCTION "public"."update_updated_at_column"();

CREATE OR REPLACE TRIGGER "update_povprasevanja_updated_at" BEFORE UPDATE ON "public"."povprasevanja" FOR EACH ROW EXECUTE FUNCTION "public"."update_povprasevanja_updated_at"();

CREATE OR REPLACE TRIGGER "handle_updated_at" BEFORE UPDATE ON "stripe"."_managed_webhooks" FOR EACH ROW EXECUTE FUNCTION "stripe"."set_updated_at_metadata"();

CREATE OR REPLACE TRIGGER "handle_updated_at" BEFORE UPDATE ON "stripe"."_sync_obj_runs" FOR EACH ROW EXECUTE FUNCTION "stripe"."set_updated_at_metadata"();

CREATE OR REPLACE TRIGGER "handle_updated_at" BEFORE UPDATE ON "stripe"."_sync_runs" FOR EACH ROW EXECUTE FUNCTION "stripe"."set_updated_at_metadata"();

CREATE OR REPLACE TRIGGER "handle_updated_at" BEFORE UPDATE ON "stripe"."accounts" FOR EACH ROW EXECUTE FUNCTION "stripe"."set_updated_at"();

CREATE OR REPLACE TRIGGER "handle_updated_at" BEFORE UPDATE ON "stripe"."active_entitlements" FOR EACH ROW EXECUTE FUNCTION "stripe"."set_updated_at"();

CREATE OR REPLACE TRIGGER "handle_updated_at" BEFORE UPDATE ON "stripe"."charges" FOR EACH ROW EXECUTE FUNCTION "stripe"."set_updated_at"();

CREATE OR REPLACE TRIGGER "handle_updated_at" BEFORE UPDATE ON "stripe"."checkout_session_line_items" FOR EACH ROW EXECUTE FUNCTION "stripe"."set_updated_at"();

CREATE OR REPLACE TRIGGER "handle_updated_at" BEFORE UPDATE ON "stripe"."checkout_sessions" FOR EACH ROW EXECUTE FUNCTION "stripe"."set_updated_at"();

CREATE OR REPLACE TRIGGER "handle_updated_at" BEFORE UPDATE ON "stripe"."coupons" FOR EACH ROW EXECUTE FUNCTION "stripe"."set_updated_at"();

CREATE OR REPLACE TRIGGER "handle_updated_at" BEFORE UPDATE ON "stripe"."credit_notes" FOR EACH ROW EXECUTE FUNCTION "stripe"."set_updated_at"();

CREATE OR REPLACE TRIGGER "handle_updated_at" BEFORE UPDATE ON "stripe"."customers" FOR EACH ROW EXECUTE FUNCTION "stripe"."set_updated_at"();

CREATE OR REPLACE TRIGGER "handle_updated_at" BEFORE UPDATE ON "stripe"."disputes" FOR EACH ROW EXECUTE FUNCTION "stripe"."set_updated_at"();

CREATE OR REPLACE TRIGGER "handle_updated_at" BEFORE UPDATE ON "stripe"."early_fraud_warnings" FOR EACH ROW EXECUTE FUNCTION "stripe"."set_updated_at"();

CREATE OR REPLACE TRIGGER "handle_updated_at" BEFORE UPDATE ON "stripe"."features" FOR EACH ROW EXECUTE FUNCTION "stripe"."set_updated_at"();

CREATE OR REPLACE TRIGGER "handle_updated_at" BEFORE UPDATE ON "stripe"."invoices" FOR EACH ROW EXECUTE FUNCTION "stripe"."set_updated_at"();

CREATE OR REPLACE TRIGGER "handle_updated_at" BEFORE UPDATE ON "stripe"."payment_intents" FOR EACH ROW EXECUTE FUNCTION "stripe"."set_updated_at"();

CREATE OR REPLACE TRIGGER "handle_updated_at" BEFORE UPDATE ON "stripe"."payment_methods" FOR EACH ROW EXECUTE FUNCTION "stripe"."set_updated_at"();

CREATE OR REPLACE TRIGGER "handle_updated_at" BEFORE UPDATE ON "stripe"."plans" FOR EACH ROW EXECUTE FUNCTION "stripe"."set_updated_at"();

CREATE OR REPLACE TRIGGER "handle_updated_at" BEFORE UPDATE ON "stripe"."prices" FOR EACH ROW EXECUTE FUNCTION "stripe"."set_updated_at"();

CREATE OR REPLACE TRIGGER "handle_updated_at" BEFORE UPDATE ON "stripe"."products" FOR EACH ROW EXECUTE FUNCTION "stripe"."set_updated_at"();

CREATE OR REPLACE TRIGGER "handle_updated_at" BEFORE UPDATE ON "stripe"."refunds" FOR EACH ROW EXECUTE FUNCTION "stripe"."set_updated_at"();

CREATE OR REPLACE TRIGGER "handle_updated_at" BEFORE UPDATE ON "stripe"."reviews" FOR EACH ROW EXECUTE FUNCTION "stripe"."set_updated_at"();

CREATE OR REPLACE TRIGGER "handle_updated_at" BEFORE UPDATE ON "stripe"."setup_intents" FOR EACH ROW EXECUTE FUNCTION "stripe"."set_updated_at"();

CREATE OR REPLACE TRIGGER "handle_updated_at" BEFORE UPDATE ON "stripe"."subscription_items" FOR EACH ROW EXECUTE FUNCTION "stripe"."set_updated_at"();

CREATE OR REPLACE TRIGGER "handle_updated_at" BEFORE UPDATE ON "stripe"."subscription_schedules" FOR EACH ROW EXECUTE FUNCTION "stripe"."set_updated_at"();

CREATE OR REPLACE TRIGGER "handle_updated_at" BEFORE UPDATE ON "stripe"."subscriptions" FOR EACH ROW EXECUTE FUNCTION "stripe"."set_updated_at"();

CREATE OR REPLACE TRIGGER "handle_updated_at" BEFORE UPDATE ON "stripe"."tax_ids" FOR EACH ROW EXECUTE FUNCTION "stripe"."set_updated_at"();

ALTER TABLE ONLY "public"."admin_users"
    ADD CONSTRAINT "admin_users_auth_user_id_fkey" FOREIGN KEY ("auth_user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."admin_users"
    ADD CONSTRAINT "admin_users_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "public"."admin_users"("id");

ALTER TABLE ONLY "public"."agent_conversations"
    ADD CONSTRAINT "agent_conversations_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."agent_cost_summary"
    ADD CONSTRAINT "agent_cost_summary_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."agent_job_reports"
    ADD CONSTRAINT "agent_job_reports_obrtnik_id_fkey" FOREIGN KEY ("obrtnik_id") REFERENCES "public"."obrtnik_profiles"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."agent_job_reports"
    ADD CONSTRAINT "agent_job_reports_ponudba_id_fkey" FOREIGN KEY ("ponudba_id") REFERENCES "public"."ponudbe"("id") ON DELETE SET NULL;

ALTER TABLE ONLY "public"."agent_job_reports"
    ADD CONSTRAINT "agent_job_reports_povprasevanje_id_fkey" FOREIGN KEY ("povprasevanje_id") REFERENCES "public"."povprasevanja"("id") ON DELETE SET NULL;

ALTER TABLE ONLY "public"."agent_jobs"
    ADD CONSTRAINT "agent_jobs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."agent_logs"
    ADD CONSTRAINT "agent_logs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id");

ALTER TABLE ONLY "public"."agent_matches"
    ADD CONSTRAINT "agent_matches_povprasevanje_id_fkey" FOREIGN KEY ("povprasevanje_id") REFERENCES "public"."povprasevanja"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."agent_material_lists"
    ADD CONSTRAINT "agent_material_lists_agent_job_id_fkey" FOREIGN KEY ("agent_job_id") REFERENCES "public"."agent_jobs"("id") ON DELETE SET NULL;

ALTER TABLE ONLY "public"."agent_material_lists"
    ADD CONSTRAINT "agent_material_lists_obrtnik_id_fkey" FOREIGN KEY ("obrtnik_id") REFERENCES "public"."obrtnik_profiles"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."agent_material_lists"
    ADD CONSTRAINT "agent_material_lists_povprasevanje_id_fkey" FOREIGN KEY ("povprasevanje_id") REFERENCES "public"."povprasevanja"("id") ON DELETE SET NULL;

ALTER TABLE ONLY "public"."agent_quote_drafts"
    ADD CONSTRAINT "agent_quote_drafts_obrtnik_id_fkey" FOREIGN KEY ("obrtnik_id") REFERENCES "public"."obrtnik_profiles"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."agent_quote_drafts"
    ADD CONSTRAINT "agent_quote_drafts_povprasevanje_id_fkey" FOREIGN KEY ("povprasevanje_id") REFERENCES "public"."povprasevanja"("id") ON DELETE SET NULL;

ALTER TABLE ONLY "public"."agent_user_memory"
    ADD CONSTRAINT "agent_user_memory_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."ai_agent_conversations"
    ADD CONSTRAINT "ai_agent_conversations_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."ai_usage_logs"
    ADD CONSTRAINT "ai_usage_logs_inquiry_id_fkey" FOREIGN KEY ("inquiry_id") REFERENCES "public"."inquiries"("id") ON DELETE SET NULL;

ALTER TABLE ONLY "public"."ai_usage_logs"
    ADD CONSTRAINT "ai_usage_logs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."assignments"
    ADD CONSTRAINT "assignments_assigned_by_fkey" FOREIGN KEY ("assigned_by") REFERENCES "public"."admin_users"("id");

ALTER TABLE ONLY "public"."assignments"
    ADD CONSTRAINT "assignments_task_id_fkey" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."assignments"
    ADD CONSTRAINT "assignments_worker_id_fkey" FOREIGN KEY ("worker_id") REFERENCES "public"."zaposleni"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."calendar_connections"
    ADD CONSTRAINT "calendar_connections_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."commission_logs"
    ADD CONSTRAINT "commission_logs_partner_id_fkey" FOREIGN KEY ("partner_id") REFERENCES "public"."profiles"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."craftworker_profile"
    ADD CONSTRAINT "craftworker_profile_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."data_records"
    ADD CONSTRAINT "data_records_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."escrow_audit_log"
    ADD CONSTRAINT "escrow_audit_log_hold_id_fkey" FOREIGN KEY ("hold_id") REFERENCES "public"."escrow_holds"("id") ON DELETE SET NULL;

ALTER TABLE ONLY "public"."escrow_audit_log"
    ADD CONSTRAINT "escrow_audit_log_performed_by_fkey" FOREIGN KEY ("performed_by") REFERENCES "public"."profiles"("id") ON DELETE SET NULL;

ALTER TABLE ONLY "public"."escrow_audit_log"
    ADD CONSTRAINT "escrow_audit_log_transaction_id_fkey" FOREIGN KEY ("transaction_id") REFERENCES "public"."escrow_transactions"("id") ON DELETE SET NULL;

ALTER TABLE ONLY "public"."escrow_holds"
    ADD CONSTRAINT "escrow_holds_task_id_fkey" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id");

ALTER TABLE ONLY "public"."escrow_transactions"
    ADD CONSTRAINT "escrow_transactions_hold_id_fkey" FOREIGN KEY ("hold_id") REFERENCES "public"."escrow_holds"("id") ON DELETE SET NULL;

ALTER TABLE ONLY "public"."escrow_transactions"
    ADD CONSTRAINT "escrow_transactions_task_id_fkey" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE SET NULL;

ALTER TABLE ONLY "public"."escrow_transactions"
    ADD CONSTRAINT "escrow_transactions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE SET NULL;

ALTER TABLE ONLY "public"."event_dlq"
    ADD CONSTRAINT "event_dlq_original_outbox_id_fkey" FOREIGN KEY ("original_outbox_id") REFERENCES "public"."event_outbox"("id");

ALTER TABLE ONLY "public"."hitl_approvals"
    ADD CONSTRAINT "hitl_approvals_approver_id_fkey" FOREIGN KEY ("approver_id") REFERENCES "auth"."users"("id") ON DELETE SET NULL;

ALTER TABLE ONLY "public"."job"
    ADD CONSTRAINT "job_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversation"("id") ON DELETE SET NULL;

ALTER TABLE ONLY "public"."job"
    ADD CONSTRAINT "job_craftworker_id_fkey" FOREIGN KEY ("craftworker_id") REFERENCES "public"."user"("id") ON DELETE SET NULL;

ALTER TABLE ONLY "public"."job"
    ADD CONSTRAINT "job_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "public"."user"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "public"."job"
    ADD CONSTRAINT "job_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "public"."payment"("id") ON DELETE SET NULL;

ALTER TABLE ONLY "public"."job_reports"
    ADD CONSTRAINT "job_reports_obrtnik_id_fkey" FOREIGN KEY ("obrtnik_id") REFERENCES "public"."obrtnik_profiles"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."job_reports"
    ADD CONSTRAINT "job_reports_ponudba_id_fkey" FOREIGN KEY ("ponudba_id") REFERENCES "public"."ponudbe"("id") ON DELETE SET NULL;

ALTER TABLE ONLY "public"."job_reports"
    ADD CONSTRAINT "job_reports_povprasevanje_id_fkey" FOREIGN KEY ("povprasevanje_id") REFERENCES "public"."povprasevanja"("id") ON DELETE SET NULL;

ALTER TABLE ONLY "public"."materials_lists"
    ADD CONSTRAINT "materials_lists_job_report_id_fkey" FOREIGN KEY ("job_report_id") REFERENCES "public"."job_reports"("id") ON DELETE SET NULL;

ALTER TABLE ONLY "public"."materials_lists"
    ADD CONSTRAINT "materials_lists_obrtnik_id_fkey" FOREIGN KEY ("obrtnik_id") REFERENCES "public"."obrtnik_profiles"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."materials_lists"
    ADD CONSTRAINT "materials_lists_povprasevanje_id_fkey" FOREIGN KEY ("povprasevanje_id") REFERENCES "public"."povprasevanja"("id") ON DELETE SET NULL;

ALTER TABLE ONLY "public"."message"
    ADD CONSTRAINT "message_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversation"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."message"
    ADD CONSTRAINT "message_sender_user_id_fkey" FOREIGN KEY ("sender_user_id") REFERENCES "public"."user"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "public"."notifications"
    ADD CONSTRAINT "notifications_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."obrtnik_availability"
    ADD CONSTRAINT "obrtnik_availability_obrtnik_id_fkey" FOREIGN KEY ("obrtnik_id") REFERENCES "public"."obrtnik_profiles"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."obrtnik_categories"
    ADD CONSTRAINT "obrtnik_categories_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."obrtnik_categories"
    ADD CONSTRAINT "obrtnik_categories_obrtnik_id_fkey" FOREIGN KEY ("obrtnik_id") REFERENCES "public"."obrtnik_profiles"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."obrtnik_profiles"
    ADD CONSTRAINT "obrtnik_profiles_id_fkey" FOREIGN KEY ("id") REFERENCES "public"."profiles"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."obrtnik_reviews"
    ADD CONSTRAINT "obrtnik_reviews_obrtnik_id_fkey" FOREIGN KEY ("obrtnik_id") REFERENCES "public"."obrtnik_profiles"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."obrtnik_reviews"
    ADD CONSTRAINT "obrtnik_reviews_reviewer_id_fkey" FOREIGN KEY ("reviewer_id") REFERENCES "public"."profiles"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."ocene"
    ADD CONSTRAINT "ocene_narocnik_id_fkey" FOREIGN KEY ("narocnik_id") REFERENCES "public"."profiles"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."ocene"
    ADD CONSTRAINT "ocene_obrtnik_id_fkey" FOREIGN KEY ("obrtnik_id") REFERENCES "public"."obrtnik_profiles"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."ocene"
    ADD CONSTRAINT "ocene_ponudba_id_fkey" FOREIGN KEY ("ponudba_id") REFERENCES "public"."ponudbe"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."offers"
    ADD CONSTRAINT "offers_partner_id_fkey" FOREIGN KEY ("partner_id") REFERENCES "public"."partners"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."partner_paketi"
    ADD CONSTRAINT "partner_paketi_obrtnik_id_fkey" FOREIGN KEY ("obrtnik_id") REFERENCES "public"."obrtnik_profiles"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."partners"
    ADD CONSTRAINT "partners_id_fkey" FOREIGN KEY ("id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."partners"
    ADD CONSTRAINT "partners_new_profile_id_fkey" FOREIGN KEY ("new_profile_id") REFERENCES "public"."profiles"("id");

ALTER TABLE ONLY "public"."partners"
    ADD CONSTRAINT "partners_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id");

ALTER TABLE ONLY "public"."payouts"
    ADD CONSTRAINT "payouts_craftsman_id_fkey" FOREIGN KEY ("craftsman_id") REFERENCES "auth"."users"("id");

ALTER TABLE ONLY "public"."payouts"
    ADD CONSTRAINT "payouts_offer_id_fkey" FOREIGN KEY ("offer_id") REFERENCES "public"."offers"("id");

ALTER TABLE ONLY "public"."ponudbe"
    ADD CONSTRAINT "ponudbe_obrtnik_id_fkey" FOREIGN KEY ("obrtnik_id") REFERENCES "public"."obrtnik_profiles"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."ponudbe"
    ADD CONSTRAINT "ponudbe_povprasevanje_id_fkey" FOREIGN KEY ("povprasevanje_id") REFERENCES "public"."povprasevanja"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."portfolio_items"
    ADD CONSTRAINT "portfolio_items_obrtnik_id_fkey" FOREIGN KEY ("obrtnik_id") REFERENCES "public"."obrtnik_profiles"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."povprasevanja"
    ADD CONSTRAINT "povprasevanja_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id");

ALTER TABLE ONLY "public"."povprasevanja"
    ADD CONSTRAINT "povprasevanja_narocnik_id_fkey" FOREIGN KEY ("narocnik_id") REFERENCES "public"."profiles"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."profiles"
    ADD CONSTRAINT "profiles_id_fkey" FOREIGN KEY ("id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."push_subscriptions"
    ADD CONSTRAINT "push_subscriptions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."risk_scores"
    ADD CONSTRAINT "risk_scores_povprasevanje_id_fkey" FOREIGN KEY ("povprasevanje_id") REFERENCES "public"."povprasevanja"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."service_areas"
    ADD CONSTRAINT "service_areas_obrtnik_id_fkey" FOREIGN KEY ("obrtnik_id") REFERENCES "public"."obrtnik_profiles"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."service_requests"
    ADD CONSTRAINT "service_requests_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id");

ALTER TABLE ONLY "public"."service_requests"
    ADD CONSTRAINT "service_requests_narocnik_id_fkey" FOREIGN KEY ("narocnik_id") REFERENCES "public"."profiles"("id");

ALTER TABLE ONLY "public"."sporocila"
    ADD CONSTRAINT "sporocila_povprasevanje_id_fkey" FOREIGN KEY ("povprasevanje_id") REFERENCES "public"."povprasevanja"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."sporocila"
    ADD CONSTRAINT "sporocila_receiver_id_fkey" FOREIGN KEY ("receiver_id") REFERENCES "auth"."users"("id");

ALTER TABLE ONLY "public"."sporocila"
    ADD CONSTRAINT "sporocila_sender_id_fkey" FOREIGN KEY ("sender_id") REFERENCES "auth"."users"("id");

ALTER TABLE ONLY "public"."task_events"
    ADD CONSTRAINT "task_events_task_id_fkey" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."task_locks"
    ADD CONSTRAINT "task_locks_task_id_fkey" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."task_sla"
    ADD CONSTRAINT "task_sla_task_id_fkey" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."tasks"
    ADD CONSTRAINT "tasks_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id");

ALTER TABLE ONLY "public"."tasks"
    ADD CONSTRAINT "tasks_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "auth"."users"("id");

ALTER TABLE ONLY "public"."user"
    ADD CONSTRAINT "user_id_fkey" FOREIGN KEY ("id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."violation"
    ADD CONSTRAINT "violation_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "public"."job"("id") ON DELETE SET NULL;

ALTER TABLE ONLY "public"."violation"
    ADD CONSTRAINT "violation_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "public"."message"("id") ON DELETE SET NULL;

ALTER TABLE ONLY "public"."violation"
    ADD CONSTRAINT "violation_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "stripe"."active_entitlements"
    ADD CONSTRAINT "fk_active_entitlements_account" FOREIGN KEY ("_account_id") REFERENCES "stripe"."accounts"("id");

ALTER TABLE ONLY "stripe"."charges"
    ADD CONSTRAINT "fk_charges_account" FOREIGN KEY ("_account_id") REFERENCES "stripe"."accounts"("id");

ALTER TABLE ONLY "stripe"."checkout_session_line_items"
    ADD CONSTRAINT "fk_checkout_session_line_items_account" FOREIGN KEY ("_account_id") REFERENCES "stripe"."accounts"("id");

ALTER TABLE ONLY "stripe"."checkout_sessions"
    ADD CONSTRAINT "fk_checkout_sessions_account" FOREIGN KEY ("_account_id") REFERENCES "stripe"."accounts"("id");

ALTER TABLE ONLY "stripe"."coupons"
    ADD CONSTRAINT "fk_coupons_account" FOREIGN KEY ("_account_id") REFERENCES "stripe"."accounts"("id");

ALTER TABLE ONLY "stripe"."credit_notes"
    ADD CONSTRAINT "fk_credit_notes_account" FOREIGN KEY ("_account_id") REFERENCES "stripe"."accounts"("id");

ALTER TABLE ONLY "stripe"."customers"
    ADD CONSTRAINT "fk_customers_account" FOREIGN KEY ("_account_id") REFERENCES "stripe"."accounts"("id");

ALTER TABLE ONLY "stripe"."disputes"
    ADD CONSTRAINT "fk_disputes_account" FOREIGN KEY ("_account_id") REFERENCES "stripe"."accounts"("id");

ALTER TABLE ONLY "stripe"."early_fraud_warnings"
    ADD CONSTRAINT "fk_early_fraud_warnings_account" FOREIGN KEY ("_account_id") REFERENCES "stripe"."accounts"("id");

ALTER TABLE ONLY "stripe"."features"
    ADD CONSTRAINT "fk_features_account" FOREIGN KEY ("_account_id") REFERENCES "stripe"."accounts"("id");

ALTER TABLE ONLY "stripe"."invoices"
    ADD CONSTRAINT "fk_invoices_account" FOREIGN KEY ("_account_id") REFERENCES "stripe"."accounts"("id");

ALTER TABLE ONLY "stripe"."_managed_webhooks"
    ADD CONSTRAINT "fk_managed_webhooks_account" FOREIGN KEY ("account_id") REFERENCES "stripe"."accounts"("id");

ALTER TABLE ONLY "stripe"."payment_intents"
    ADD CONSTRAINT "fk_payment_intents_account" FOREIGN KEY ("_account_id") REFERENCES "stripe"."accounts"("id");

ALTER TABLE ONLY "stripe"."payment_methods"
    ADD CONSTRAINT "fk_payment_methods_account" FOREIGN KEY ("_account_id") REFERENCES "stripe"."accounts"("id");

ALTER TABLE ONLY "stripe"."plans"
    ADD CONSTRAINT "fk_plans_account" FOREIGN KEY ("_account_id") REFERENCES "stripe"."accounts"("id");

ALTER TABLE ONLY "stripe"."prices"
    ADD CONSTRAINT "fk_prices_account" FOREIGN KEY ("_account_id") REFERENCES "stripe"."accounts"("id");

ALTER TABLE ONLY "stripe"."products"
    ADD CONSTRAINT "fk_products_account" FOREIGN KEY ("_account_id") REFERENCES "stripe"."accounts"("id");

ALTER TABLE ONLY "stripe"."refunds"
    ADD CONSTRAINT "fk_refunds_account" FOREIGN KEY ("_account_id") REFERENCES "stripe"."accounts"("id");

ALTER TABLE ONLY "stripe"."reviews"
    ADD CONSTRAINT "fk_reviews_account" FOREIGN KEY ("_account_id") REFERENCES "stripe"."accounts"("id");

ALTER TABLE ONLY "stripe"."setup_intents"
    ADD CONSTRAINT "fk_setup_intents_account" FOREIGN KEY ("_account_id") REFERENCES "stripe"."accounts"("id");

ALTER TABLE ONLY "stripe"."subscription_items"
    ADD CONSTRAINT "fk_subscription_items_account" FOREIGN KEY ("_account_id") REFERENCES "stripe"."accounts"("id");

ALTER TABLE ONLY "stripe"."subscription_schedules"
    ADD CONSTRAINT "fk_subscription_schedules_account" FOREIGN KEY ("_account_id") REFERENCES "stripe"."accounts"("id");

ALTER TABLE ONLY "stripe"."subscriptions"
    ADD CONSTRAINT "fk_subscriptions_account" FOREIGN KEY ("_account_id") REFERENCES "stripe"."accounts"("id");

ALTER TABLE ONLY "stripe"."_sync_obj_runs"
    ADD CONSTRAINT "fk_sync_obj_runs_parent" FOREIGN KEY ("_account_id", "run_started_at") REFERENCES "stripe"."_sync_runs"("_account_id", "started_at");

ALTER TABLE ONLY "stripe"."_sync_runs"
    ADD CONSTRAINT "fk_sync_runs_account" FOREIGN KEY ("_account_id") REFERENCES "stripe"."accounts"("id");

ALTER TABLE ONLY "stripe"."tax_ids"
    ADD CONSTRAINT "fk_tax_ids_account" FOREIGN KEY ("_account_id") REFERENCES "stripe"."accounts"("id");

CREATE POLICY "Admin can manage categories" ON "public"."categories" USING ("public"."is_admin"());

CREATE POLICY "Admin full access on escrow_audit_log" ON "public"."escrow_audit_log" FOR SELECT USING ("public"."is_admin"());

CREATE POLICY "Admin full access on escrow_transactions" ON "public"."escrow_transactions" USING ("public"."is_admin"());

CREATE POLICY "Admin full access on risk_scores" ON "public"."risk_scores" USING ("public"."is_admin"());

CREATE POLICY "Admin reads all profiles" ON "public"."obrtnik_profiles" FOR SELECT USING ("public"."is_admin"());

CREATE POLICY "Admins can do anything on calendar_connections" ON "public"."calendar_connections" USING ((EXISTS ( SELECT 1
   FROM "public"."user"
  WHERE (("user"."id" = "auth"."uid"()) AND ("user"."role" = 'SUPER_ADMIN'::"text")))));

CREATE POLICY "Admins can do everything" ON "public"."tasks" USING ("public"."is_admin"());

CREATE POLICY "Admins can read all inquiries" ON "public"."inquiries" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM "public"."admin_users"
  WHERE (("admin_users"."auth_user_id" = ( SELECT "auth"."uid"() AS "uid")) AND ("admin_users"."aktiven" = true)))));

CREATE POLICY "Admins can view audit logs" ON "public"."admin_audit_log" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM "public"."admin_users"
  WHERE ("admin_users"."auth_user_id" = "auth"."uid"()))));

CREATE POLICY "Admins see all logs" ON "public"."agent_logs" FOR SELECT USING ("public"."is_admin"());

CREATE POLICY "Allow public inserts with rate limit" ON "public"."inquiries" FOR INSERT WITH CHECK (((("email" IS NOT NULL) AND ("email" <> ''::"text")) OR (("phone" IS NOT NULL) AND ("phone" <> ''::"text"))));

CREATE POLICY "Anyone can read active categories" ON "public"."categories" FOR SELECT USING (("is_active" = true));

CREATE POLICY "Anyone can read availability" ON "public"."obrtnik_availability" FOR SELECT USING (true);

CREATE POLICY "Anyone can read enabled agent definitions" ON "public"."agent_definitions" FOR SELECT USING (("enabled" = true));

CREATE POLICY "Anyone can read portfolio items" ON "public"."portfolio_items" FOR SELECT USING (true);

CREATE POLICY "Anyone can read public ocene" ON "public"."ocene" FOR SELECT USING (("is_public" = true));

CREATE POLICY "Anyone can read service areas" ON "public"."service_areas" FOR SELECT USING (true);

CREATE POLICY "Anyone can read verified obrtnik profiles" ON "public"."obrtnik_profiles" FOR SELECT USING (("is_verified" = true));

CREATE POLICY "Anyone can view obrtnik categories" ON "public"."obrtnik_categories" FOR SELECT USING (true);

CREATE POLICY "Anyone can view reviews" ON "public"."obrtnik_reviews" FOR SELECT USING (true);

CREATE POLICY "Authenticated users can create reviews" ON "public"."obrtnik_reviews" FOR INSERT WITH CHECK (("reviewer_id" = ( SELECT "auth"."uid"() AS "uid")));

CREATE POLICY "Authenticated users send messages" ON "public"."sporocila" FOR INSERT WITH CHECK (("sender_id" = ( SELECT "auth"."uid"() AS "uid")));

CREATE POLICY "Narocnik can read own matches" ON "public"."agent_matches" FOR SELECT USING (("povprasevanje_id" IN ( SELECT "povprasevanja"."id"
   FROM "public"."povprasevanja"
  WHERE ("povprasevanja"."narocnik_id" = "auth"."uid"()))));

CREATE POLICY "Narocnik sees own risk scores" ON "public"."risk_scores" FOR SELECT USING (("povprasevanje_id" IN ( SELECT "povprasevanja"."id"
   FROM "public"."povprasevanja"
  WHERE ("povprasevanja"."narocnik_id" = ( SELECT "auth"."uid"() AS "uid")))));

CREATE POLICY "Narocniki can create ocene" ON "public"."ocene" FOR INSERT WITH CHECK (("narocnik_id" = ( SELECT "auth"."uid"() AS "uid")));

CREATE POLICY "Narocniki can create povprasevanja" ON "public"."povprasevanja" FOR INSERT WITH CHECK (("narocnik_id" = ( SELECT "auth"."uid"() AS "uid")));

CREATE POLICY "Narocniki can update own povprasevanja" ON "public"."povprasevanja" FOR UPDATE USING (("narocnik_id" = ( SELECT "auth"."uid"() AS "uid")));

CREATE POLICY "Narocniki can update ponudbe status" ON "public"."ponudbe" FOR UPDATE USING ((EXISTS ( SELECT 1
   FROM "public"."povprasevanja" "p"
  WHERE (("p"."id" = "ponudbe"."povprasevanje_id") AND ("p"."narocnik_id" = ( SELECT "auth"."uid"() AS "uid"))))));

CREATE POLICY "Narocniki see own povprasevanja" ON "public"."povprasevanja" FOR SELECT USING ((("narocnik_id" = ( SELECT "auth"."uid"() AS "uid")) OR (("status" = 'odprto'::"text") AND (EXISTS ( SELECT 1
   FROM "public"."profiles"
  WHERE (("profiles"."id" = ( SELECT "auth"."uid"() AS "uid")) AND ("profiles"."role" = 'obrtnik'::"text"))))) OR "public"."is_admin"()));

CREATE POLICY "Obrtnik can reply to own ocene" ON "public"."ocene" FOR UPDATE USING (("obrtnik_id" = ( SELECT "auth"."uid"() AS "uid"))) WITH CHECK (("obrtnik_id" = ( SELECT "auth"."uid"() AS "uid")));

CREATE POLICY "Obrtnik manages own availability" ON "public"."obrtnik_availability" USING (("obrtnik_id" = ( SELECT "auth"."uid"() AS "uid"))) WITH CHECK (("obrtnik_id" = ( SELECT "auth"."uid"() AS "uid")));

CREATE POLICY "Obrtnik manages own job reports" ON "public"."job_reports" USING (("auth"."uid"() = ( SELECT "p"."id"
   FROM ("public"."profiles" "p"
     JOIN "public"."obrtnik_profiles" "op" ON (("op"."id" = "job_reports"."obrtnik_id")))
  WHERE ("p"."id" = "op"."id")
 LIMIT 1)));

CREATE POLICY "Obrtnik manages own material lists" ON "public"."agent_material_lists" USING (("obrtnik_id" IN ( SELECT "obrtnik_profiles"."id"
   FROM "public"."obrtnik_profiles"
  WHERE ("obrtnik_profiles"."id" = "auth"."uid"()))));

CREATE POLICY "Obrtnik manages own materials lists" ON "public"."materials_lists" USING (("auth"."uid"() = ( SELECT "p"."id"
   FROM ("public"."profiles" "p"
     JOIN "public"."obrtnik_profiles" "op" ON (("op"."id" = "materials_lists"."obrtnik_id")))
  WHERE ("p"."id" = "op"."id")
 LIMIT 1)));

CREATE POLICY "Obrtnik manages own portfolio" ON "public"."portfolio_items" USING (("obrtnik_id" = ( SELECT "auth"."uid"() AS "uid"))) WITH CHECK (("obrtnik_id" = ( SELECT "auth"."uid"() AS "uid")));

CREATE POLICY "Obrtnik manages own quote drafts" ON "public"."agent_quote_drafts" USING (("obrtnik_id" IN ( SELECT "obrtnik_profiles"."id"
   FROM "public"."obrtnik_profiles"
  WHERE ("obrtnik_profiles"."id" = "auth"."uid"()))));

CREATE POLICY "Obrtnik manages own reports" ON "public"."agent_job_reports" USING (("obrtnik_id" IN ( SELECT "obrtnik_profiles"."id"
   FROM "public"."obrtnik_profiles"
  WHERE ("obrtnik_profiles"."id" = "auth"."uid"()))));

CREATE POLICY "Obrtnik manages own service areas" ON "public"."service_areas" USING (("obrtnik_id" = ( SELECT "auth"."uid"() AS "uid"))) WITH CHECK (("obrtnik_id" = ( SELECT "auth"."uid"() AS "uid")));

CREATE POLICY "Obrtnik reads own profile" ON "public"."obrtnik_profiles" FOR SELECT USING (("id" = ( SELECT "auth"."uid"() AS "uid")));

CREATE POLICY "Obrtnik updates own ponudba" ON "public"."ponudbe" FOR UPDATE USING (("obrtnik_id" = ( SELECT "auth"."uid"() AS "uid")));

CREATE POLICY "Obrtniki can create ponudbe" ON "public"."ponudbe" FOR INSERT WITH CHECK (("obrtnik_id" = ( SELECT "auth"."uid"() AS "uid")));

CREATE POLICY "Obrtniki can insert own profile" ON "public"."obrtnik_profiles" FOR INSERT WITH CHECK (("id" = ( SELECT "auth"."uid"() AS "uid")));

CREATE POLICY "Obrtniki can manage own categories" ON "public"."obrtnik_categories" USING (("obrtnik_id" = ( SELECT "auth"."uid"() AS "uid"))) WITH CHECK (("obrtnik_id" = ( SELECT "auth"."uid"() AS "uid")));

CREATE POLICY "Obrtniki can update own profile" ON "public"."obrtnik_profiles" FOR UPDATE USING (("id" = ( SELECT "auth"."uid"() AS "uid")));

CREATE POLICY "Obrtniki see own ponudbe" ON "public"."ponudbe" FOR SELECT USING ((("obrtnik_id" = ( SELECT "auth"."uid"() AS "uid")) OR (EXISTS ( SELECT 1
   FROM "public"."povprasevanja" "p"
  WHERE (("p"."id" = "ponudbe"."povprasevanje_id") AND ("p"."narocnik_id" = ( SELECT "auth"."uid"() AS "uid")))))));

CREATE POLICY "Receiver can mark read" ON "public"."sporocila" FOR UPDATE USING ((( SELECT "auth"."uid"() AS "uid") = "receiver_id"));

CREATE POLICY "Reviewers can delete their own reviews" ON "public"."obrtnik_reviews" FOR DELETE USING (("reviewer_id" = ( SELECT "auth"."uid"() AS "uid")));

CREATE POLICY "Reviewers can update their own reviews" ON "public"."obrtnik_reviews" FOR UPDATE USING (("reviewer_id" = ( SELECT "auth"."uid"() AS "uid"))) WITH CHECK (("reviewer_id" = ( SELECT "auth"."uid"() AS "uid")));

CREATE POLICY "Service role can insert AI usage logs" ON "public"."ai_usage_logs" FOR INSERT WITH CHECK (true);

CREATE POLICY "Service role can insert audit logs" ON "public"."admin_audit_log" FOR INSERT WITH CHECK (true);

CREATE POLICY "Service role full access on escrow_audit_log" ON "public"."escrow_audit_log" USING ((( SELECT "auth"."role"() AS "role") = 'service_role'::"text"));

CREATE POLICY "Service role full access on escrow_transactions" ON "public"."escrow_transactions" USING ((( SELECT "auth"."role"() AS "role") = 'service_role'::"text"));

CREATE POLICY "Service role full access on risk_scores" ON "public"."risk_scores" USING (true) WITH CHECK (true);

CREATE POLICY "Service role insert notifications" ON "public"."notifications" FOR INSERT TO "service_role" WITH CHECK (true);

CREATE POLICY "Service role manages agent cost summary" ON "public"."agent_cost_summary" TO "service_role" USING (true);

CREATE POLICY "Service role manages agent jobs" ON "public"."agent_jobs" TO "service_role" USING (true);

CREATE POLICY "Service role manages job reports" ON "public"."job_reports" TO "service_role" USING (true);

CREATE POLICY "Service role manages material lists" ON "public"."agent_material_lists" TO "service_role" USING (true);

CREATE POLICY "Service role manages materials lists" ON "public"."materials_lists" TO "service_role" USING (true);

CREATE POLICY "Service role manages quote drafts" ON "public"."agent_quote_drafts" TO "service_role" USING (true);

CREATE POLICY "Service role manages reports" ON "public"."agent_job_reports" TO "service_role" USING (true);

CREATE POLICY "Service role only" ON "public"."commission_logs" USING (("auth"."role"() = 'service_role'::"text"));

CREATE POLICY "Service role only" ON "public"."matching_logs" USING (("auth"."role"() = 'service_role'::"text"));

CREATE POLICY "Service role read subscriptions" ON "public"."push_subscriptions" FOR SELECT TO "service_role" USING (true);

CREATE POLICY "System can insert matches" ON "public"."agent_matches" FOR INSERT WITH CHECK (true);

CREATE POLICY "Users can delete their own calendar connections" ON "public"."calendar_connections" FOR DELETE USING (("auth"."uid"() = "user_id"));

CREATE POLICY "Users can insert their own calendar connections" ON "public"."calendar_connections" FOR INSERT WITH CHECK (("auth"."uid"() = "user_id"));

CREATE POLICY "Users can only access own memory" ON "public"."agent_user_memory" USING (("user_id" = ( SELECT "auth"."uid"() AS "uid"))) WITH CHECK (("user_id" = ( SELECT "auth"."uid"() AS "uid")));

CREATE POLICY "Users can read own inquiries" ON "public"."inquiries" FOR SELECT USING (("email" = (( SELECT "users"."email"
   FROM "auth"."users"
  WHERE ("users"."id" = ( SELECT "auth"."uid"() AS "uid"))))::"text"));

CREATE POLICY "Users can update their own calendar connections" ON "public"."calendar_connections" FOR UPDATE USING (("auth"."uid"() = "user_id"));

CREATE POLICY "Users can view own AI usage logs" ON "public"."ai_usage_logs" FOR SELECT USING (("auth"."uid"() = "user_id"));

CREATE POLICY "Users can view their own calendar connections" ON "public"."calendar_connections" FOR SELECT USING (("auth"."uid"() = "user_id"));

CREATE POLICY "Users can view their own tasks" ON "public"."tasks" FOR SELECT USING (("customer_id" = ( SELECT "auth"."uid"() AS "uid")));

CREATE POLICY "Users insert own agent jobs" ON "public"."agent_jobs" FOR INSERT WITH CHECK (("auth"."uid"() = "user_id"));

CREATE POLICY "Users insert own ai agent conversations" ON "public"."ai_agent_conversations" FOR INSERT WITH CHECK (("auth"."uid"() = "user_id"));

CREATE POLICY "Users manage own subscriptions" ON "public"."push_subscriptions" USING (("user_id" = ( SELECT "auth"."uid"() AS "uid"))) WITH CHECK (("user_id" = ( SELECT "auth"."uid"() AS "uid")));

CREATE POLICY "Users mark own as read" ON "public"."notifications" FOR UPDATE USING (("user_id" = ( SELECT "auth"."uid"() AS "uid")));

CREATE POLICY "Users see own escrow audit" ON "public"."escrow_audit_log" FOR SELECT USING (("transaction_id" IN ( SELECT "escrow_transactions"."id"
   FROM "public"."escrow_transactions"
  WHERE ("escrow_transactions"."user_id" = ( SELECT "auth"."uid"() AS "uid")))));

CREATE POLICY "Users see own escrow transactions" ON "public"."escrow_transactions" FOR SELECT USING ((( SELECT "auth"."uid"() AS "uid") = "user_id"));

CREATE POLICY "Users see own messages" ON "public"."sporocila" FOR SELECT USING (((( SELECT "auth"."uid"() AS "uid") = "sender_id") OR (( SELECT "auth"."uid"() AS "uid") = "receiver_id")));

CREATE POLICY "Users see own notifications" ON "public"."notifications" FOR SELECT USING (("user_id" = ( SELECT "auth"."uid"() AS "uid")));

CREATE POLICY "Users update own ai agent conversations" ON "public"."ai_agent_conversations" FOR UPDATE USING (("auth"."uid"() = "user_id"));

CREATE POLICY "Users view own agent jobs" ON "public"."agent_jobs" FOR SELECT USING (("auth"."uid"() = "user_id"));

CREATE POLICY "Users view own ai agent conversations" ON "public"."ai_agent_conversations" FOR SELECT USING (("auth"."uid"() = "user_id"));

CREATE POLICY "Users view own cost summary" ON "public"."agent_cost_summary" FOR SELECT USING (("auth"."uid"() = "user_id"));

CREATE POLICY "admin_alert_log" ON "public"."alert_log" USING ("public"."is_admin"());

ALTER TABLE "public"."admin_audit_log" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "admin_delete_superadmin" ON "public"."admin_users" FOR DELETE USING ("public"."is_super_admin"());

CREATE POLICY "admin_dlq" ON "public"."event_dlq" USING ("public"."is_admin"());

CREATE POLICY "admin_full_select" ON "public"."hitl_approvals" FOR SELECT TO "authenticated" USING ((EXISTS ( SELECT 1
   FROM "public"."profiles"
  WHERE (("profiles"."id" = "auth"."uid"()) AND ("profiles"."role" = 'admin'::"text")))));

CREATE POLICY "admin_full_update" ON "public"."hitl_approvals" FOR UPDATE TO "authenticated" USING ((("status" = 'pending'::"text") AND (EXISTS ( SELECT 1
   FROM "public"."profiles"
  WHERE (("profiles"."id" = "auth"."uid"()) AND ("profiles"."role" = 'admin'::"text")))))) WITH CHECK (("status" = ANY (ARRAY['approved'::"text", 'rejected'::"text"])));

CREATE POLICY "admin_insert_superadmin" ON "public"."admin_users" FOR INSERT WITH CHECK ("public"."is_super_admin"());

CREATE POLICY "admin_read" ON "public"."event_log" FOR SELECT USING ("public"."is_admin"());

CREATE POLICY "admin_read_analytics" ON "public"."analytics_events" FOR SELECT USING ("public"."is_admin"());

CREATE POLICY "admin_select_all_for_superadmin" ON "public"."admin_users" FOR SELECT USING ("public"."is_super_admin"());

CREATE POLICY "admin_select_own" ON "public"."admin_users" FOR SELECT USING (("auth_user_id" = ( SELECT "auth"."uid"() AS "uid")));

CREATE POLICY "admin_service_role" ON "public"."admin_users" USING ((( SELECT "auth"."role"() AS "role") = 'service_role'::"text"));

CREATE POLICY "admin_update_superadmin" ON "public"."admin_users" FOR UPDATE USING ("public"."is_super_admin"());

ALTER TABLE "public"."admin_users" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."agent_conversations" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "agent_conversations_own" ON "public"."agent_conversations" USING (("auth"."uid"() = "user_id")) WITH CHECK (("auth"."uid"() = "user_id"));

ALTER TABLE "public"."agent_cost_summary" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."agent_definitions" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."agent_job_reports" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."agent_jobs" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."agent_logs" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."agent_matches" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."agent_material_lists" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."agent_quote_drafts" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."agent_user_memory" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."ai_agent_conversations" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."ai_usage_logs" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."alert_log" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."analytics_events" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "approver_can_decide" ON "public"."hitl_approvals" FOR UPDATE TO "authenticated" USING ((("status" = 'pending'::"text") AND (("approver_id" = "auth"."uid"()) OR ("approver_id" IS NULL)))) WITH CHECK ((("status" = ANY (ARRAY['approved'::"text", 'rejected'::"text"])) AND ("approver_id" = "auth"."uid"())));

CREATE POLICY "approver_can_view" ON "public"."hitl_approvals" FOR SELECT TO "authenticated" USING ((("approver_id" = "auth"."uid"()) OR ("approver_id" IS NULL)));

ALTER TABLE "public"."assignments" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."calendar_connections" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."categories" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."commission_logs" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."conversation" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "conversation_insert_service" ON "public"."conversation" FOR INSERT WITH CHECK (true);

CREATE POLICY "conversation_select_involved_or_admin" ON "public"."conversation" FOR SELECT USING (true);

CREATE POLICY "conversation_update_service" ON "public"."conversation" FOR UPDATE USING (true);

ALTER TABLE "public"."craftworker_profile" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "craftworker_profile_insert_admin" ON "public"."craftworker_profile" FOR INSERT WITH CHECK ((( SELECT "user"."role"
   FROM "public"."user"
  WHERE ("user"."id" = "auth"."uid"())) = 'ADMIN'::"text"));

CREATE POLICY "craftworker_profile_select" ON "public"."craftworker_profile" FOR SELECT USING ((("user_id" = "auth"."uid"()) OR (( SELECT "user"."role"
   FROM "public"."user"
  WHERE ("user"."id" = "auth"."uid"())) = 'ADMIN'::"text")));

CREATE POLICY "craftworker_profile_update_own" ON "public"."craftworker_profile" FOR UPDATE USING ((("user_id" = "auth"."uid"()) OR (( SELECT "user"."role"
   FROM "public"."user"
  WHERE ("user"."id" = "auth"."uid"())) = 'ADMIN'::"text")));

ALTER TABLE "public"."data_records" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "data_records_delete_own" ON "public"."data_records" FOR DELETE USING (("user_id" = ( SELECT "auth"."uid"() AS "uid")));

CREATE POLICY "data_records_insert_own" ON "public"."data_records" FOR INSERT WITH CHECK (("user_id" = ( SELECT "auth"."uid"() AS "uid")));

CREATE POLICY "data_records_select_own" ON "public"."data_records" FOR SELECT USING (("user_id" = ( SELECT "auth"."uid"() AS "uid")));

CREATE POLICY "data_records_update_own" ON "public"."data_records" FOR UPDATE USING (("user_id" = ( SELECT "auth"."uid"() AS "uid")));

ALTER TABLE "public"."escrow_audit_log" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."escrow_holds" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "escrow_service_role_only" ON "public"."escrow_holds" USING (((( SELECT "auth"."role"() AS "role") = 'service_role'::"text") OR (EXISTS ( SELECT 1
   FROM "public"."admin_users"
  WHERE (("admin_users"."auth_user_id" = ( SELECT "auth"."uid"() AS "uid")) AND ("admin_users"."aktiven" = true))))));

ALTER TABLE "public"."escrow_transactions" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."event_dlq" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."event_log" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."event_outbox" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."event_processing_log" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."hitl_approvals" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."inquiries" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."job" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "job_insert_customer" ON "public"."job" FOR INSERT WITH CHECK ((("customer_id" = "auth"."uid"()) OR (( SELECT "user"."role"
   FROM "public"."user"
  WHERE ("user"."id" = "auth"."uid"())) = 'ADMIN'::"text")));

ALTER TABLE "public"."job_queue" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."job_reports" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "job_select_involved_or_admin" ON "public"."job" FOR SELECT USING ((("customer_id" = "auth"."uid"()) OR ("craftworker_id" = "auth"."uid"()) OR (( SELECT "user"."role"
   FROM "public"."user"
  WHERE ("user"."id" = "auth"."uid"())) = 'ADMIN'::"text")));

CREATE POLICY "job_update_involved_or_admin" ON "public"."job" FOR UPDATE USING ((("customer_id" = "auth"."uid"()) OR ("craftworker_id" = "auth"."uid"()) OR (( SELECT "user"."role"
   FROM "public"."user"
  WHERE ("user"."id" = "auth"."uid"())) = 'ADMIN'::"text")));

ALTER TABLE "public"."marketplace_events" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."matching_logs" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."materials_lists" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."message" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "message_insert_service" ON "public"."message" FOR INSERT WITH CHECK (true);

CREATE POLICY "message_select_service" ON "public"."message" FOR SELECT USING (true);

CREATE POLICY "narocnik_own_matches" ON "public"."agent_matches" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM "public"."povprasevanja" "pov"
  WHERE (("pov"."id" = "agent_matches"."povprasevanje_id") AND ("pov"."narocnik_id" = "auth"."uid"())))));

ALTER TABLE "public"."notifications" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."obrtnik_availability" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."obrtnik_categories" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."obrtnik_profiles" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "obrtnik_profiles_admin_all" ON "public"."obrtnik_profiles" USING ("public"."is_admin"());

CREATE POLICY "obrtnik_profiles_service_role" ON "public"."obrtnik_profiles" USING (("auth"."role"() = 'service_role'::"text"));

ALTER TABLE "public"."obrtnik_reviews" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."ocene" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "ocene_admin_all" ON "public"."ocene" USING ("public"."is_admin"());

CREATE POLICY "ocene_service_role" ON "public"."ocene" USING (("auth"."role"() = 'service_role'::"text"));

ALTER TABLE "public"."offers" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "offers_insert_own" ON "public"."offers" FOR INSERT WITH CHECK (("partner_id" = ( SELECT "auth"."uid"() AS "uid")));

CREATE POLICY "offers_select_own" ON "public"."offers" FOR SELECT USING (("partner_id" = ( SELECT "auth"."uid"() AS "uid")));

CREATE POLICY "offers_update_own" ON "public"."offers" FOR UPDATE USING (("partner_id" = ( SELECT "auth"."uid"() AS "uid")));

CREATE POLICY "offers_view_all" ON "public"."offers" FOR SELECT USING (true);

ALTER TABLE "public"."partner_paketi" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "partner_paketi_select_own" ON "public"."partner_paketi" FOR SELECT USING ((("obrtnik_id" = ( SELECT "auth"."uid"() AS "uid")) OR (EXISTS ( SELECT 1
   FROM "public"."admin_users"
  WHERE (("admin_users"."auth_user_id" = ( SELECT "auth"."uid"() AS "uid")) AND ("admin_users"."aktiven" = true))))));

CREATE POLICY "partner_paketi_service_role" ON "public"."partner_paketi" USING ((( SELECT "auth"."role"() AS "role") = 'service_role'::"text"));

ALTER TABLE "public"."partners" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "partners_insert_own" ON "public"."partners" FOR INSERT WITH CHECK (("id" = ( SELECT "auth"."uid"() AS "uid")));

CREATE POLICY "partners_select_all" ON "public"."partners" FOR SELECT USING (true);

CREATE POLICY "partners_select_own" ON "public"."partners" FOR SELECT USING ((("id" = ( SELECT "auth"."uid"() AS "uid")) OR ("user_id" = ( SELECT "auth"."uid"() AS "uid"))));

CREATE POLICY "partners_update_own" ON "public"."partners" FOR UPDATE USING (("id" = ( SELECT "auth"."uid"() AS "uid")));

ALTER TABLE "public"."payment" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "payment_insert_service" ON "public"."payment" FOR INSERT WITH CHECK (true);

CREATE POLICY "payment_select_admin" ON "public"."payment" FOR SELECT USING ((( SELECT "user"."role"
   FROM "public"."user"
  WHERE ("user"."id" = "auth"."uid"())) = 'ADMIN'::"text"));

CREATE POLICY "payment_update_service" ON "public"."payment" FOR UPDATE USING (true);

ALTER TABLE "public"."payouts" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "payouts_insert_system" ON "public"."payouts" FOR INSERT TO "service_role" WITH CHECK (true);

CREATE POLICY "payouts_select_own" ON "public"."payouts" FOR SELECT USING (("craftsman_id" = ( SELECT "auth"."uid"() AS "uid")));

ALTER TABLE "public"."ponudbe" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "ponudbe_admin_all" ON "public"."ponudbe" USING ("public"."is_admin"());

CREATE POLICY "ponudbe_service_role" ON "public"."ponudbe" USING (("auth"."role"() = 'service_role'::"text"));

ALTER TABLE "public"."portfolio_items" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."povprasevanja" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "povprasevanja_admin_all" ON "public"."povprasevanja" USING ("public"."is_admin"());

CREATE POLICY "povprasevanja_service_role" ON "public"."povprasevanja" USING (("auth"."role"() = 'service_role'::"text"));

ALTER TABLE "public"."profiles" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "profiles_admin_all" ON "public"."profiles" USING ("public"."is_admin"());

CREATE POLICY "profiles_delete_own" ON "public"."profiles" FOR DELETE USING (("id" = ( SELECT "auth"."uid"() AS "uid")));

CREATE POLICY "profiles_insert_own" ON "public"."profiles" FOR INSERT WITH CHECK ((( SELECT "auth"."uid"() AS "uid") = "id"));

CREATE POLICY "profiles_public_obrtnik_read" ON "public"."profiles" FOR SELECT USING ((("role" = 'obrtnik'::"text") AND ("id" IN ( SELECT "obrtnik_profiles"."id"
   FROM "public"."obrtnik_profiles"
  WHERE ("obrtnik_profiles"."is_verified" = true)))));

CREATE POLICY "profiles_select_own" ON "public"."profiles" FOR SELECT USING (("id" = ( SELECT "auth"."uid"() AS "uid")));

CREATE POLICY "profiles_service_role" ON "public"."profiles" USING (("auth"."role"() = 'service_role'::"text"));

CREATE POLICY "profiles_update_own" ON "public"."profiles" FOR UPDATE USING (("id" = ( SELECT "auth"."uid"() AS "uid")));

ALTER TABLE "public"."push_subscriptions" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."risk_scores" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."saga_instances" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."service_areas" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "service_only" ON "public"."marketplace_events" USING (("public"."is_admin"() OR (( SELECT "auth"."role"() AS "role") = 'service_role'::"text")));

CREATE POLICY "service_only_sagas" ON "public"."saga_instances" USING ((( SELECT "auth"."role"() AS "role") = 'service_role'::"text"));

ALTER TABLE "public"."service_requests" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "service_requests_insert" ON "public"."service_requests" FOR INSERT WITH CHECK ((("narocnik_id" = ( SELECT "auth"."uid"() AS "uid")) OR (( SELECT "auth"."role"() AS "role") = 'service_role'::"text")));

CREATE POLICY "service_requests_select" ON "public"."service_requests" FOR SELECT USING ((("narocnik_id" = ( SELECT "auth"."uid"() AS "uid")) OR (( SELECT "auth"."role"() AS "role") = 'service_role'::"text") OR (EXISTS ( SELECT 1
   FROM "public"."admin_users"
  WHERE (("admin_users"."auth_user_id" = ( SELECT "auth"."uid"() AS "uid")) AND ("admin_users"."aktiven" = true))))));

CREATE POLICY "service_requests_update" ON "public"."service_requests" FOR UPDATE USING (((( SELECT "auth"."role"() AS "role") = 'service_role'::"text") OR (EXISTS ( SELECT 1
   FROM "public"."admin_users"
  WHERE (("admin_users"."auth_user_id" = ( SELECT "auth"."uid"() AS "uid")) AND ("admin_users"."aktiven" = true))))));

CREATE POLICY "service_role_all_assignments" ON "public"."assignments" TO "service_role" USING (true) WITH CHECK (true);

CREATE POLICY "service_role_all_job_queue" ON "public"."job_queue" TO "service_role" USING (true) WITH CHECK (true);

CREATE POLICY "service_role_all_task_events" ON "public"."task_events" TO "service_role" USING (true) WITH CHECK (true);

CREATE POLICY "service_role_all_task_locks" ON "public"."task_locks" TO "service_role" USING (true) WITH CHECK (true);

CREATE POLICY "service_role_all_task_sla" ON "public"."task_sla" TO "service_role" USING (true) WITH CHECK (true);

CREATE POLICY "service_role_all_zaposleni" ON "public"."zaposleni" TO "service_role" USING (true) WITH CHECK (true);

CREATE POLICY "service_role_full_access" ON "public"."hitl_approvals" TO "service_role" USING (true) WITH CHECK (true);

CREATE POLICY "service_role_only" ON "public"."event_processing_log" USING ((( SELECT "auth"."role"() AS "role") = 'service_role'::"text"));

CREATE POLICY "service_role_only" ON "public"."task_queue_jobs" USING ((( SELECT "auth"."role"() AS "role") = 'service_role'::"text"));

CREATE POLICY "service_role_outbox" ON "public"."event_outbox" USING ((( SELECT "auth"."role"() AS "role") = 'service_role'::"text"));

ALTER TABLE "public"."sporocila" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "sporocila_admin_all" ON "public"."sporocila" USING ("public"."is_admin"());

CREATE POLICY "sporocila_service_role" ON "public"."sporocila" USING (("auth"."role"() = 'service_role'::"text"));

ALTER TABLE "public"."task_events" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."task_locks" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."task_queue_jobs" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."task_sla" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."tasks" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."user" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "user_insert_service" ON "public"."user" FOR INSERT WITH CHECK (true);

CREATE POLICY "user_select_own_or_admin" ON "public"."user" FOR SELECT USING ((("auth"."uid"() = "id") OR (( SELECT "user_1"."role"
   FROM "public"."user" "user_1"
  WHERE ("user_1"."id" = "auth"."uid"())) = 'ADMIN'::"text")));

CREATE POLICY "user_update_own" ON "public"."user" FOR UPDATE USING (("auth"."uid"() = "id"));

ALTER TABLE "public"."violation" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "violation_insert_service" ON "public"."violation" FOR INSERT WITH CHECK (true);

CREATE POLICY "violation_select_admin" ON "public"."violation" FOR SELECT USING ((( SELECT "user"."role"
   FROM "public"."user"
  WHERE ("user"."id" = "auth"."uid"())) = 'ADMIN'::"text"));

ALTER TABLE "public"."zaposleni" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "zaposleni_admin_select" ON "public"."zaposleni" FOR SELECT USING ("public"."is_admin"());

CREATE POLICY "zaposleni_service_role" ON "public"."zaposleni" USING ((( SELECT "auth"."role"() AS "role") = 'service_role'::"text"));

CREATE POLICY "zaposleni_superadmin_all" ON "public"."zaposleni" USING ("public"."is_super_admin"());

ALTER PUBLICATION "supabase_realtime" OWNER TO "postgres";

ALTER PUBLICATION "supabase_realtime" ADD TABLE ONLY "public"."admin_users";

ALTER PUBLICATION "supabase_realtime" ADD TABLE ONLY "public"."hitl_approvals";

ALTER PUBLICATION "supabase_realtime" ADD TABLE ONLY "public"."notifications";

ALTER PUBLICATION "supabase_realtime" ADD TABLE ONLY "public"."ponudbe";

ALTER PUBLICATION "supabase_realtime" ADD TABLE ONLY "public"."povprasevanja";

ALTER PUBLICATION "supabase_realtime" ADD TABLE ONLY "public"."sporocila";

GRANT USAGE ON SCHEMA "public" TO "postgres";

GRANT USAGE ON SCHEMA "public" TO "anon";

GRANT USAGE ON SCHEMA "public" TO "authenticated";

GRANT USAGE ON SCHEMA "public" TO "service_role";

GRANT ALL ON FUNCTION "public"."accept_task"("p_task_id" "uuid", "p_worker_id" "uuid") TO "anon";

GRANT ALL ON FUNCTION "public"."accept_task"("p_task_id" "uuid", "p_worker_id" "uuid") TO "authenticated";

GRANT ALL ON FUNCTION "public"."accept_task"("p_task_id" "uuid", "p_worker_id" "uuid") TO "service_role";

GRANT ALL ON FUNCTION "public"."archive_ai_usage_logs"() TO "anon";

GRANT ALL ON FUNCTION "public"."archive_ai_usage_logs"() TO "authenticated";

GRANT ALL ON FUNCTION "public"."archive_ai_usage_logs"() TO "service_role";

GRANT ALL ON FUNCTION "public"."can_access_povprasevanje"("pov_id" "uuid", "check_user_id" "uuid") TO "anon";

GRANT ALL ON FUNCTION "public"."can_access_povprasevanje"("pov_id" "uuid", "check_user_id" "uuid") TO "authenticated";

GRANT ALL ON FUNCTION "public"."can_access_povprasevanje"("pov_id" "uuid", "check_user_id" "uuid") TO "service_role";

GRANT ALL ON FUNCTION "public"."check_ai_quota"("check_user_id" "uuid") TO "anon";

GRANT ALL ON FUNCTION "public"."check_ai_quota"("check_user_id" "uuid") TO "authenticated";

GRANT ALL ON FUNCTION "public"."check_ai_quota"("check_user_id" "uuid") TO "service_role";

GRANT ALL ON FUNCTION "public"."check_expired_povprasevanja"() TO "anon";

GRANT ALL ON FUNCTION "public"."check_expired_povprasevanja"() TO "authenticated";

GRANT ALL ON FUNCTION "public"."check_expired_povprasevanja"() TO "service_role";

GRANT ALL ON FUNCTION "public"."claim_task"("p_task_id" "uuid", "p_worker_id" "uuid") TO "anon";

GRANT ALL ON FUNCTION "public"."claim_task"("p_task_id" "uuid", "p_worker_id" "uuid") TO "authenticated";

GRANT ALL ON FUNCTION "public"."claim_task"("p_task_id" "uuid", "p_worker_id" "uuid") TO "service_role";

GRANT ALL ON FUNCTION "public"."cleanup_old_alerts"() TO "anon";

GRANT ALL ON FUNCTION "public"."cleanup_old_alerts"() TO "authenticated";

GRANT ALL ON FUNCTION "public"."cleanup_old_alerts"() TO "service_role";

GRANT ALL ON FUNCTION "public"."complete_task"("p_task_id" "uuid", "p_worker_id" "uuid") TO "anon";

GRANT ALL ON FUNCTION "public"."complete_task"("p_task_id" "uuid", "p_worker_id" "uuid") TO "authenticated";

GRANT ALL ON FUNCTION "public"."complete_task"("p_task_id" "uuid", "p_worker_id" "uuid") TO "service_role";

GRANT ALL ON FUNCTION "public"."escrow_auto_release"() TO "anon";

GRANT ALL ON FUNCTION "public"."escrow_auto_release"() TO "authenticated";

GRANT ALL ON FUNCTION "public"."escrow_auto_release"() TO "service_role";

GRANT ALL ON FUNCTION "public"."expire_tasks"() TO "anon";

GRANT ALL ON FUNCTION "public"."expire_tasks"() TO "authenticated";

GRANT ALL ON FUNCTION "public"."expire_tasks"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."f_ai_daily_usage_admin"() FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."f_ai_daily_usage_admin"() TO "service_role";

GRANT ALL ON FUNCTION "public"."f_ai_daily_usage_admin"() TO "reporting";

GRANT ALL ON FUNCTION "public"."get_ai_daily_limit"("tier" "text") TO "anon";

GRANT ALL ON FUNCTION "public"."get_ai_daily_limit"("tier" "text") TO "authenticated";

GRANT ALL ON FUNCTION "public"."get_ai_daily_limit"("tier" "text") TO "service_role";

GRANT ALL ON FUNCTION "public"."get_obrtnik_with_categories"("obrtnik_uuid" "uuid") TO "anon";

GRANT ALL ON FUNCTION "public"."get_obrtnik_with_categories"("obrtnik_uuid" "uuid") TO "authenticated";

GRANT ALL ON FUNCTION "public"."get_obrtnik_with_categories"("obrtnik_uuid" "uuid") TO "service_role";

GRANT ALL ON FUNCTION "public"."get_subscription_tier"("check_user_id" "uuid") TO "anon";

GRANT ALL ON FUNCTION "public"."get_subscription_tier"("check_user_id" "uuid") TO "authenticated";

GRANT ALL ON FUNCTION "public"."get_subscription_tier"("check_user_id" "uuid") TO "service_role";

GRANT ALL ON FUNCTION "public"."get_user_role"("check_user_id" "uuid") TO "anon";

GRANT ALL ON FUNCTION "public"."get_user_role"("check_user_id" "uuid") TO "authenticated";

GRANT ALL ON FUNCTION "public"."get_user_role"("check_user_id" "uuid") TO "service_role";

GRANT ALL ON FUNCTION "public"."github_create_file"("p_owner" "text", "p_repo" "text", "p_path" "text", "p_content" "text", "p_message" "text", "p_branch" "text") TO "anon";

GRANT ALL ON FUNCTION "public"."github_create_file"("p_owner" "text", "p_repo" "text", "p_path" "text", "p_content" "text", "p_message" "text", "p_branch" "text") TO "authenticated";

GRANT ALL ON FUNCTION "public"."github_create_file"("p_owner" "text", "p_repo" "text", "p_path" "text", "p_content" "text", "p_message" "text", "p_branch" "text") TO "service_role";

GRANT ALL ON FUNCTION "public"."github_create_file_direct"("p_token" "text", "p_owner" "text", "p_repo" "text", "p_path" "text", "p_content" "text", "p_message" "text", "p_branch" "text") TO "anon";

GRANT ALL ON FUNCTION "public"."github_create_file_direct"("p_token" "text", "p_owner" "text", "p_repo" "text", "p_path" "text", "p_content" "text", "p_message" "text", "p_branch" "text") TO "authenticated";

GRANT ALL ON FUNCTION "public"."github_create_file_direct"("p_token" "text", "p_owner" "text", "p_repo" "text", "p_path" "text", "p_content" "text", "p_message" "text", "p_branch" "text") TO "service_role";

GRANT ALL ON FUNCTION "public"."github_encode_path"("p_path" "text") TO "anon";

GRANT ALL ON FUNCTION "public"."github_encode_path"("p_path" "text") TO "authenticated";

GRANT ALL ON FUNCTION "public"."github_encode_path"("p_path" "text") TO "service_role";

GRANT ALL ON FUNCTION "public"."handle_new_partner"() TO "anon";

GRANT ALL ON FUNCTION "public"."handle_new_partner"() TO "authenticated";

GRANT ALL ON FUNCTION "public"."handle_new_partner"() TO "service_role";

GRANT ALL ON FUNCTION "public"."handle_new_user"() TO "anon";

GRANT ALL ON FUNCTION "public"."handle_new_user"() TO "authenticated";

GRANT ALL ON FUNCTION "public"."handle_new_user"() TO "service_role";

GRANT ALL ON FUNCTION "public"."increment_ai_usage"() TO "anon";

GRANT ALL ON FUNCTION "public"."increment_ai_usage"() TO "authenticated";

GRANT ALL ON FUNCTION "public"."increment_ai_usage"() TO "service_role";

GRANT ALL ON FUNCTION "public"."is_admin"() TO "anon";

GRANT ALL ON FUNCTION "public"."is_admin"() TO "authenticated";

GRANT ALL ON FUNCTION "public"."is_admin"() TO "service_role";

GRANT ALL ON FUNCTION "public"."is_narocnik"("check_user_id" "uuid") TO "anon";

GRANT ALL ON FUNCTION "public"."is_narocnik"("check_user_id" "uuid") TO "authenticated";

GRANT ALL ON FUNCTION "public"."is_narocnik"("check_user_id" "uuid") TO "service_role";

GRANT ALL ON FUNCTION "public"."is_obrtnik"("check_user_id" "uuid") TO "anon";

GRANT ALL ON FUNCTION "public"."is_obrtnik"("check_user_id" "uuid") TO "authenticated";

GRANT ALL ON FUNCTION "public"."is_obrtnik"("check_user_id" "uuid") TO "service_role";

GRANT ALL ON FUNCTION "public"."is_own_profile"("profile_id" "uuid") TO "anon";

GRANT ALL ON FUNCTION "public"."is_own_profile"("profile_id" "uuid") TO "authenticated";

GRANT ALL ON FUNCTION "public"."is_own_profile"("profile_id" "uuid") TO "service_role";

GRANT ALL ON FUNCTION "public"."is_super_admin"() TO "anon";

GRANT ALL ON FUNCTION "public"."is_super_admin"() TO "authenticated";

GRANT ALL ON FUNCTION "public"."is_super_admin"() TO "service_role";

GRANT ALL ON FUNCTION "public"."link_admin_user_on_signup"() TO "anon";

GRANT ALL ON FUNCTION "public"."link_admin_user_on_signup"() TO "authenticated";

GRANT ALL ON FUNCTION "public"."link_admin_user_on_signup"() TO "service_role";

GRANT ALL ON FUNCTION "public"."log_escrow_action"("p_transaction_id" "uuid", "p_hold_id" "uuid", "p_action" "text", "p_old_state" "jsonb", "p_new_state" "jsonb", "p_performed_by" "uuid") TO "anon";

GRANT ALL ON FUNCTION "public"."log_escrow_action"("p_transaction_id" "uuid", "p_hold_id" "uuid", "p_action" "text", "p_old_state" "jsonb", "p_new_state" "jsonb", "p_performed_by" "uuid") TO "authenticated";

GRANT ALL ON FUNCTION "public"."log_escrow_action"("p_transaction_id" "uuid", "p_hold_id" "uuid", "p_action" "text", "p_old_state" "jsonb", "p_new_state" "jsonb", "p_performed_by" "uuid") TO "service_role";

GRANT ALL ON FUNCTION "public"."prevent_double_claim"() TO "anon";

GRANT ALL ON FUNCTION "public"."prevent_double_claim"() TO "authenticated";

GRANT ALL ON FUNCTION "public"."prevent_double_claim"() TO "service_role";

GRANT ALL ON FUNCTION "public"."publish_task"("p_task_id" "uuid", "p_actor_id" "uuid") TO "anon";

GRANT ALL ON FUNCTION "public"."publish_task"("p_task_id" "uuid", "p_actor_id" "uuid") TO "authenticated";

GRANT ALL ON FUNCTION "public"."publish_task"("p_task_id" "uuid", "p_actor_id" "uuid") TO "service_role";

GRANT ALL ON FUNCTION "public"."recalc_obrtnik_rating"() TO "anon";

GRANT ALL ON FUNCTION "public"."recalc_obrtnik_rating"() TO "authenticated";

GRANT ALL ON FUNCTION "public"."recalc_obrtnik_rating"() TO "service_role";

GRANT ALL ON FUNCTION "public"."refresh_ai_analytics"() TO "anon";

GRANT ALL ON FUNCTION "public"."refresh_ai_analytics"() TO "authenticated";

GRANT ALL ON FUNCTION "public"."refresh_ai_analytics"() TO "service_role";

GRANT ALL ON FUNCTION "public"."reset_daily_ai_quota"() TO "anon";

GRANT ALL ON FUNCTION "public"."reset_daily_ai_quota"() TO "authenticated";

GRANT ALL ON FUNCTION "public"."reset_daily_ai_quota"() TO "service_role";

GRANT ALL ON FUNCTION "public"."rls_auto_enable"() TO "anon";

GRANT ALL ON FUNCTION "public"."rls_auto_enable"() TO "authenticated";

GRANT ALL ON FUNCTION "public"."rls_auto_enable"() TO "service_role";

GRANT ALL ON FUNCTION "public"."set_hitl_updated_at"() TO "anon";

GRANT ALL ON FUNCTION "public"."set_hitl_updated_at"() TO "authenticated";

GRANT ALL ON FUNCTION "public"."set_hitl_updated_at"() TO "service_role";

GRANT ALL ON FUNCTION "public"."set_updated_at"() TO "anon";

GRANT ALL ON FUNCTION "public"."set_updated_at"() TO "authenticated";

GRANT ALL ON FUNCTION "public"."set_updated_at"() TO "service_role";

GRANT ALL ON FUNCTION "public"."set_updated_at_metadata"() TO "anon";

GRANT ALL ON FUNCTION "public"."set_updated_at_metadata"() TO "authenticated";

GRANT ALL ON FUNCTION "public"."set_updated_at_metadata"() TO "service_role";

GRANT ALL ON FUNCTION "public"."start_task"("p_task_id" "uuid", "p_worker_id" "uuid") TO "anon";

GRANT ALL ON FUNCTION "public"."start_task"("p_task_id" "uuid", "p_worker_id" "uuid") TO "authenticated";

GRANT ALL ON FUNCTION "public"."start_task"("p_task_id" "uuid", "p_worker_id" "uuid") TO "service_role";

GRANT ALL ON FUNCTION "public"."tr_broadcast_notification"() TO "anon";

GRANT ALL ON FUNCTION "public"."tr_broadcast_notification"() TO "authenticated";

GRANT ALL ON FUNCTION "public"."tr_broadcast_notification"() TO "service_role";

GRANT ALL ON FUNCTION "public"."tr_broadcast_ponudba"() TO "anon";

GRANT ALL ON FUNCTION "public"."tr_broadcast_ponudba"() TO "authenticated";

GRANT ALL ON FUNCTION "public"."tr_broadcast_ponudba"() TO "service_role";

GRANT ALL ON FUNCTION "public"."tr_broadcast_povprasevanje"() TO "anon";

GRANT ALL ON FUNCTION "public"."tr_broadcast_povprasevanje"() TO "authenticated";

GRANT ALL ON FUNCTION "public"."tr_broadcast_povprasevanje"() TO "service_role";

GRANT ALL ON FUNCTION "public"."tr_broadcast_sporocila"() TO "anon";

GRANT ALL ON FUNCTION "public"."tr_broadcast_sporocila"() TO "authenticated";

GRANT ALL ON FUNCTION "public"."tr_broadcast_sporocila"() TO "service_role";

GRANT ALL ON FUNCTION "public"."update_admin_users_updated_at"() TO "anon";

GRANT ALL ON FUNCTION "public"."update_admin_users_updated_at"() TO "authenticated";

GRANT ALL ON FUNCTION "public"."update_admin_users_updated_at"() TO "service_role";

GRANT ALL ON FUNCTION "public"."update_agent_conversation_timestamp"() TO "anon";

GRANT ALL ON FUNCTION "public"."update_agent_conversation_timestamp"() TO "authenticated";

GRANT ALL ON FUNCTION "public"."update_agent_conversation_timestamp"() TO "service_role";

GRANT ALL ON FUNCTION "public"."update_obrtnik_avg_rating"() TO "anon";

GRANT ALL ON FUNCTION "public"."update_obrtnik_avg_rating"() TO "authenticated";

GRANT ALL ON FUNCTION "public"."update_obrtnik_avg_rating"() TO "service_role";

GRANT ALL ON FUNCTION "public"."update_obrtnik_rating"() TO "anon";

GRANT ALL ON FUNCTION "public"."update_obrtnik_rating"() TO "authenticated";

GRANT ALL ON FUNCTION "public"."update_obrtnik_rating"() TO "service_role";

GRANT ALL ON FUNCTION "public"."update_povprasevanja_updated_at"() TO "anon";

GRANT ALL ON FUNCTION "public"."update_povprasevanja_updated_at"() TO "authenticated";

GRANT ALL ON FUNCTION "public"."update_povprasevanja_updated_at"() TO "service_role";

GRANT ALL ON FUNCTION "public"."update_profiles_updated_at"() TO "anon";

GRANT ALL ON FUNCTION "public"."update_profiles_updated_at"() TO "authenticated";

GRANT ALL ON FUNCTION "public"."update_profiles_updated_at"() TO "service_role";

GRANT ALL ON FUNCTION "public"."update_sla_on_claim"() TO "anon";

GRANT ALL ON FUNCTION "public"."update_sla_on_claim"() TO "authenticated";

GRANT ALL ON FUNCTION "public"."update_sla_on_claim"() TO "service_role";

GRANT ALL ON FUNCTION "public"."update_updated_at"() TO "anon";

GRANT ALL ON FUNCTION "public"."update_updated_at"() TO "authenticated";

GRANT ALL ON FUNCTION "public"."update_updated_at"() TO "service_role";

GRANT ALL ON FUNCTION "public"."update_updated_at_column"() TO "anon";

GRANT ALL ON FUNCTION "public"."update_updated_at_column"() TO "authenticated";

GRANT ALL ON FUNCTION "public"."update_updated_at_column"() TO "service_role";

GRANT ALL ON FUNCTION "public"."upsert_agent_cost_summary"("p_user_id" "uuid", "p_agent_type" "text", "p_tokens_in" integer, "p_tokens_out" integer, "p_cost_usd" numeric) TO "anon";

GRANT ALL ON FUNCTION "public"."upsert_agent_cost_summary"("p_user_id" "uuid", "p_agent_type" "text", "p_tokens_in" integer, "p_tokens_out" integer, "p_cost_usd" numeric) TO "authenticated";

GRANT ALL ON FUNCTION "public"."upsert_agent_cost_summary"("p_user_id" "uuid", "p_agent_type" "text", "p_tokens_in" integer, "p_tokens_out" integer, "p_cost_usd" numeric) TO "service_role";

GRANT ALL ON TABLE "public"."admin_audit_log" TO "anon";

GRANT ALL ON TABLE "public"."admin_audit_log" TO "authenticated";

GRANT ALL ON TABLE "public"."admin_audit_log" TO "service_role";

GRANT ALL ON TABLE "public"."admin_users" TO "anon";

GRANT ALL ON TABLE "public"."admin_users" TO "authenticated";

GRANT ALL ON TABLE "public"."admin_users" TO "service_role";

GRANT ALL ON TABLE "public"."agent_conversations" TO "anon";

GRANT ALL ON TABLE "public"."agent_conversations" TO "authenticated";

GRANT ALL ON TABLE "public"."agent_conversations" TO "service_role";

GRANT ALL ON TABLE "public"."agent_cost_summary" TO "anon";

GRANT ALL ON TABLE "public"."agent_cost_summary" TO "authenticated";

GRANT ALL ON TABLE "public"."agent_cost_summary" TO "service_role";

GRANT ALL ON TABLE "public"."agent_definitions" TO "anon";

GRANT ALL ON TABLE "public"."agent_definitions" TO "authenticated";

GRANT ALL ON TABLE "public"."agent_definitions" TO "service_role";

GRANT ALL ON TABLE "public"."agent_job_reports" TO "anon";

GRANT ALL ON TABLE "public"."agent_job_reports" TO "authenticated";

GRANT ALL ON TABLE "public"."agent_job_reports" TO "service_role";

GRANT ALL ON TABLE "public"."agent_jobs" TO "anon";

GRANT ALL ON TABLE "public"."agent_jobs" TO "authenticated";

GRANT ALL ON TABLE "public"."agent_jobs" TO "service_role";

GRANT ALL ON TABLE "public"."agent_logs" TO "anon";

GRANT ALL ON TABLE "public"."agent_logs" TO "authenticated";

GRANT ALL ON TABLE "public"."agent_logs" TO "service_role";

GRANT ALL ON TABLE "public"."agent_matches" TO "anon";

GRANT ALL ON TABLE "public"."agent_matches" TO "authenticated";

GRANT ALL ON TABLE "public"."agent_matches" TO "service_role";

GRANT ALL ON TABLE "public"."agent_material_lists" TO "anon";

GRANT ALL ON TABLE "public"."agent_material_lists" TO "authenticated";

GRANT ALL ON TABLE "public"."agent_material_lists" TO "service_role";

GRANT ALL ON TABLE "public"."agent_quote_drafts" TO "anon";

GRANT ALL ON TABLE "public"."agent_quote_drafts" TO "authenticated";

GRANT ALL ON TABLE "public"."agent_quote_drafts" TO "service_role";

GRANT ALL ON TABLE "public"."agent_user_memory" TO "anon";

GRANT ALL ON TABLE "public"."agent_user_memory" TO "authenticated";

GRANT ALL ON TABLE "public"."agent_user_memory" TO "service_role";

GRANT ALL ON TABLE "public"."ai_agent_conversations" TO "anon";

GRANT ALL ON TABLE "public"."ai_agent_conversations" TO "authenticated";

GRANT ALL ON TABLE "public"."ai_agent_conversations" TO "service_role";

GRANT ALL ON TABLE "public"."ai_usage_logs" TO "anon";

GRANT ALL ON TABLE "public"."ai_usage_logs" TO "authenticated";

GRANT ALL ON TABLE "public"."ai_usage_logs" TO "service_role";

GRANT ALL ON TABLE "public"."ai_usage_analytics" TO "anon";

GRANT ALL ON TABLE "public"."ai_usage_analytics" TO "authenticated";

GRANT ALL ON TABLE "public"."ai_usage_analytics" TO "service_role";

GRANT ALL ON TABLE "public"."alert_log" TO "anon";

GRANT ALL ON TABLE "public"."alert_log" TO "authenticated";

GRANT ALL ON TABLE "public"."alert_log" TO "service_role";

GRANT ALL ON TABLE "public"."analytics_events" TO "anon";

GRANT ALL ON TABLE "public"."analytics_events" TO "authenticated";

GRANT ALL ON TABLE "public"."analytics_events" TO "service_role";

GRANT ALL ON TABLE "public"."assignments" TO "anon";

GRANT ALL ON TABLE "public"."assignments" TO "authenticated";

GRANT ALL ON TABLE "public"."assignments" TO "service_role";

GRANT ALL ON TABLE "public"."calendar_connections" TO "anon";

GRANT ALL ON TABLE "public"."calendar_connections" TO "authenticated";

GRANT ALL ON TABLE "public"."calendar_connections" TO "service_role";

GRANT ALL ON TABLE "public"."categories" TO "anon";

GRANT ALL ON TABLE "public"."categories" TO "authenticated";

GRANT ALL ON TABLE "public"."categories" TO "service_role";

GRANT ALL ON TABLE "public"."commission_logs" TO "anon";

GRANT ALL ON TABLE "public"."commission_logs" TO "authenticated";

GRANT ALL ON TABLE "public"."commission_logs" TO "service_role";

GRANT ALL ON TABLE "public"."conversation" TO "anon";

GRANT ALL ON TABLE "public"."conversation" TO "authenticated";

GRANT ALL ON TABLE "public"."conversation" TO "service_role";

GRANT ALL ON TABLE "public"."craftworker_profile" TO "anon";

GRANT ALL ON TABLE "public"."craftworker_profile" TO "authenticated";

GRANT ALL ON TABLE "public"."craftworker_profile" TO "service_role";

GRANT ALL ON TABLE "public"."data_records" TO "anon";

GRANT ALL ON TABLE "public"."data_records" TO "authenticated";

GRANT ALL ON TABLE "public"."data_records" TO "service_role";

GRANT ALL ON TABLE "public"."escrow_audit_log" TO "anon";

GRANT ALL ON TABLE "public"."escrow_audit_log" TO "authenticated";

GRANT ALL ON TABLE "public"."escrow_audit_log" TO "service_role";

GRANT ALL ON TABLE "public"."escrow_holds" TO "anon";

GRANT ALL ON TABLE "public"."escrow_holds" TO "authenticated";

GRANT ALL ON TABLE "public"."escrow_holds" TO "service_role";

GRANT ALL ON TABLE "public"."escrow_transactions" TO "anon";

GRANT ALL ON TABLE "public"."escrow_transactions" TO "authenticated";

GRANT ALL ON TABLE "public"."escrow_transactions" TO "service_role";

GRANT ALL ON TABLE "public"."event_dlq" TO "anon";

GRANT ALL ON TABLE "public"."event_dlq" TO "authenticated";

GRANT ALL ON TABLE "public"."event_dlq" TO "service_role";

GRANT ALL ON TABLE "public"."event_log" TO "anon";

GRANT ALL ON TABLE "public"."event_log" TO "authenticated";

GRANT ALL ON TABLE "public"."event_log" TO "service_role";

GRANT ALL ON TABLE "public"."event_outbox" TO "anon";

GRANT ALL ON TABLE "public"."event_outbox" TO "authenticated";

GRANT ALL ON TABLE "public"."event_outbox" TO "service_role";

GRANT ALL ON TABLE "public"."event_processing_log" TO "anon";

GRANT ALL ON TABLE "public"."event_processing_log" TO "authenticated";

GRANT ALL ON TABLE "public"."event_processing_log" TO "service_role";

GRANT ALL ON TABLE "public"."hitl_approvals" TO "anon";

GRANT ALL ON TABLE "public"."hitl_approvals" TO "authenticated";

GRANT ALL ON TABLE "public"."hitl_approvals" TO "service_role";

GRANT ALL ON TABLE "public"."inquiries" TO "anon";

GRANT ALL ON TABLE "public"."inquiries" TO "authenticated";

GRANT ALL ON TABLE "public"."inquiries" TO "service_role";

GRANT ALL ON TABLE "public"."job" TO "anon";

GRANT ALL ON TABLE "public"."job" TO "authenticated";

GRANT ALL ON TABLE "public"."job" TO "service_role";

GRANT ALL ON TABLE "public"."job_queue" TO "anon";

GRANT ALL ON TABLE "public"."job_queue" TO "authenticated";

GRANT ALL ON TABLE "public"."job_queue" TO "service_role";

GRANT ALL ON TABLE "public"."job_reports" TO "anon";

GRANT ALL ON TABLE "public"."job_reports" TO "authenticated";

GRANT ALL ON TABLE "public"."job_reports" TO "service_role";

GRANT ALL ON TABLE "public"."marketplace_events" TO "anon";

GRANT ALL ON TABLE "public"."marketplace_events" TO "authenticated";

GRANT ALL ON TABLE "public"."marketplace_events" TO "service_role";

GRANT ALL ON TABLE "public"."matching_logs" TO "anon";

GRANT ALL ON TABLE "public"."matching_logs" TO "authenticated";

GRANT ALL ON TABLE "public"."matching_logs" TO "service_role";

GRANT ALL ON TABLE "public"."materials_lists" TO "anon";

GRANT ALL ON TABLE "public"."materials_lists" TO "authenticated";

GRANT ALL ON TABLE "public"."materials_lists" TO "service_role";

GRANT ALL ON TABLE "public"."message" TO "anon";

GRANT ALL ON TABLE "public"."message" TO "authenticated";

GRANT ALL ON TABLE "public"."message" TO "service_role";

GRANT ALL ON TABLE "public"."notifications" TO "anon";

GRANT ALL ON TABLE "public"."notifications" TO "authenticated";

GRANT ALL ON TABLE "public"."notifications" TO "service_role";

GRANT ALL ON TABLE "public"."obrtnik_availability" TO "anon";

GRANT ALL ON TABLE "public"."obrtnik_availability" TO "authenticated";

GRANT ALL ON TABLE "public"."obrtnik_availability" TO "service_role";

GRANT ALL ON TABLE "public"."obrtnik_categories" TO "anon";

GRANT ALL ON TABLE "public"."obrtnik_categories" TO "authenticated";

GRANT ALL ON TABLE "public"."obrtnik_categories" TO "service_role";

GRANT ALL ON TABLE "public"."obrtnik_profiles" TO "anon";

GRANT ALL ON TABLE "public"."obrtnik_profiles" TO "authenticated";

GRANT ALL ON TABLE "public"."obrtnik_profiles" TO "service_role";

GRANT ALL ON TABLE "public"."profiles" TO "anon";

GRANT ALL ON TABLE "public"."profiles" TO "authenticated";

GRANT ALL ON TABLE "public"."profiles" TO "service_role";

GRANT ALL ON TABLE "public"."obrtnik_public_view" TO "anon";

GRANT ALL ON TABLE "public"."obrtnik_public_view" TO "authenticated";

GRANT ALL ON TABLE "public"."obrtnik_public_view" TO "service_role";

GRANT ALL ON TABLE "public"."obrtnik_reviews" TO "anon";

GRANT ALL ON TABLE "public"."obrtnik_reviews" TO "authenticated";

GRANT ALL ON TABLE "public"."obrtnik_reviews" TO "service_role";

GRANT ALL ON TABLE "public"."ocene" TO "anon";

GRANT ALL ON TABLE "public"."ocene" TO "authenticated";

GRANT ALL ON TABLE "public"."ocene" TO "service_role";

GRANT ALL ON TABLE "public"."offers" TO "anon";

GRANT ALL ON TABLE "public"."offers" TO "authenticated";

GRANT ALL ON TABLE "public"."offers" TO "service_role";

GRANT ALL ON TABLE "public"."partner_accounts" TO "anon";

GRANT ALL ON TABLE "public"."partner_accounts" TO "authenticated";

GRANT ALL ON TABLE "public"."partner_accounts" TO "service_role";

GRANT ALL ON TABLE "public"."partner_paketi" TO "anon";

GRANT ALL ON TABLE "public"."partner_paketi" TO "authenticated";

GRANT ALL ON TABLE "public"."partner_paketi" TO "service_role";

GRANT ALL ON TABLE "public"."partners" TO "anon";

GRANT ALL ON TABLE "public"."partners" TO "authenticated";

GRANT ALL ON TABLE "public"."partners" TO "service_role";

GRANT ALL ON TABLE "public"."partners_view" TO "anon";

GRANT ALL ON TABLE "public"."partners_view" TO "authenticated";

GRANT ALL ON TABLE "public"."partners_view" TO "service_role";

GRANT ALL ON TABLE "public"."payment" TO "anon";

GRANT ALL ON TABLE "public"."payment" TO "authenticated";

GRANT ALL ON TABLE "public"."payment" TO "service_role";

GRANT ALL ON TABLE "public"."payouts" TO "anon";

GRANT ALL ON TABLE "public"."payouts" TO "authenticated";

GRANT ALL ON TABLE "public"."payouts" TO "service_role";

GRANT ALL ON TABLE "public"."ponudbe" TO "anon";

GRANT ALL ON TABLE "public"."ponudbe" TO "authenticated";

GRANT ALL ON TABLE "public"."ponudbe" TO "service_role";

GRANT ALL ON TABLE "public"."portfolio_items" TO "anon";

GRANT ALL ON TABLE "public"."portfolio_items" TO "authenticated";

GRANT ALL ON TABLE "public"."portfolio_items" TO "service_role";

GRANT ALL ON TABLE "public"."povprasevanja" TO "anon";

GRANT ALL ON TABLE "public"."povprasevanja" TO "authenticated";

GRANT ALL ON TABLE "public"."povprasevanja" TO "service_role";

GRANT ALL ON TABLE "public"."povprasevanja_with_stats" TO "anon";

GRANT ALL ON TABLE "public"."povprasevanja_with_stats" TO "authenticated";

GRANT ALL ON TABLE "public"."povprasevanja_with_stats" TO "service_role";

GRANT ALL ON TABLE "public"."push_subscriptions" TO "anon";

GRANT ALL ON TABLE "public"."push_subscriptions" TO "authenticated";

GRANT ALL ON TABLE "public"."push_subscriptions" TO "service_role";

GRANT ALL ON TABLE "public"."risk_scores" TO "anon";

GRANT ALL ON TABLE "public"."risk_scores" TO "authenticated";

GRANT ALL ON TABLE "public"."risk_scores" TO "service_role";

GRANT ALL ON TABLE "public"."saga_instances" TO "anon";

GRANT ALL ON TABLE "public"."saga_instances" TO "authenticated";

GRANT ALL ON TABLE "public"."saga_instances" TO "service_role";

GRANT ALL ON TABLE "public"."service_areas" TO "anon";

GRANT ALL ON TABLE "public"."service_areas" TO "authenticated";

GRANT ALL ON TABLE "public"."service_areas" TO "service_role";

GRANT ALL ON TABLE "public"."service_requests" TO "anon";

GRANT ALL ON TABLE "public"."service_requests" TO "authenticated";

GRANT ALL ON TABLE "public"."service_requests" TO "service_role";

GRANT ALL ON TABLE "public"."sporocila" TO "anon";

GRANT ALL ON TABLE "public"."sporocila" TO "authenticated";

GRANT ALL ON TABLE "public"."sporocila" TO "service_role";

GRANT ALL ON TABLE "public"."task_events" TO "anon";

GRANT ALL ON TABLE "public"."task_events" TO "authenticated";

GRANT ALL ON TABLE "public"."task_events" TO "service_role";

GRANT ALL ON TABLE "public"."task_locks" TO "anon";

GRANT ALL ON TABLE "public"."task_locks" TO "authenticated";

GRANT ALL ON TABLE "public"."task_locks" TO "service_role";

GRANT ALL ON TABLE "public"."task_queue_jobs" TO "anon";

GRANT ALL ON TABLE "public"."task_queue_jobs" TO "authenticated";

GRANT ALL ON TABLE "public"."task_queue_jobs" TO "service_role";

GRANT ALL ON TABLE "public"."task_sla" TO "anon";

GRANT ALL ON TABLE "public"."task_sla" TO "authenticated";

GRANT ALL ON TABLE "public"."task_sla" TO "service_role";

GRANT ALL ON TABLE "public"."tasks" TO "anon";

GRANT ALL ON TABLE "public"."tasks" TO "authenticated";

GRANT ALL ON TABLE "public"."tasks" TO "service_role";

GRANT ALL ON TABLE "public"."user" TO "anon";

GRANT ALL ON TABLE "public"."user" TO "authenticated";

GRANT ALL ON TABLE "public"."user" TO "service_role";

GRANT ALL ON TABLE "public"."v_agent_cost_by_day" TO "anon";

GRANT ALL ON TABLE "public"."v_agent_cost_by_day" TO "authenticated";

GRANT ALL ON TABLE "public"."v_agent_cost_by_day" TO "service_role";

GRANT ALL ON TABLE "public"."v_agent_cost_by_tier" TO "anon";

GRANT ALL ON TABLE "public"."v_agent_cost_by_tier" TO "authenticated";

GRANT ALL ON TABLE "public"."v_agent_cost_by_tier" TO "service_role";

GRANT ALL ON TABLE "public"."v_agent_jobs_stats" TO "anon";

GRANT ALL ON TABLE "public"."v_agent_jobs_stats" TO "authenticated";

GRANT ALL ON TABLE "public"."v_agent_jobs_stats" TO "service_role";

GRANT ALL ON TABLE "public"."v_ai_daily_usage" TO "anon";

GRANT ALL ON TABLE "public"."v_ai_daily_usage" TO "authenticated";

GRANT ALL ON TABLE "public"."v_ai_daily_usage" TO "service_role";

GRANT ALL ON TABLE "public"."v_ai_daily_usage_admin" TO "service_role";

GRANT SELECT ON TABLE "public"."v_ai_daily_usage_admin" TO "reporting";

GRANT ALL ON TABLE "public"."v_top_cost_users" TO "anon";

GRANT ALL ON TABLE "public"."v_top_cost_users" TO "authenticated";

GRANT ALL ON TABLE "public"."v_top_cost_users" TO "service_role";

GRANT ALL ON TABLE "public"."violation" TO "anon";

GRANT ALL ON TABLE "public"."violation" TO "authenticated";

GRANT ALL ON TABLE "public"."violation" TO "service_role";

GRANT ALL ON TABLE "public"."zaposleni" TO "anon";

GRANT ALL ON TABLE "public"."zaposleni" TO "authenticated";

GRANT ALL ON TABLE "public"."zaposleni" TO "service_role";

ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "postgres";

ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "anon";

ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "authenticated";

ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "service_role";

ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "postgres";

ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "anon";

ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "authenticated";

ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "service_role";

ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "postgres";

ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "anon";

ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "authenticated";

ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "service_role";
