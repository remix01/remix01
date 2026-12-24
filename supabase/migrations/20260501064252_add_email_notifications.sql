create extension if not exists pg_net with schema extensions;

create or replace function public.send_partner_welcome_email()
returns trigger
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  _function_url text := 'https://whabaeatixtymbccwigu.supabase.co/functions/v1/resend-email';
  _frontend_url text := 'https://v0-liftgo-platform-concept-info-36187542s-projects.vercel.app';
  _payload      jsonb;
  _already_sent boolean;
begin
  select exists(
    select 1 from public.email_logs
    where email  = new.email
      and type   = 'partner_welcome'
      and status in ('pending', 'sent')
  ) into _already_sent;

  if _already_sent then
    return new;
  end if;

  _payload := jsonb_build_object(
    'type', 'partner_welcome',
    'data', jsonb_build_object(
      'partnerName',  coalesce(new.full_name, new.email),
      'businessName', coalesce(new.full_name, new.email),
      'email',        new.email,
      'loginUrl',     _frontend_url || '/prijava'
    )
  );

  insert into public.email_logs (type, email, status, metadata)
  values (
    'partner_welcome',
    new.email,
    'pending',
    jsonb_build_object('profile_id', new.id, 'triggered_at', now())
  );

  perform net.http_post(
    url     := _function_url,
    body    := _payload,
    headers := '{"Content-Type": "application/json"}'::jsonb
  );

  return new;
exception
  when others then
    update public.email_logs
    set status        = 'failed',
        error_message = sqlerrm
    where email  = new.email
      and type   = 'partner_welcome'
      and status = 'pending'
      and created_at > now() - interval '5 seconds';
    return new;
end;
$$;

drop trigger if exists trigger_partner_welcome_email on public.profiles;
create trigger trigger_partner_welcome_email
  after insert on public.profiles
  for each row
  when (new.role = 'obrtnik')
  execute function public.send_partner_welcome_email();

revoke execute on function public.send_partner_welcome_email() from public;
grant  execute on function public.send_partner_welcome_email() to service_role;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where tablename  = 'email_logs'
      and policyname = 'admin_read_email_logs'
  ) then
    execute $pol$
      create policy "admin_read_email_logs"
      on public.email_logs
      for select
      to authenticated
      using (
        exists (
          select 1 from public.profiles
          where id   = auth.uid()
            and role = 'admin'
        )
      )
    $pol$;
  end if;
end $$;;
