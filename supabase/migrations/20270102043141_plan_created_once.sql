-- A new plan reaches people once, and locking in a time answers for whoever does it.
--
-- create_event makes the plan and asks for times in one go. The two calls it replaces (an insert,
-- then request_availability) told everyone asked about the same poll twice, in the inbox and in
-- the activity feed. They still work for clients that were open before this.

-- Who the plan being inserted right now asks for times, set by create_event for its own insert.
create or replace function private.asked_with_plan()
returns uuid[]
language sql
stable
set search_path = ''
as $$
  select string_to_array(nullif(current_setting('potluck.asked_with_plan', true), ''), ',')::uuid[];
$$;

-- Body as in 20261105071531_notification_triggers, except that people asked for their times with
-- the plan are left to that request.
create or replace function private.events_notify_created()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  recipients uuid[];
begin
  select array_agg(m.user_id) into recipients
  from public.group_members m
  where m.group_id = new.group_id
    and m.user_id <> all (coalesce(private.asked_with_plan(), '{}'));

  perform private.notify(
    recipients,
    'event.created',
    jsonb_build_object(
      'event_id', new.id,
      'group_id', new.group_id,
      'event_title', new.title,
      'status', new.status
    ),
    coalesce(auth.uid(), new.created_by)
  );
  return null;
end;
$$;

-- Starts a poll and asks `ask` (people in the group) for their times. The id comes from the
-- client, so trying again after a lost reply returns the plan the first try made.
create or replace function public.create_event(payload jsonb, ask uuid[] default null)
returns public.events
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  uid uuid := private.require_user();
  p public.events := jsonb_populate_record(null::public.events, payload);
  ev public.events;
  targets uuid[];
begin
  perform private.require_member(p.group_id);
  perform private.require_group_open(p.group_id);

  if exists (
    select 1 from unnest(ask) as t (id)
    where not exists (select 1 from public.group_members m where m.group_id = p.group_id and m.user_id = t.id)
  ) then
    raise exception using message = 'member_not_found', detail = 'Everyone asked must be in the group', errcode = 'PT404';
  end if;
  select coalesce(array_agg(x.id), '{}') into targets
  from public.profiles x
  where x.id = any (ask) and x.id <> uid and x.deleted_at is null and not x.is_placeholder;

  perform set_config('potluck.asked_with_plan', array_to_string(targets, ','), true);
  insert into public.events (
    id, group_id, title, description, location, emoji, timezone, window_start, window_end,
    day_start_minute, day_end_minute, slot_minutes, duration_minutes, min_attendees, rsvp_deadline,
    created_by
  )
  values (
    coalesce(p.id, gen_random_uuid()), p.group_id, p.title, p.description, p.location, p.emoji,
    p.timezone, p.window_start, p.window_end, p.day_start_minute, p.day_end_minute, p.slot_minutes,
    p.duration_minutes, p.min_attendees, p.rsvp_deadline, uid
  )
  on conflict (id) do nothing
  returning * into ev;
  perform set_config('potluck.asked_with_plan', '', true);

  if ev.id is null then
    select * into ev from public.events e
    where e.id = p.id and e.group_id = p.group_id and e.created_by = uid;
    if ev.id is null then
      raise exception using message = 'event_not_found', detail = 'Event not found', errcode = 'PT404';
    end if;
    return ev;
  end if;

  insert into public.availability_requests (event_id, user_id, requested_by, requested_at)
  select ev.id, t.id, uid, now() from unnest(targets) as t (id);
  perform private.notify(targets, 'availability.requested', jsonb_build_object(
    'event_id', ev.id,
    'group_id', ev.group_id,
    'event_title', ev.title
  ), uid);

  return ev;
end;
$$;
revoke execute on function public.create_event(jsonb, uuid[]) from public, anon;
grant execute on function public.create_event(jsonb, uuid[]) to authenticated, service_role;

-- Body as in 20261106010000_integrity_fixes, plus the caller's own RSVP: whoever locks in a time
-- is going, unless they had already replied or replies are closed.
create or replace function public.schedule_event(event_id uuid, starts_at timestamptz)
returns public.events
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  ev public.events := private.manageable_event(schedule_event.event_id);
  was public.event_status := ev.status;
begin
  if schedule_event.starts_at is null then
    raise exception using message = 'starts_at_required', detail = 'Pick a start time', errcode = '22023';
  end if;
  if ev.status not in ('polling', 'scheduled') then
    raise exception using message = 'event_not_schedulable', detail = 'This event can no longer be scheduled', errcode = '23514';
  end if;

  update public.events e set
    status = 'scheduled',
    starts_at = schedule_event.starts_at,
    ends_at = schedule_event.starts_at + make_interval(mins => e.duration_minutes),
    reminder_sent_at = case
      when e.starts_at is distinct from schedule_event.starts_at then null
      else e.reminder_sent_at
    end
  where e.id = ev.id
  returning * into ev;

  if was = 'polling' and private.rsvp_open(ev.id) then
    insert into public.event_rsvps (event_id, user_id, status)
    values (ev.id, (select auth.uid()), 'going')
    on conflict (event_id, user_id) do nothing;
  end if;

  return ev;
end;
$$;

-- People answer for the days and hours they were shown, so a plan keeps them. No client ever
-- changed these; what a plan is called, where it is and its details stay editable.
revoke update (
  timezone, window_start, window_end, day_start_minute, day_end_minute, slot_minutes, duration_minutes
) on public.events from authenticated;
