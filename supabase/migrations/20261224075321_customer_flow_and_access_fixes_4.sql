DROP POLICY IF EXISTS "Obrtnik sees assigned povprasevanja" ON public.povprasevanja;
CREATE POLICY "Obrtnik sees assigned povprasevanja" ON public.povprasevanja
  FOR SELECT TO authenticated
  USING (obrtnik_id = (SELECT auth.uid()));;
