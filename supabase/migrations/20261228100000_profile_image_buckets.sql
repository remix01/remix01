-- Public pictures of a craftsman: profile picture and portfolio. Anyone with the link can view
-- them (public bucket); only the owner can add, list and delete, in the folder named by their id.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES
  ('avatars', 'avatars', true, 5242880, ARRAY['image/jpeg', 'image/png', 'image/webp']),
  ('portfolio', 'portfolio', true, 10485760, ARRAY['image/jpeg', 'image/png', 'image/webp'])
ON CONFLICT (id) DO UPDATE SET
  public = EXCLUDED.public,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS "avatars: owner upload" ON storage.objects;
CREATE POLICY "avatars: owner upload" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'avatars' AND (storage.foldername(name))[1] = (SELECT auth.uid())::text);

DROP POLICY IF EXISTS "portfolio: craftsman upload" ON storage.objects;
CREATE POLICY "portfolio: craftsman upload" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'portfolio'
    AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
    AND EXISTS (SELECT 1 FROM public.obrtnik_profiles o WHERE o.id = (SELECT auth.uid()))
  );

-- Deleting needs SELECT too
DROP POLICY IF EXISTS "profile images: owner read" ON storage.objects;
CREATE POLICY "profile images: owner read" ON storage.objects
  FOR SELECT TO authenticated
  USING (bucket_id IN ('avatars', 'portfolio') AND (storage.foldername(name))[1] = (SELECT auth.uid())::text);

DROP POLICY IF EXISTS "profile images: owner delete" ON storage.objects;
CREATE POLICY "profile images: owner delete" ON storage.objects
  FOR DELETE TO authenticated
  USING (bucket_id IN ('avatars', 'portfolio') AND (storage.foldername(name))[1] = (SELECT auth.uid())::text);
