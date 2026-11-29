-- Calendar sync: a user's plans pushed into a "Potluck" calendar in their Google account, kept
-- right when a plan changes, is called off, or their RSVP or membership changes. Apple, Outlook
-- and the rest keep using the .ics feed. Flag app_config.google_calendar_sync (off by default).
--
--   calendar_connections   reused from the busy-time import (flag calendar_import, still off).
--                          New: status ('reconnect' when the provider refused our refresh
--                          token), calendar_id (the remote calendar we made), a dirty counter
--                          (sync_version bumped by triggers, synced_version set by a finished
--                          run to the version it claimed), a lease and a backoff. Only the
--                          refresh token is kept, in Vault (calendar_refresh:<connection id>).
--                          Clients now read status too, and can no longer delete the row:
--                          disconnecting goes through the calendar-connect function so the
--                          remote calendar is removed and the token revoked.
--   calendar_sync_items    what the last runs pushed, per connection and plan, with a content
--                          hash. No foreign key to events: a deleted plan still needs its remote id.
--   calendar_oauth_states  one pending connect (sha256 of the OAuth state, PKCE verifier), 10
--                          minutes, single use.
--
-- public.calendar_events_for is the one candidate query for both the feed and Google sync; the
-- rule over its rows (declined out, maybe tentative) lives in
-- supabase/functions/_shared/calendar/entries.ts. Every RPC here is service role only.
-- Cron calendar-sync calls the calendar-sync function each minute, only when something is dirty.

-- Connections -------------------------------------------------------------------------------------

alter table public.calendar_connections
  add column status text not null default 'active' check (status in ('active', 'reconnect')),
  add column calendar_id text,
  add column sync_version bigint not null default 1,
  add column synced_version bigint not null default 0,
  add column lease_until timestamptz,
  add column retry_at timestamptz,
  add column failures integer not null default 0,
  add column last_error text;

comment on column public.calendar_connections.status is 'reconnect: the provider refused the refresh token; the user has to connect again.';
comment on column public.calendar_connections.sync_version is 'Bumped by triggers on every change that can move this user''s calendar. Dirty while above synced_version.';
comment on column public.calendar_connections.refresh_token_secret_id is 'vault.secrets id (calendar_refresh:<id>); never readable by clients.';

grant select (status) on table public.calendar_connections to authenticated;
revoke delete on table public.calendar_connections from authenticated;
drop policy "calendar_connections: delete own" on public.calendar_connections;

-- What the claim and the cron look for: active, dirty connections.
create index calendar_connections_dirty_idx on public.calendar_connections (retry_at)
where status = 'active' and sync_version > synced_version;

create table public.calendar_sync_items (
  connection_id uuid not null references public.calendar_connections (id) on delete cascade,
  event_id uuid not null,
  remote_id text not null,
  content_hash text not null,
  synced_at timestamptz not null default now(),
  primary key (connection_id, event_id)
);

comment on table public.calendar_sync_items is 'What calendar sync last pushed per connection and plan. Service role only.';

alter table public.calendar_sync_items enable row level security;
revoke all on table public.calendar_sync_items from anon, authenticated;
grant all on table public.calendar_sync_items to service_role;

create table public.calendar_oauth_states (
  state_hash text primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  provider text not null check (provider in ('google')),
  code_verifier text not null,
  created_at timestamptz not null default now()
);

comment on table public.calendar_oauth_states is 'Pending calendar connects: sha256 hex of the OAuth state and the PKCE verifier. Service role only.';

create index calendar_oauth_states_user_id_idx on public.calendar_oauth_states (user_id);

alter table public.calendar_oauth_states enable row level security;
revoke all on table public.calendar_oauth_states from anon, authenticated;
grant all on table public.calendar_oauth_states to service_role;

insert into public.app_config (key, value) values ('google_calendar_sync', 'false')
on conflict (key) do nothing;

-- Candidates ---------------------------------------------------------------------------------------

