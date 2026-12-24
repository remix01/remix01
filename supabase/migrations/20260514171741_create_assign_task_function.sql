-- Create assign_task RPC function
CREATE OR REPLACE FUNCTION public.assign_task(
  p_task_id uuid,
  p_worker_id text,
  p_assigned_by uuid DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  -- Update task status and assigned worker
  UPDATE tasks 
  SET 
    assigned_to = p_worker_id,
    status = 'assigned'
  WHERE id = p_task_id 
    AND status = 'published';
  
  -- Log the assignment event
  INSERT INTO task_events(task_id, event_type, actor_id, payload)
  VALUES (
    p_task_id, 
    'assigned', 
    p_assigned_by,
    jsonb_build_object('worker_id', p_worker_id)
  );
  
  -- Create assignment record
  INSERT INTO assignments(task_id, worker_id, assigned_by)
  VALUES (p_task_id, p_worker_id, p_assigned_by);
END;
$$;

COMMENT ON FUNCTION public.assign_task IS 
'Assigns a task to a worker and logs the event atomically';;
