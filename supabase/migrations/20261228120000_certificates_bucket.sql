-- Certificates of craftsmen. Private bucket: a file opens only with a short-lived signed link,
-- which storage gives to those who can read the row: the owner and LiftGO administrators.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('certificates', 'certificates', false, 5242880, ARRAY['application/pdf', 'image/jpeg', 'image/png'])
ON CONFLICT (id) DO UPDATE SET
  public = EXCLUDED.public,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS "certificates: craftsman upload" ON storage.objects;
CREATE POLICY "certificates: craftsman upload" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'certificates'
    AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
    AND EXISTS (SELECT 1 FROM public.obrtnik_profiles o WHERE o.id = (SELECT auth.uid()))
  );

DROP POLICY IF EXISTS "certificates: owner and admin read" ON storage.objects;
CREATE POLICY "certificates: owner and admin read" ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'certificates'
    AND ((storage.foldername(name))[1] = (SELECT auth.uid())::text OR (SELECT public.is_admin()))
  );

DROP POLICY IF EXISTS "certificates: owner delete" ON storage.objects;
CREATE POLICY "certificates: owner delete" ON storage.objects
  FOR DELETE TO authenticated
  USING (bucket_id = 'certificates' AND (storage.foldername(name))[1] = (SELECT auth.uid())::text);
