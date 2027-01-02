-- Savings goals: a group saves up together for a plan, or for anything else (ADR 24).
--
-- A tracker only. Progress is self-reported, nothing here is read by balances, debts, settle up,
-- totals or insights, and no expense or payment ever comes out of it.
--
-- Hidden numbers stay hidden because clients cannot read them at all: savings_goal_people has no
-- client grants, and every read (the screens, the backup) goes through
-- private.savings_goal_rows, the one place that decides what a viewer may see.
--
-- 1. Tables: savings_goals (settings, and the row Realtime announces) and savings_goal_people
--    (shares and what each person says they have).
-- 2. Reading: private.savings_goal_rows, public.group_savings_goals.
-- 3. Writing: create_savings_goal, update_savings_goal, set_savings_progress, delete_savings_goal.
-- 4. Keeping up: people who leave or close their account take their number with them, and a plan's
--    goal is renamed with the plan, and its news stops pointing at a plan that was deleted.
-- 5. Redefined (bodies from schema/current.sql, as noted above each): private.claim_request,
--    private.finish_request (a third kind), private.export_group (savings_goals in the backup).

-- 1. Tables ------------------------------------------------------------------

create table public.savings_goals (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups (id) on delete cascade,
  -- Deleting a plan keeps the goal, which then belongs to the group alone.
  event_id uuid unique references public.events (id) on delete set null,
  -- Typed for a goal of its own (60 characters at most), the plan's title for a plan's goal.
  name text not null check (char_length(btrim(name)) between 1 and 120),
  tracks text not null check (tracks in ('amount', 'percent')),
  currency char(3) check (currency ~ '^[A-Z]{3}$'),
  target_cents bigint check (target_cents > 0 and target_cents <= 100000000000),
  split text not null default 'equal' check (split in ('equal', 'exact')),
  due_on date,
  people_open boolean not null default true,
  total_open boolean not null default true,
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((tracks = 'amount') = (target_cents is not null)),
  check ((tracks = 'amount') = (currency is not null))
);
create index savings_goals_group_id_idx on public.savings_goals (group_id);
create index savings_goals_created_by_idx on public.savings_goals (created_by);

comment on table public.savings_goals is
  'Savings goals of a group, at most one per plan (ADR 24). Written only by the savings RPCs; read through group_savings_goals.';
comment on column public.savings_goals.people_open is
  'Everyone in the group sees each person''s progress; otherwise only organizers do.';
comment on column public.savings_goals.total_open is
  'Everyone in the group sees the overall progress; otherwise only organizers do.';
comment on column public.savings_goals.updated_at is
  'Moves on a settings change, and on new progress only while the group may see some of it, so Realtime never hints at numbers that are hidden.';

