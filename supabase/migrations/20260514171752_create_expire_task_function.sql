-- Create expire_task RPC function
CREATE OR REPLACE FUNCTION public.expire_task(
  p_task_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  -- Mark task as expired
  UPDATE tasks 
  SET 
    status = 'expired',
    expired_at = now()
  WHERE id = p_task_id 
    AND status IN ('published', 'assigned')
    AND (expires_at IS NOT NULL AND expires_at < now());
  
  -- Log expiry event if task was updated
  IF FOUND THEN
    INSERT INTO task_events(task_id, event_type, payload)
    VALUES (
      p_task_id, 
      'expired',
      jsonb_build_object('expired_at', now())
    );
  END IF;
END;
$$;

COMMENT ON FUNCTION public.expire_task IS 
'Marks a task as expired if past its expiration date';;
