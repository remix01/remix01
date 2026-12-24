CREATE TRIGGER on_auth_user_created AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

CREATE TRIGGER on_auth_user_created_link_admin AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION public.link_admin_user_on_signup();

CREATE TRIGGER on_auth_user_created_partner AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION public.handle_new_partner();

create policy "rt_chat_broadcast_insert"
  on "realtime"."messages"
  as permissive
  for insert
  to public
with check (((realtime.topic() ~~ 'room:povp:%:messages'::text) AND realtime.liftgo_is_participant((split_part(realtime.topic(), ':'::text, 3))::uuid, auth.uid())));

create policy "rt_chat_participants_select"
  on "realtime"."messages"
  as permissive
  for select
  to public
using (((realtime.topic() ~~ 'room:povp:%:messages'::text) AND realtime.liftgo_is_participant((split_part(realtime.topic(), ':'::text, 3))::uuid, auth.uid())));

create policy "rt_own_notifications_select"
  on "realtime"."messages"
  as permissive
  for select
  to public
using (((realtime.topic() ~~ 'user:%:notifications'::text) AND ((split_part(realtime.topic(), ':'::text, 2))::uuid = auth.uid())));

create policy "rt_request_participants_select"
  on "realtime"."messages"
  as permissive
  for select
  to public
using (((realtime.topic() ~~ 'povp:%:updates'::text) AND realtime.liftgo_is_participant((split_part(realtime.topic(), ':'::text, 2))::uuid, auth.uid())));

create policy "Auth users upload to agent-uploads"
  on "storage"."objects"
  as permissive
  for insert
  to authenticated
with check (((bucket_id = 'agent-uploads'::text) AND ((storage.foldername(name))[1] = 'video-diagnosis'::text) AND ((storage.foldername(name))[2] = (auth.uid())::text)));

create policy "Public read agent-uploads"
  on "storage"."objects"
  as permissive
  for select
  to public
using ((bucket_id = 'agent-uploads'::text));

create policy "Users delete own agent-uploads"
  on "storage"."objects"
  as permissive
  for delete
  to authenticated
using (((bucket_id = 'agent-uploads'::text) AND ((storage.foldername(name))[2] = (auth.uid())::text)));
