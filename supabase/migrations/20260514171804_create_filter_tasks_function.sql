-- Create filter_tasks RPC function
CREATE OR REPLACE FUNCTION public.filter_tasks(
  p_status text DEFAULT NULL,
  p_category_id uuid DEFAULT NULL,
  p_assigned_to text DEFAULT NULL,
  p_limit integer DEFAULT 50
)
RETURNS TABLE (
  id uuid,
  title text,
  description text,
  status text,
  category_id uuid,
  assigned_to text,
  created_by uuid,
  created_at timestamp without time zone,
  published_at timestamp without time zone,
  expires_at timestamp without time zone
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  RETURN QUERY
  SELECT 
    t.id,
    t.title,
    t.description,
    t.status,
    t.category_id,
    t.assigned_to,
    t.created_by,
    t.created_at,
    t.published_at,
    t.expires_at
  FROM tasks t
  WHERE 
    (p_status IS NULL OR t.status = p_status)
    AND (p_category_id IS NULL OR t.category_id = p_category_id)
    AND (p_assigned_to IS NULL OR t.assigned_to = p_assigned_to)
  ORDER BY t.created_at DESC
  LIMIT p_limit;
END;
$$;

COMMENT ON FUNCTION public.filter_tasks IS 
'Filters tasks by status, category, and assigned worker with optional parameters';;