create table public.savings_goal_people (
  goal_id uuid not null references public.savings_goals (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  -- Their part of the target; null when the goal tracks percent only.
  share_cents bigint check (share_cents >= 0),
  -- What they say they have: minor units of the goal's currency, or 0 to 100.
  saved bigint not null default 0 check (saved >= 0 and saved <= 100000000000),
  primary key (goal_id, user_id)
);
create index savings_goal_people_user_id_idx on public.savings_goal_people (user_id);

comment on table public.savings_goal_people is
  'Shares and self-reported progress of a savings goal. No client grants: read through group_savings_goals, which leaves out what the viewer may not see.';

revoke all on public.savings_goals, public.savings_goal_people from anon, authenticated;
-- Only enough for Realtime to say "something changed".
grant select (id, group_id, updated_at) on public.savings_goals to authenticated;
grant all on public.savings_goals, public.savings_goal_people to service_role;

alter table public.savings_goals enable row level security;
alter table public.savings_goal_people enable row level security;

create policy "savings_goals: members read" on public.savings_goals
  for select to authenticated
  using (group_id = any (array(select private.my_group_ids())));

create policy "savings_goals: two-step sign in done" on public.savings_goals
  as restrictive for select to authenticated
  using ((select private.mfa_satisfied()));

alter publication supabase_realtime add table public.savings_goals;

-- 2. Reading -----------------------------------------------------------------

-- The group's owner and admins, plus whoever made the goal while they are a member.
create function private.savings_organizers(goal public.savings_goals)
returns uuid[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(array_agg(m.user_id order by m.joined_at, m.user_id), '{}')
  from public.group_members m
  join public.profiles p on p.id = m.user_id and p.deleted_at is null
  where m.group_id = goal.group_id
    and (m.role in ('owner', 'admin') or m.user_id = goal.created_by);
$$;

-- Every goal of a group as `viewer` may see it. The only reader of savings_goal_people:
--   saved              the overall number (a sum, or the average percent rounded down); null when
--                      only organizers see it and the viewer is not one
--   uncovered_cents    organizers only: the part of the target nobody has a share of anymore
--   people[].saved     null when it is someone else's and only organizers see those
--   people[].share_cents  left out together with saved
create function private.savings_goal_rows(gid uuid, viewer uuid)
returns table (
  id uuid,
  event_id uuid,
  name text,
  tracks text,
  currency text,
  target_cents bigint,
  split text,
  due_on date,
  people_open boolean,
  total_open boolean,
  created_at timestamptz,
  is_organizer boolean,
  organizers uuid[],
  saved bigint,
  uncovered_cents bigint,
  people jsonb
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    g.id,
    g.event_id,
    g.name,
    g.tracks,
    g.currency::text,
    g.target_cents,
    g.split,
    -- A plan's goal counts down to the plan, once it has a time: a poll's days are only options.
    case
      when ev.id is null then g.due_on
      when ev.status <> 'cancelled' then (ev.starts_at at time zone ev.timezone)::date
    end,
    g.people_open,
    g.total_open,
    g.created_at,
    me.organizer,
    o.ids,
    case when me.organizer or g.total_open then t.saved end,
    case when me.organizer and g.tracks = 'amount' then greatest(g.target_cents - t.shares, 0) end,
    t.people
  from public.savings_goals g
  left join public.events ev on ev.id = g.event_id
  cross join lateral (select private.savings_organizers(g) as ids) o
  cross join lateral (select viewer = any (o.ids) as organizer) me
  cross join lateral (
    select
      case g.tracks
        when 'amount' then coalesce(sum(p.saved), 0)
        else coalesce(div(sum(p.saved), count(*)), 0)
      end::bigint as saved,
      coalesce(sum(p.share_cents), 0)::bigint as shares,
      coalesce(jsonb_agg(
        jsonb_build_object(
          'user_id', p.user_id,
          'share_cents', case when v.visible then p.share_cents end,
          'saved', case when v.visible then p.saved end
        ) order by p.user_id
      ), '[]'::jsonb) as people
    from public.savings_goal_people p
    cross join lateral (select me.organizer or g.people_open or p.user_id = viewer as visible) v
    where p.goal_id = g.id
  ) t
  where g.group_id = gid;
$$;

create function public.group_savings_goals(group_id uuid)
returns table (
  id uuid,
  event_id uuid,
  name text,
  tracks text,
  currency text,
  target_cents bigint,
  split text,
  due_on date,
  people_open boolean,
  total_open boolean,
  created_at timestamptz,
  is_organizer boolean,
  organizers uuid[],
  saved bigint,
  uncovered_cents bigint,
  people jsonb
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  perform private.require_member(group_savings_goals.group_id);
  return query
    select r.*
    from private.savings_goal_rows(group_savings_goals.group_id, auth.uid()) r
    order by r.created_at desc, r.id;
end;
$$;
revoke execute on function public.group_savings_goals(uuid) from public, anon;
grant execute on function public.group_savings_goals(uuid) to authenticated, service_role;

comment on function public.group_savings_goals(uuid) is
  'The savings goals of a group, with every number the caller may not see left out (null).';

-- 3. Writing -----------------------------------------------------------------

-- Body as in 20261114193218_request_keys.sql plus the savings_goal kind.
alter table private.request_keys
  add column savings_goal_id uuid references public.savings_goals (id) on delete cascade;
create index request_keys_savings_goal_id_idx on private.request_keys (savings_goal_id);
alter table private.request_keys drop constraint request_keys_kind_check;
alter table private.request_keys
  add constraint request_keys_kind_check check (kind in ('expense', 'payment', 'savings_goal'));

create or replace function private.claim_request(kind text, rid uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid;
  saved uuid;
begin
  if rid is null then
    return null;
  end if;
  uid := private.require_user();
  insert into private.request_keys (user_id, kind, request_id)
  values (uid, claim_request.kind, rid)
  on conflict do nothing;
  if found then
    return null;
  end if;
  select coalesce(r.expense_id, r.settlement_id, r.savings_goal_id) into saved
  from private.request_keys r
  where r.user_id = uid and r.kind = claim_request.kind and r.request_id = rid;
  return saved;
end;
$$;

-- Body as in 20261114193218_request_keys.sql plus the savings_goal kind.
create or replace function private.finish_request(kind text, rid uuid, row_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if rid is null then
    return;
  end if;
  update private.request_keys r
  set expense_id = case when finish_request.kind = 'expense' then row_id end,
      settlement_id = case when finish_request.kind = 'payment' then row_id end,
      savings_goal_id = case when finish_request.kind = 'savings_goal' then row_id end
  where r.user_id = (select auth.uid()) and r.kind = finish_request.kind and r.request_id = rid;
end;
$$;

-- The settings a client may send, checked. Create and update share it; each ignores the keys it
-- does not take. A setting that was left out is null here: create fills in its default, update
-- keeps what the goal has, so an incomplete payload never opens up a hidden goal.
create function private.savings_settings(payload jsonb)
returns table (
  name text,
  target_cents bigint,
  split text,
  due_on date,
  people_open boolean,
  total_open boolean
)
language plpgsql
stable
set search_path = ''
as $$
#variable_conflict use_column
begin
  if payload is null or jsonb_typeof(payload) <> 'object' then
    raise exception using message = 'invalid_savings_goal', detail = 'The goal is not valid', errcode = '22023';
  end if;
  begin
    name := nullif(btrim(payload ->> 'name'), '');
    target_cents := (payload ->> 'target_cents')::bigint;
    split := payload ->> 'split';
    due_on := (payload ->> 'due_on')::date;
    people_open := (payload ->> 'people_open')::boolean;
    total_open := (payload ->> 'total_open')::boolean;
  exception
    when data_exception then
      raise exception using message = 'invalid_savings_goal', detail = 'The goal is not valid', errcode = '22023';
  end;
  if split not in ('equal', 'exact') then
    raise exception using message = 'invalid_savings_goal', detail = 'The goal is not valid', errcode = '22023';
  end if;
  return next;
end;
$$;

-- What someone typed for a new name or day. Called only when it is new: a goal whose day has passed,
-- or whose long name came from a deleted plan, stays editable.
create function private.check_savings_name(name text)
returns void
language plpgsql
immutable
set search_path = ''
as $$
begin
  if char_length(name) > 60 then
    raise exception using message = 'savings_name_too_long', detail = 'Goal names have at most 60 characters', errcode = '22023';
  end if;
end;
$$;

create function private.check_savings_day(due_on date)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  today date := private.local_today(auth.uid());
begin
  if due_on < today then
    raise exception using message = 'savings_day_passed', detail = 'That day has already passed', errcode = '22023';
  end if;
  -- Also 'infinity', and a year with a digit too many.
  if due_on > today + interval '10 years' then
    raise exception using message = 'savings_day_too_far', detail = 'That day is more than 10 years away', errcode = '22023';
  end if;
end;
$$;

-- Writes who is in the goal and what each one's share is. Numbers people entered stay with them;
-- someone taken out of the goal loses theirs. Returns whoever lost one.
create function private.save_savings_people(goal public.savings_goals, people jsonb)
returns uuid[]
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  uids uuid[];
  shares bigint[];
  lost uuid[];
begin
  -- Percent goals have no shares, so an even split of nothing checks the list the same way.
  select array_agg(s.user_id), array_agg(case when goal.tracks = 'amount' then s.share_cents end)
    into uids, shares
  from private.compute_splits(
    coalesce(goal.target_cents, 0),
    (case when goal.tracks = 'amount' then goal.split else 'equal' end)::public.split_type,
    people
  ) s;

  if exists (
    select 1 from unnest(uids) as u (id)
    where not exists (
      select 1 from public.group_members m
      join public.profiles p on p.id = m.user_id and p.deleted_at is null
      where m.group_id = goal.group_id and m.user_id = u.id
    )
  ) then
    raise exception using
      message = 'savings_person_not_in_group',
      detail = 'Someone in this goal is not in the group',
      errcode = '23514';
  end if;

  -- A share of nothing would be done before it starts.
  if 1 > any (shares) then
    raise exception using
      message = 'savings_share_missing',
      detail = 'Everyone in the goal needs a share',
      errcode = '22023';
  end if;

  with gone as (
    delete from public.savings_goal_people p
    where p.goal_id = goal.id and p.user_id <> all (uids)
    returning p.user_id, p.saved
  )
  select coalesce(array_agg(g.user_id) filter (where g.saved > 0), '{}') into lost from gone g;
  insert into public.savings_goal_people (goal_id, user_id, share_cents)
  select goal.id, x.u, x.s from unnest(uids, shares) as x (u, s)
  on conflict (goal_id, user_id) do update set share_cents = excluded.share_cents;
  return lost;
end;
$$;

-- Locks a goal for a change by the caller, who must be a member of its open group.
-- Group row first, as everywhere (docs/architecture.md, lock order): nobody leaves while the
-- people of a goal are being written.
create function private.lock_savings_goal(goal_id uuid)
returns public.savings_goals
language plpgsql
security definer
set search_path = ''
as $$
declare
  goal public.savings_goals;
begin
  perform 1 from public.groups g
  where g.id = (select s.group_id from public.savings_goals s where s.id = lock_savings_goal.goal_id)
  for share;
  select * into goal from public.savings_goals s
  where s.id = lock_savings_goal.goal_id
  for no key update;
  if goal.id is null then
    perform private.require_user();
    raise exception using message = 'savings_goal_not_found', detail = 'That goal is gone', errcode = 'PT404';
  end if;
  perform private.require_member(goal.group_id);
  perform private.require_group_open(goal.group_id);
  return goal;
end;
$$;

-- As lock_savings_goal, for organizers only.
create function private.lock_managed_savings_goal(goal_id uuid)
returns public.savings_goals
language plpgsql
security definer
set search_path = ''
as $$
declare
  goal public.savings_goals := private.lock_savings_goal(goal_id);
begin
  if not auth.uid() = any (private.savings_organizers(goal)) then
    raise exception using message = 'not_allowed', detail = 'Only organizers can change this goal', errcode = '42501';
  end if;
  return goal;
end;
$$;

-- payload: group_id, event_id?, name? (a plan's goal goes by the plan's title), tracks
-- ('amount' | 'percent'), currency and target_cents (amounts), split ('equal' | 'exact'), people
-- [{user_id, share_cents?}], due_on? (without a plan; a plan brings its own day), people_open?,
-- total_open?, request_id?.
create function public.create_savings_goal(payload jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  uid uuid := private.require_user();
  gid uuid := private.try_uuid(payload ->> 'group_id');
  eid uuid := private.try_uuid(payload ->> 'event_id');
  rid uuid := private.try_uuid(payload ->> 'request_id');
  settings record;
  plan public.events;
  goal public.savings_goals;
begin
  perform 1 from public.groups g where g.id = gid for share;
  perform private.require_member(gid);
  perform private.require_group_open(gid);

  goal.id := private.claim_request('savings_goal', rid);
  if goal.id is not null then
    return goal.id;
  end if;

  if exists (select 1 from public.groups g where g.id = gid and g.is_direct) then
    raise exception using message = 'savings_needs_group', detail = 'One-on-one tabs have no savings goals', errcode = '23514';
  end if;

  select * into settings from private.savings_settings(payload);
  if payload ->> 'event_id' is not null then
    select * into plan from public.events e where e.id = eid and e.group_id = gid for share;
    if plan.id is null then
      raise exception using message = 'event_not_in_group', detail = 'That plan is not in this group', errcode = '23514';
    end if;
    if plan.status in ('cancelled', 'done') then
      raise exception using message = 'savings_plan_closed', detail = 'This plan is over or was called off', errcode = '23514';
    end if;
  end if;

  goal.tracks := payload ->> 'tracks';
  if goal.tracks is null or goal.tracks not in ('amount', 'percent') then
    raise exception using message = 'invalid_savings_goal', detail = 'Pick how the goal is tracked', errcode = '22023';
  end if;
  goal.name := coalesce(btrim(plan.title), settings.name);
  if plan.id is null then
    perform private.check_savings_name(settings.name);
    perform private.check_savings_day(settings.due_on);
  end if;
  if goal.name is null then
    raise exception using message = 'savings_name_required', detail = 'Give the goal a name', errcode = '22023';
  end if;
  if goal.tracks = 'amount' then
    if coalesce(payload ->> 'currency', '') !~ '^[A-Z]{3}$' then
      raise exception using message = 'invalid_currency', detail = 'Pick a currency', errcode = '22023';
    end if;
    goal.currency := payload ->> 'currency';
    goal.target_cents := private.savings_target(settings.target_cents);
  end if;

  begin
    insert into public.savings_goals (
      group_id, event_id, name, tracks, currency, target_cents, split, due_on,
      people_open, total_open, created_by
    ) values (
      gid, plan.id, goal.name, goal.tracks, goal.currency, goal.target_cents, coalesce(settings.split, 'equal'),
      case when plan.id is null then settings.due_on end,
      coalesce(settings.people_open, true), coalesce(settings.total_open, true), uid
    )
    returning * into goal;
  exception
    when unique_violation then
      raise exception using message = 'savings_goal_exists', detail = 'This plan already has a goal', errcode = '23514';
  end;
  perform private.save_savings_people(goal, payload -> 'people');
  perform private.finish_request('savings_goal', rid, goal.id);

  perform private.log_activity(gid, uid, 'savings.created', goal.id,
    jsonb_build_object('name', goal.name, 'event_id', goal.event_id));
  perform private.notify(
    array(select p.user_id from public.savings_goal_people p where p.goal_id = goal.id),
    'savings.created',
    jsonb_build_object('goal_id', goal.id, 'group_id', gid, 'event_id', goal.event_id,
      'name', goal.name, 'tracks', goal.tracks),
    uid
  );
  return goal.id;
end;
$$;

create function private.savings_target(cents bigint)
returns bigint
language plpgsql
immutable
set search_path = ''
as $$
begin
  if cents is null or cents <= 0 or cents > 100000000000 then
    raise exception using message = 'savings_target_required', detail = 'Enter how much you are saving up', errcode = '22023';
  end if;
  return cents;
end;
$$;

-- What an organizer may change: name, target_cents, split, people, due_on, people_open,
-- total_open. A goal is saved with its target and people; any other setting left out stays as it is.
-- How it is tracked and the currency stay: numbers people entered would change meaning under them.
--
-- Opening up progress that was for organizers only shows the group numbers people entered under
-- a stricter promise. Once anyone else has entered one, that takes confirm_reveal = true, and
-- everyone in the goal is told.
create function public.update_savings_goal(goal_id uuid, payload jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  goal public.savings_goals := private.lock_managed_savings_goal(goal_id);
  settings record;
  was_people boolean := goal.people_open;
  was_total boolean := goal.total_open;
  lost uuid[];
  facts jsonb;
begin
  select * into settings from private.savings_settings(payload);
  if goal.tracks = 'amount' then
    goal.target_cents := private.savings_target(settings.target_cents);
  end if;
  if goal.event_id is null then
    if settings.name is not null and settings.name <> goal.name then
      perform private.check_savings_name(settings.name);
      goal.name := settings.name;
    end if;
    if payload ? 'due_on' and settings.due_on is distinct from goal.due_on then
      perform private.check_savings_day(settings.due_on);
      goal.due_on := settings.due_on;
    end if;
  end if;

  update public.savings_goals g
  set name = goal.name,
      target_cents = goal.target_cents,
      split = coalesce(settings.split, g.split),
      due_on = goal.due_on,
      people_open = coalesce(settings.people_open, g.people_open),
      total_open = coalesce(settings.total_open, g.total_open),
      updated_at = clock_timestamp()
  where g.id = goal.id
  returning * into goal;
  lost := private.save_savings_people(goal, payload -> 'people');
  facts := jsonb_build_object('name', goal.name, 'event_id', goal.event_id);

  -- Their number went with them, so they hear about it. Someone who had entered none lost nothing.
  perform private.notify(
    lost,
    'savings.removed',
    facts || jsonb_build_object('goal_id', goal.id, 'group_id', goal.group_id),
    auth.uid()
  );

  if goal.people_open = was_people and goal.total_open = was_total then
    return;
  end if;

  facts := facts || jsonb_build_object(
    'people_open', goal.people_open, 'total_open', goal.total_open
  );
  perform private.log_activity(goal.group_id, auth.uid(), 'savings.visibility_changed', goal.id, facts);

  if (goal.people_open and not was_people) or (goal.total_open and not was_total) then
    if (payload ->> 'confirm_reveal') is distinct from 'true' and exists (
      select 1 from public.savings_goal_people p
      join public.profiles x on x.id = p.user_id and not x.is_placeholder
      where p.goal_id = goal.id and p.user_id <> auth.uid() and p.saved > 0
    ) then
      raise exception using
        message = 'savings_reveal_unconfirmed',
        detail = 'People entered numbers when fewer people could see them',
        errcode = '23514';
    end if;
    perform private.notify(
      array(select p.user_id from public.savings_goal_people p where p.goal_id = goal.id),
      'savings.visibility_changed',
      facts || jsonb_build_object('goal_id', goal.id, 'group_id', goal.group_id),
      auth.uid()
    );
  end if;
end;
$$;

-- Sets how far someone is: minor units, or 0 to 100. Yours; an organizer may also set it for
-- someone who is not on Potluck yet. `people_open` and `total_open` are what the person was told
-- when they typed it: if the goal has been opened up since, the number is refused until they
-- have seen who would read it.
create function public.set_savings_progress(
  goal_id uuid,
  saved bigint,
  people_open boolean,
  total_open boolean,
  user_id uuid default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  goal public.savings_goals := private.lock_savings_goal(goal_id);
  who uuid := coalesce(set_savings_progress.user_id, auth.uid());
begin
  if who <> auth.uid() and not (
    auth.uid() = any (private.savings_organizers(goal))
    and exists (select 1 from public.profiles p where p.id = who and p.is_placeholder)
  ) then
    raise exception using message = 'not_allowed', detail = 'Everyone updates their own progress', errcode = '42501';
  end if;
  if set_savings_progress.saved is null or set_savings_progress.saved < 0
     or set_savings_progress.saved > (case goal.tracks when 'amount' then 100000000000 else 100 end) then
    raise exception using message = 'invalid_savings_progress', detail = 'That number does not work here', errcode = '22023';
  end if;
  if (goal.people_open and set_savings_progress.people_open is distinct from true)
     or (goal.total_open and set_savings_progress.total_open is distinct from true) then
    raise exception using
      message = 'savings_visibility_changed',
      detail = 'More people can see progress now',
      errcode = '23514';
  end if;

  update public.savings_goal_people p
  set saved = set_savings_progress.saved
  where p.goal_id = goal.id and p.user_id = who;
  if not found then
    raise exception using message = 'not_in_savings_goal', detail = 'No share in this goal', errcode = '23514';
  end if;

  if goal.people_open or goal.total_open then
    update public.savings_goals g set updated_at = clock_timestamp() where g.id = goal.id;
  end if;
end;
$$;

create function public.delete_savings_goal(goal_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  goal public.savings_goals := private.lock_managed_savings_goal(goal_id);
begin
  delete from public.savings_goals g where g.id = goal.id;
  perform private.log_activity(goal.group_id, auth.uid(), 'savings.deleted', goal.id,
    jsonb_build_object('name', goal.name, 'event_id', goal.event_id));
end;
$$;

revoke execute on function public.create_savings_goal(jsonb) from public, anon;
revoke execute on function public.update_savings_goal(uuid, jsonb) from public, anon;
revoke execute on function public.set_savings_progress(uuid, bigint, boolean, boolean, uuid) from public, anon;
revoke execute on function public.delete_savings_goal(uuid) from public, anon;
grant execute on function public.create_savings_goal(jsonb) to authenticated, service_role;
grant execute on function public.update_savings_goal(uuid, jsonb) to authenticated, service_role;
grant execute on function public.set_savings_progress(uuid, bigint, boolean, boolean, uuid) to authenticated, service_role;
grant execute on function public.delete_savings_goal(uuid) to authenticated, service_role;

-- The private schema is open to policies, so its functions are closed one by one.
revoke execute on function
  private.savings_organizers(public.savings_goals),
  private.savings_goal_rows(uuid, uuid),
  private.savings_settings(jsonb),
  private.savings_target(bigint),
  private.check_savings_name(text),
  private.check_savings_day(date),
  private.save_savings_people(public.savings_goals, jsonb),
  private.lock_savings_goal(uuid),
  private.lock_managed_savings_goal(uuid)
from public, anon, authenticated;

insert into private.notification_types (type, category) values
  ('savings.created', 'plans'),
  ('savings.visibility_changed', 'plans'),
  ('savings.removed', 'plans')
on conflict (type) do nothing;

-- 4. Keeping up --------------------------------------------------------------

-- Whoever leaves, is removed or closes their account stops counting and nobody keeps their
-- number. Claiming a seat rewrites the id in place and never comes through here. Leaving shows up in
-- the feed, which open screens follow; closing an account that still owes money does not, so that
-- moves the goal row, under the same rule as new progress. Goal rows before the people in them, as
-- in every other write here.
create function private.forget_savings_progress()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  goals uuid[];
begin
  if tg_table_name = 'profiles' then
    goals := array(
      select g.id from public.savings_goals g
      where g.id in (select p.goal_id from public.savings_goal_people p where p.user_id = new.id)
      order by g.id
      for no key update
    );
    delete from public.savings_goal_people p where p.user_id = new.id and p.goal_id = any (goals);
    update public.savings_goals g
    set updated_at = clock_timestamp()
    where g.id = any (goals) and (g.people_open or g.total_open);
  else
    delete from public.savings_goal_people p
    using public.savings_goals g
    where g.id = p.goal_id and g.group_id = old.group_id and p.user_id = old.user_id;
  end if;
  return null;
end;
$$;

revoke execute on function private.forget_savings_progress() from public, anon, authenticated;

create trigger group_members_forget_savings
  after delete on public.group_members
  for each row execute function private.forget_savings_progress();

create trigger profiles_forget_savings
  after update of deleted_at on public.profiles
  for each row when (old.deleted_at is null and new.deleted_at is not null)
  execute function private.forget_savings_progress();

-- A plan's goal goes by the plan's title, also in the feed, in messages and after the plan is
-- deleted.
create function private.rename_plan_savings()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.savings_goals g
  set name = btrim(new.title), updated_at = clock_timestamp()
  where g.event_id = new.id;
  return null;
end;
$$;
revoke execute on function private.rename_plan_savings() from public, anon, authenticated;

create trigger events_rename_savings
  after update of title on public.events
  for each row when (old.title is distinct from new.title)
  execute function private.rename_plan_savings();

-- News about a goal links to its plan. Once the plan is deleted it opens the group's goals instead,
-- where the goal lives on. By plan rather than by goal: the goal may have been deleted before it.
create function private.unlink_plan_savings()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.activity a
  set data = a.data || '{"event_id": null}'
  where a.group_id = old.group_id and a.verb like 'savings.%' and a.data ->> 'event_id' = old.id::text;
  update public.notifications n
  set data = n.data || '{"event_id": null}'
  where n.user_id in (select m.user_id from public.group_members m where m.group_id = old.group_id)
    and n.type like 'savings.%' and n.data ->> 'event_id' = old.id::text;
  return null;
end;
$$;
revoke execute on function private.unlink_plan_savings() from public, anon, authenticated;

create trigger events_unlink_savings
  after delete on public.events
  for each row execute function private.unlink_plan_savings();

-- 5. Backup ------------------------------------------------------------------

-- Body as in 20261113204239_export_and_import.sql plus savings_goals, as the person exporting sees
-- them on screen: numbers hidden from them are null in their file too.
create or replace function private.export_group(gid uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', g.id,
    'name', g.name,
    'emoji', g.emoji,
    'color', g.color,
    'currency', g.currency,
    'is_direct', g.is_direct,
    'simplify_debts', g.simplify_debts,
    'members_can_invite', g.members_can_invite,
    'default_split', g.default_split,
    'created_by', g.created_by,
    'created_at', g.created_at,
    'archived_at', g.archived_at,
    'members', coalesce((
      select jsonb_agg(jsonb_build_object('user_id', m.user_id, 'role', m.role, 'joined_at', m.joined_at)
                       order by m.joined_at, m.user_id)
      from public.group_members m where m.group_id = g.id), '[]'::jsonb),
    'expenses', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', e.id,
        'description', e.description,
        'amount_cents', e.amount_cents,
        'currency', e.currency,
        'fx_rate', e.fx_rate::text,
        'is_refund', e.is_refund,
        'split_type', e.split_type,
        'category', e.category,
        'notes', e.notes,
        'spent_at', e.spent_at,
        'tax_cents', e.tax_cents,
        'tip_cents', e.tip_cents,
        'discount_cents', e.discount_cents,
        'event_id', e.event_id,
        'recurring_id', e.recurring_id,
        'receipt_path', e.receipt_path,
        'created_by', e.created_by,
        'created_at', e.created_at,
        'updated_at', e.updated_at,
        'deleted_at', e.deleted_at,
        'payers', coalesce((
          select jsonb_agg(jsonb_build_object('user_id', p.user_id, 'paid_cents', p.paid_cents)
                           order by p.paid_cents desc, p.user_id)
          from public.expense_payers p where p.expense_id = e.id), '[]'::jsonb),
        'splits', coalesce((
          select jsonb_agg(jsonb_build_object('user_id', s.user_id, 'share_cents', s.share_cents,
                             'weight', s.weight::text, 'adjustment_cents', s.adjustment_cents)
                           order by s.user_id)
          from public.expense_splits s where s.expense_id = e.id), '[]'::jsonb),
        'items', coalesce((
          select jsonb_agg(jsonb_build_object('position', it.position, 'description', it.description,
                             'amount_cents', it.amount_cents, 'user_ids', to_jsonb(it.user_ids))
                           order by it.position)
          from public.expense_items it where it.expense_id = e.id), '[]'::jsonb),
        'comments', coalesce((
          select jsonb_agg(jsonb_build_object('id', c.id, 'author_id', c.author_id, 'body', c.body,
                             'created_at', c.created_at)
                           order by c.created_at, c.id)
          from public.comments c where c.expense_id = e.id and c.deleted_at is null), '[]'::jsonb)
      ) order by e.spent_at, e.created_at, e.id)
      from public.expenses e where e.group_id = g.id), '[]'::jsonb),
    'payments', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', s.id,
        'from_user', s.from_user,
        'to_user', s.to_user,
        'amount_cents', s.amount_cents,
        'currency', s.currency,
        'fx_rate', s.fx_rate::text,
        'note', s.note,
        'settled_at', s.settled_at,
        'created_by', s.created_by,
        'created_at', s.created_at,
        'deleted_at', s.deleted_at,
        'comments', coalesce((
          select jsonb_agg(jsonb_build_object('id', c.id, 'author_id', c.author_id, 'body', c.body,
                             'created_at', c.created_at)
                           order by c.created_at, c.id)
          from public.comments c where c.settlement_id = s.id and c.deleted_at is null), '[]'::jsonb)
      ) order by s.settled_at, s.id)
      from public.settlements s where s.group_id = g.id), '[]'::jsonb),
    'recurring', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', x.id,
        'description', x.description,
        'amount_cents', x.amount_cents,
        'currency', x.currency,
        'paid_by', x.paid_by,
        'payers', x.payers,
        'split_type', x.split_type,
        'splits', x.splits,
        'items', x.items,
        'tax_cents', x.tax_cents,
        'tip_cents', x.tip_cents,
        'discount_cents', x.discount_cents,
        'category', x.category,
        'notes', x.notes,
        'recurrence', x.recurrence,
        'anchor_day', x.anchor_day,
        'next_run_on', x.next_run_on,
        'active', x.active,
        'created_by', x.created_by,
        'created_at', x.created_at,
        'updated_at', x.updated_at
      ) order by x.created_at, x.id)
      from public.recurring_expenses x where x.group_id = g.id), '[]'::jsonb),
    'plans', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', ev.id,
        'title', ev.title,
        'description', ev.description,
        'location', ev.location,
        'emoji', ev.emoji,
        'status', ev.status,
        'timezone', ev.timezone,
        'window_start', ev.window_start,
        'window_end', ev.window_end,
        'day_start_minute', ev.day_start_minute,
        'day_end_minute', ev.day_end_minute,
        'slot_minutes', ev.slot_minutes,
        'duration_minutes', ev.duration_minutes,
        'min_attendees', ev.min_attendees,
        'starts_at', ev.starts_at,
        'ends_at', ev.ends_at,
        'rsvp_deadline', ev.rsvp_deadline,
        'created_by', ev.created_by,
        'created_at', ev.created_at,
        'rsvps', coalesce((
          select jsonb_agg(jsonb_build_object('user_id', rv.user_id, 'status', rv.status, 'updated_at', rv.updated_at)
                           order by rv.user_id)
          from public.event_rsvps rv where rv.event_id = ev.id), '[]'::jsonb),
        'availability', coalesce((
          select jsonb_agg(jsonb_build_object('user_id', a.user_id, 'slot_start', a.slot_start, 'level', a.level)
                           order by a.user_id, a.slot_start)
          from public.availability a where a.event_id = ev.id), '[]'::jsonb),
        'comments', coalesce((
          select jsonb_agg(jsonb_build_object('id', c.id, 'author_id', c.author_id, 'body', c.body,
                             'created_at', c.created_at)
                           order by c.created_at, c.id)
          from public.comments c where c.event_id = ev.id and c.deleted_at is null), '[]'::jsonb)
      ) order by ev.created_at, ev.id)
      from public.events ev where ev.group_id = g.id), '[]'::jsonb),
    'savings_goals', coalesce((
      select jsonb_agg(to_jsonb(s) - 'is_organizer' - 'organizers' order by s.created_at, s.id)
      from private.savings_goal_rows(g.id, (select auth.uid())) s), '[]'::jsonb)
  )
  from public.groups g
  where g.id = gid;
$$;
