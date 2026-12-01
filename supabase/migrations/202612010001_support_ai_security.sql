-- Apply only after review against the Lithium project. This migration performs no plan/HWID changes.
begin;

create table public.support_ai_log (
  id bigint generated always as identity primary key,
  ticket_id text not null check (ticket_id ~ '^[A-Za-z0-9_-]{1,80}$'),
  discord_id text not null check (discord_id ~ '^[0-9]{17,20}$'),
  kind text not null check (kind in ('prompt','tool','filter','reply')),
  data jsonb not null,
  created_at timestamptz not null default now(),
  check (octet_length(data::text) <= 131072)
);
create index support_ai_log_ticket_created on public.support_ai_log(ticket_id, created_at);
alter table public.support_ai_log enable row level security;
revoke all on table public.support_ai_log from public, anon, authenticated;
grant select, insert on table public.support_ai_log to service_role;
grant usage, select on sequence public.support_ai_log_id_seq to service_role;

create table public.support_upload_tickets (
  ticket_id text primary key check (ticket_id ~ '^[A-Za-z0-9_-]{1,80}$'),
  closed_at timestamptz
);
alter table public.support_upload_tickets enable row level security;
revoke all on table public.support_upload_tickets from public, anon, authenticated;
grant select, insert, update on table public.support_upload_tickets to service_role;

create table public.support_uploads (
  path text primary key,
  ticket_id text not null references public.support_upload_tickets(ticket_id),
  sha256 text not null check (sha256 ~ '^[a-f0-9]{64}$'),
  mime text not null check (mime in ('image/png','image/jpeg','image/webp','image/gif','text/plain')),
  size_bytes integer not null check (size_bytes > 0 and size_bytes <= 8388608),
  created_at timestamptz not null default now(),
  closed_at timestamptz,
  check (path ~ '^[A-Za-z0-9_-]{1,80}/[a-f0-9]{64}\.(png|jpg|webp|gif|txt)$'),
  check (split_part(path, '/', 1) = ticket_id)
);
create index support_uploads_retention on public.support_uploads(closed_at) where closed_at is not null;
alter table public.support_uploads enable row level security;
revoke all on table public.support_uploads from public, anon, authenticated;
grant select, insert, update, delete on table public.support_uploads to service_role;

-- Serialise upload metadata creation with closure. An upload finishing after close is still purged.
create function public.support_upload_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare closed timestamptz;
begin
  insert into public.support_upload_tickets(ticket_id) values (new.ticket_id) on conflict do nothing;
  select closed_at into closed from public.support_upload_tickets where ticket_id = new.ticket_id for share;
  if closed is not null then raise exception 'Ticket uploads closed'; end if;
  return new;
end;
$$;
revoke all on function public.support_upload_guard() from public, anon, authenticated;
create trigger support_upload_guard before insert on public.support_uploads for each row execute function public.support_upload_guard();

insert into storage.buckets(id, name, public, file_size_limit, allowed_mime_types)
values ('ticket-uploads','ticket-uploads',false,8388608,array['image/png','image/jpeg','image/webp','image/gif','text/plain'])
on conflict (id) do update set public=false, file_size_limit=8388608, allowed_mime_types=excluded.allowed_mime_types;
-- Restrictive policies protect this bucket even if another bucket has broad permissive policies.
create policy support_uploads_no_public_access on storage.objects as restrictive
for all to public
using (bucket_id <> 'ticket-uploads') with check (bucket_id <> 'ticket-uploads');
create policy support_uploads_bucket_private on storage.buckets as restrictive
for all to public
using (id <> 'ticket-uploads') with check (id <> 'ticket-uploads');
-- Service-role bypasses RLS; no anon/authenticated policy grants access to this bucket.

create table public.support_ai_daily_usage (
  discord_id text not null check (discord_id ~ '^[0-9]{17,20}$'),
  usage_day date not null,
  replies integer not null default 0 check (replies between 0 and 30),
  primary key (discord_id, usage_day)
);
alter table public.support_ai_daily_usage enable row level security;
revoke all on table public.support_ai_daily_usage from public, anon, authenticated;
grant select, insert, update on table public.support_ai_daily_usage to service_role;

create function public.reserve_support_ai_reply(p_discord text, p_ticket text, p_limit integer default 30)
returns table(allowed boolean) language plpgsql security definer set search_path = '' as $$
declare
  current_count integer;
  today date := (now() at time zone 'UTC')::date;
begin
  if p_discord !~ '^[0-9]{17,20}$' or p_ticket !~ '^[A-Za-z0-9_-]{1,80}$' or p_limit is null or p_limit < 1 or p_limit > 30 then
    raise exception 'Invalid support quota request';
  end if;
  insert into public.support_ai_daily_usage(discord_id,usage_day,replies) values (p_discord,today,0) on conflict do nothing;
  update public.support_ai_daily_usage set replies = replies + 1
    where discord_id=p_discord and usage_day=today and replies < p_limit
    returning replies into current_count;
  return query select current_count is not null;
end;
$$;
revoke all on function public.reserve_support_ai_reply(text,text,integer) from public, anon, authenticated;
grant execute on function public.reserve_support_ai_reply(text,text,integer) to service_role;
commit;