-- Plans that can go in target's calendar: locked in (or done, or called off) in a group target is
-- in now, not deleted, starting at or after since. rsvp is target's own answer, or null.
create or replace function public.calendar_events_for(target uuid, since timestamptz)
returns table (
  id uuid,
  title text,
  description text,
  location text,
  starts_at timestamptz,
  ends_at timestamptz,
  duration_minutes integer,
  timezone text,
  status public.event_status,
  updated_at timestamptz,
  group_name text,
  rsvp public.rsvp_status
)
language sql
stable
security definer
set search_path = ''
as $$
  select e.id, e.title, e.description, e.location, e.starts_at, e.ends_at, e.duration_minutes,
         e.timezone, e.status, e.updated_at, g.name, r.status
  from public.group_members m
  join public.groups g on g.id = m.group_id and g.deleted_at is null
  join public.events e on e.group_id = m.group_id
  left join public.event_rsvps r on r.event_id = e.id and r.user_id = target
  where m.user_id = target
    and e.status in ('scheduled', 'done', 'cancelled')
    and e.starts_at is not null
    and e.starts_at >= since
  order by e.starts_at, e.id;
$$;

revoke execute on function public.calendar_events_for(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.calendar_events_for(uuid, timestamptz) to service_role;

-- Tokens -------------------------------------------------------------------------------------------

-- Stores a fresh refresh token for target's connection, creating the connection on first connect.
-- A different account than before (another Google login) starts over: no calendar, no items.
-- The connection is active again and dirty, so the next run fills the calendar.
create or replace function public.calendar_connection_save(
  target uuid,
  provider text,
  account_email text,
  refresh_token text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  c public.calendar_connections;
  sid uuid;
begin
  if coalesce(refresh_token, '') = '' then
    raise exception using message = 'invalid_payload', detail = 'A refresh token is required', errcode = '22023';
  end if;

  insert into public.calendar_connections (user_id, provider, account_email)
  values (target, calendar_connection_save.provider, calendar_connection_save.account_email)
  on conflict (user_id, provider) do nothing;

  select * into c from public.calendar_connections cc
  where cc.user_id = target and cc.provider = calendar_connection_save.provider
  for update;

  if c.account_email is not null
     and lower(c.account_email) is distinct from lower(calendar_connection_save.account_email) then
    delete from public.calendar_sync_items i where i.connection_id = c.id;
    c.calendar_id := null;
  end if;

  -- Replace the secret rather than update it, so a dangling secret id can never strand the token.
  delete from vault.secrets s
  where s.id = c.refresh_token_secret_id or s.name = 'calendar_refresh:' || c.id;
  sid := vault.create_secret(calendar_connection_save.refresh_token, 'calendar_refresh:' || c.id);

  update public.calendar_connections cc set
    account_email = calendar_connection_save.account_email,
    refresh_token_secret_id = sid,
    calendar_id = c.calendar_id,
    status = 'active',
    failures = 0,
    retry_at = null,
    last_error = null,
    lease_until = null,
    sync_version = cc.sync_version + 1
  where cc.id = c.id;

  return c.id;
end;
$$;

revoke execute on function public.calendar_connection_save(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.calendar_connection_save(uuid, text, text, text) to service_role;

create or replace function public.calendar_refresh_token(connection uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select s.decrypted_secret
  from public.calendar_connections c
  join vault.decrypted_secrets s on s.id = c.refresh_token_secret_id
  where c.id = connection;
$$;

revoke execute on function public.calendar_refresh_token(uuid) from public, anon, authenticated;
grant execute on function public.calendar_refresh_token(uuid) to service_role;

-- A provider may hand back a new refresh token when we refresh; keep it without touching the
-- sync state (a run is in flight and holds the lease).
create or replace function public.calendar_refresh_token_save(connection uuid, refresh_token text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  sid uuid;
begin
  if coalesce(refresh_token, '') = '' then
    raise exception using message = 'invalid_payload', detail = 'A refresh token is required', errcode = '22023';
  end if;
  select c.refresh_token_secret_id into sid from public.calendar_connections c where c.id = connection for update;
  if not found then
    return;
  end if;
  delete from vault.secrets s where s.id = sid or s.name = 'calendar_refresh:' || connection;
  update public.calendar_connections c
  set refresh_token_secret_id = vault.create_secret(refresh_token, 'calendar_refresh:' || connection)
  where c.id = connection;
end;
$$;

revoke execute on function public.calendar_refresh_token_save(uuid, text) from public, anon, authenticated;
grant execute on function public.calendar_refresh_token_save(uuid, text) to service_role;

-- A disconnected (or closed) account takes its tokens with it.
create or replace function private.calendar_connections_forget_secrets()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from vault.secrets s
  where s.id in (old.refresh_token_secret_id, old.access_token_secret_id);
  return null;
end;
$$;

revoke execute on function private.calendar_connections_forget_secrets() from public, anon, authenticated;

create trigger calendar_connections_forget_secrets
after delete on public.calendar_connections
for each row execute function private.calendar_connections_forget_secrets();

-- Runs ---------------------------------------------------------------------------------------------

-- Hands out up to max_count dirty connections, each leased for 5 minutes. A run that dies leaves
-- the lease to expire; the next claim picks the connection up again.
create or replace function public.calendar_sync_claim(max_count integer default 20)
returns table (
  id uuid,
  user_id uuid,
  provider text,
  calendar_id text,
  created_at timestamptz,
  sync_version bigint,
  timezone text
)
language sql
volatile
security definer
set search_path = ''
as $$
  with picked as (
    select c.id
    from public.calendar_connections c
    join public.profiles p on p.id = c.user_id
    where c.status = 'active'
      and c.sync_version > c.synced_version
      and c.refresh_token_secret_id is not null
      and (c.lease_until is null or c.lease_until < now())
      and (c.retry_at is null or c.retry_at <= now())
      and p.deleted_at is null
    order by c.last_synced_at nulls first, c.id
    limit greatest(1, least(max_count, 100))
    for update of c skip locked
  )
  update public.calendar_connections c
  set lease_until = now() + interval '5 minutes'
  from picked, public.profiles p
  where c.id = picked.id and p.id = c.user_id
  returning c.id, c.user_id, c.provider, c.calendar_id, c.created_at, c.sync_version, p.timezone;
$$;

revoke execute on function public.calendar_sync_claim(integer) from public, anon, authenticated;
grant execute on function public.calendar_sync_claim(integer) to service_role;

-- Ends a run. ok: everything up to the claimed version is in the calendar. retry: back off,
-- 1 minute doubling up to 6 hours. reconnect: the provider refused our token; stop until the user
-- connects again (calendar_connection_save makes it active).
create or replace function public.calendar_sync_finish(
  connection uuid,
  version bigint,
  remote_calendar text,
  outcome text,
  error_code text default null
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if outcome is null or outcome not in ('ok', 'retry', 'reconnect') then
    raise exception using message = 'invalid_payload', detail = 'Outcome must be ok, retry or reconnect', errcode = '22023';
  end if;

  if outcome = 'ok' then
    update public.calendar_connections c set
      synced_version = greatest(c.synced_version, least(version, c.sync_version)),
      last_synced_at = now(),
      calendar_id = remote_calendar,
      failures = 0,
      retry_at = null,
      last_error = null,
      lease_until = null
    where c.id = connection;
  elsif outcome = 'retry' then
    update public.calendar_connections c set
      failures = c.failures + 1,
      retry_at = now() + least(interval '1 minute' * power(2, least(c.failures, 10)), interval '6 hours'),
      last_error = error_code,
      calendar_id = coalesce(remote_calendar, c.calendar_id),
      lease_until = null
    where c.id = connection;
  else
    update public.calendar_connections c set
      status = 'reconnect',
      last_error = error_code,
      lease_until = null
    where c.id = connection;
  end if;
end;
$$;

revoke execute on function public.calendar_sync_finish(uuid, bigint, text, text, text) from public, anon, authenticated;
grant execute on function public.calendar_sync_finish(uuid, bigint, text, text, text) to service_role;

-- Dirty tracking -----------------------------------------------------------------------------------

create or replace function private.calendar_mark(uids uuid[])
returns void
language sql
security definer
set search_path = ''
as $$
  update public.calendar_connections c set sync_version = c.sync_version + 1
  where c.user_id = any (uids);
$$;

revoke execute on function private.calendar_mark(uuid[]) from public, anon, authenticated;

create or replace function private.events_calendar_mark()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  gids uuid[];
begin
  gids := case tg_op
    when 'INSERT' then array[new.group_id]
    when 'DELETE' then array[old.group_id]
    else array[old.group_id, new.group_id]
  end;
  perform private.calendar_mark(array(
    select distinct m.user_id from public.group_members m where m.group_id = any (gids)
  ));
  return null;
end;
$$;

revoke execute on function private.events_calendar_mark() from public, anon, authenticated;

create trigger events_calendar_mark
after insert or delete on public.events
for each row execute function private.events_calendar_mark();

-- Only the fields a calendar shows (duration_minutes is the end when ends_at is null).
create trigger events_calendar_mark_update
after update on public.events
for each row
when (
  old.title is distinct from new.title
  or old.description is distinct from new.description
  or old.location is distinct from new.location
  or old.starts_at is distinct from new.starts_at
  or old.ends_at is distinct from new.ends_at
  or old.duration_minutes is distinct from new.duration_minutes
  or old.status is distinct from new.status
  or old.timezone is distinct from new.timezone
  or old.group_id is distinct from new.group_id
)
execute function private.events_calendar_mark();

create or replace function private.user_calendar_mark()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.calendar_mark(array[case when tg_op = 'DELETE' then old.user_id else new.user_id end]);
  return null;
end;
$$;

revoke execute on function private.user_calendar_mark() from public, anon, authenticated;

create trigger event_rsvps_calendar_mark
after insert or delete on public.event_rsvps
for each row execute function private.user_calendar_mark();

create trigger event_rsvps_calendar_mark_update
after update on public.event_rsvps
for each row
when (old.status is distinct from new.status or old.user_id is distinct from new.user_id)
execute function private.user_calendar_mark();

create trigger group_members_calendar_mark
after insert or delete on public.group_members
for each row execute function private.user_calendar_mark();

create or replace function private.groups_calendar_mark()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.calendar_mark(array(
    select m.user_id from public.group_members m where m.group_id = new.id
  ));
  return null;
end;
$$;

revoke execute on function private.groups_calendar_mark() from public, anon, authenticated;

create trigger groups_calendar_mark
after update of name, deleted_at on public.groups
for each row
when (old.name is distinct from new.name or old.deleted_at is distinct from new.deleted_at)
execute function private.groups_calendar_mark();

-- Cron ---------------------------------------------------------------------------------------------

-- Wakes calendar-sync only when the flag is on and some connection is waiting, so an idle minute
-- is one indexed query and no HTTP call.
create or replace function private.request_calendar_sync()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not coalesce(
    (select c.value = 'true'::jsonb from public.app_config c where c.key = 'google_calendar_sync'),
    false
  ) then
    return;
  end if;
  if exists (
    select 1
    from public.calendar_connections c
    join public.profiles p on p.id = c.user_id and p.deleted_at is null
    where c.status = 'active'
      and c.sync_version > c.synced_version
      and c.refresh_token_secret_id is not null
      and (c.lease_until is null or c.lease_until < now())
      and (c.retry_at is null or c.retry_at <= now())
  ) then
    perform private.invoke_edge_function('calendar-sync');
  end if;
end;
$$;

revoke execute on function private.request_calendar_sync() from public, anon, authenticated;

select cron.schedule('calendar-sync', '* * * * *', $$select private.request_calendar_sync()$$);
