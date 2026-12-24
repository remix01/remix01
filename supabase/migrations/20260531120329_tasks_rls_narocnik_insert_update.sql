-- Add missing INSERT and UPDATE RLS policies for narocnik on tasks table
DO $$
BEGIN
  -- INSERT policy: narocnik can create own tasks
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE tablename = 'tasks' AND policyname = 'Narocniki can create tasks'
  ) THEN
    EXECUTE $policy$
      CREATE POLICY "Narocniki can create tasks"
        ON tasks FOR INSERT
        WITH CHECK (customer_id = (SELECT auth.uid()))
    $policy$;
  END IF;

  -- UPDATE policy: narocnik can update own tasks
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE tablename = 'tasks' AND policyname = 'Narocniki can update own tasks'
  ) THEN
    EXECUTE $policy$
      CREATE POLICY "Narocniki can update own tasks"
        ON tasks FOR UPDATE
        USING (customer_id = (SELECT auth.uid()))
    $policy$;
  END IF;
END $$;;
