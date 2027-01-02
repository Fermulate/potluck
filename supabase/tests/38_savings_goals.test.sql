-- Savings goals (20270101223323_savings_goals.sql, ADR 24): who may read which number, in every
-- visibility combination and through every path, who may write, and what happens when people,
-- plans and groups come and go.
begin;
select plan(174);

-- ava owns the group, bo is an admin, cam makes the goal, mia has a share, nik has none, and
-- lee had a share but left. sam is a seat (not on Potluck yet). zed was never in the group.
select tests.create_user(h) from unnest(array['ava', 'bo', 'cam', 'mia', 'nik', 'lee', 'zed', 'sami']) h;
select tests.remember('g', tests.group_with('ava', array['cam', 'mia', 'nik', 'lee'], array['bo']));
select tests.login('ava');
select tests.remember('sam', public.add_placeholder_member(tests.id('g'), 'Sam'));
reset role;

-- What the signed in person sees of the goal in tests.id('goal'): the total, then everyone's
-- number as `name=number`, `name=-` when it is left out.
create function tests.sees() returns text
language sql set search_path = '' as $$
  select format('total=%s %s', coalesce(r.saved::text, '-'), (
    select string_agg(format('%s=%s', x.h, coalesce(p ->> 'saved', '-')), ' ' order by x.h)
    from (
      select 'ava' as h, tests.uid('ava') as id union all select 'cam', tests.uid('cam')
      union all select 'lee', tests.uid('lee') union all select 'mia', tests.uid('mia')
      union all select 'sam', tests.id('sam')
    ) x
    join jsonb_array_elements(r.people) p on (p ->> 'user_id')::uuid = x.id
  ))
  from public.group_savings_goals(tests.id('g')) r where r.id = tests.id('goal');
$$;

create function tests.sees_as(handle text) returns text
language plpgsql set search_path = '' as $$
declare seen text;
begin
  perform tests.login(handle);
  seen := tests.sees();
  perform set_config('role', 'postgres', true);
  return seen;
end;
$$;

-- Creating --------------------------------------------------------------------

select tests.remember('ev', gen_random_uuid());
insert into public.events (id, group_id, title, window_start, window_end, timezone, created_by)
values (tests.id('ev'), tests.id('g'), 'Lake weekend', current_date + 40, current_date + 44, 'UTC', tests.uid('cam'));
select tests.login('cam');

select lives_ok(
  $$ select tests.remember('goal', public.create_savings_goal(jsonb_build_object(
    'group_id', tests.id('g'), 'event_id', tests.id('ev'), 'tracks', 'amount', 'currency', 'USD',
    'target_cents', 100003, 'split', 'equal',
    'people', tests.people('ava', 'cam', 'mia', 'lee') || jsonb_build_array(jsonb_build_object('user_id', tests.id('sam')))
  ))) $$,
  'any member can make a goal for a plan, seats included'
);
select results_eq(
  $$ select name, tracks, currency, target_cents, split, due_on, people_open, total_open, is_organizer
     from public.group_savings_goals(tests.id('g')) $$,
  $$ values ('Lake weekend', 'amount', 'USD', 100003::bigint, 'equal', null::date, true, true, true) $$,
  'it goes by the plan''s title, with no day while the plan is a poll, open to everyone by default'
);
select is(
  (select sum((p ->> 'share_cents')::int)::int from public.group_savings_goals(tests.id('g')) r, jsonb_array_elements(r.people) p),
  100003, 'equal shares add up to the target'
);
select is(
  (select array_agg(distinct (p ->> 'share_cents')::int order by (p ->> 'share_cents')::int)
   from public.group_savings_goals(tests.id('g')) r, jsonb_array_elements(r.people) p),
  array[20000, 20001], 'leftover cents are spread one each, as for expenses'
);
select throws_ok(
  $$ select public.create_savings_goal(jsonb_build_object('group_id', tests.id('g'), 'event_id', tests.id('ev'),
    'tracks', 'percent', 'people', tests.people('cam'))) $$,
  '23514', 'savings_goal_exists', 'a plan has one goal at most'
);

select lives_ok(
  $$ select tests.remember('percent', public.create_savings_goal(jsonb_build_object(
    'group_id', tests.id('g'), 'name', '  New sofa ', 'tracks', 'percent', 'due_on', current_date + 90,
    'people', tests.people('cam', 'mia', 'ava'), 'request_id', '11111111-0000-4000-8000-000000000001'))) $$,
  'a goal needs no plan, and no money either'
);
select is(
  public.create_savings_goal(jsonb_build_object(
    'group_id', tests.id('g'), 'name', 'New sofa', 'tracks', 'percent',
    'people', tests.people('cam', 'mia', 'ava'), 'request_id', '11111111-0000-4000-8000-000000000001')),
  tests.id('percent'), 'a retried save returns the goal it already made'
);
select results_eq(
  $$ select name, currency, target_cents, due_on, saved, uncovered_cents from public.group_savings_goals(tests.id('g')) where id = tests.id('percent') $$,
  $$ values ('New sofa', null::text, null::bigint, current_date + 90, 0::bigint, null::bigint) $$,
  'a percent goal holds no money'
);

select throws_ok(format($$ select public.create_savings_goal(%L) $$, jsonb_build_object('group_id', tests.id('g')) || x.payload), x.state, x.code, x.why)
from (values
  ('{"tracks": "percent", "people": []}'::jsonb, '22023', 'savings_name_required', 'a goal without a plan needs a name'),
  ('{"name": "x", "tracks": "stars"}', '22023', 'invalid_savings_goal', 'there are two ways to track'),
  ('{"name": "x", "tracks": "percent", "due_on": "soon"}', '22023', 'invalid_savings_goal', 'a day is a day'),
  ('{"name": "x", "tracks": "percent", "split": "percent"}', '22023', 'invalid_savings_goal', 'shares are equal or exact'),
  ('{"name": "x", "tracks": "amount", "currency": "USD"}', '22023', 'savings_target_required', 'amounts need a target'),
  ('{"name": "x", "tracks": "amount", "currency": "USD", "target_cents": -5}', '22023', 'savings_target_required', 'a target is more than nothing'),
  ('{"name": "x", "tracks": "amount", "currency": "dollars", "target_cents": 5}', '22023', 'invalid_currency', 'amounts need a currency'),
  ('{"name": "x", "tracks": "percent", "people": []}', '22023', 'splits_required', 'somebody has to be in it'),
  (jsonb_build_object('name', repeat('x', 61), 'tracks', 'percent'), '22023', 'savings_name_too_long', 'a typed name stops at 60 characters'),
  ('{"name": "x", "tracks": "percent", "due_on": "2020-01-01"}', '22023', 'savings_day_passed', 'a day to be ready by is still to come'),
  ('{"name": "x", "tracks": "percent", "due_on": "infinity"}', '22023', 'savings_day_too_far', 'and one that comes at all'),
  ('{"name": "x", "tracks": "percent", "due_on": "20270-03-01"}', '22023', 'savings_day_too_far', 'not one typed with a digit too many'),
  (jsonb_build_object('name', 'x', 'tracks', 'percent', 'due_on', current_date + 3660), '22023', 'savings_day_too_far', 'ten years is the limit')
) as x (payload, state, code, why);
select throws_ok(
  $$ select public.create_savings_goal(jsonb_build_object('group_id', tests.id('g'), 'name', 'x', 'tracks', 'amount',
    'currency', 'USD', 'target_cents', 1000, 'split', 'exact', 'people', jsonb_build_array(
      jsonb_build_object('user_id', tests.uid('cam'), 'share_cents', 400),
      jsonb_build_object('user_id', tests.uid('mia'), 'share_cents', 500)))) $$,
  '22023', 'splits_sum_mismatch', 'exact shares add up to the target'
);
select throws_ok(
  $$ select public.create_savings_goal(jsonb_build_object('group_id', tests.id('g'), 'name', 'x', 'tracks', 'amount',
    'currency', 'USD', 'target_cents', 2, 'people', tests.people('cam', 'mia', 'ava'))) $$,
  '22023', 'savings_share_missing', 'a target too small to share leaves nobody done at zero'
);
select throws_ok(
  $$ select public.create_savings_goal(jsonb_build_object('group_id', tests.id('g'), 'name', 'x', 'tracks', 'amount',
    'currency', 'USD', 'target_cents', 1000, 'split', 'exact', 'people', jsonb_build_array(
      jsonb_build_object('user_id', tests.uid('cam'), 'share_cents', 1000),
      jsonb_build_object('user_id', tests.uid('mia'), 'share_cents', 0)))) $$,
  '22023', 'savings_share_missing', 'nor does an exact share of nothing'
);
select throws_ok(
  $$ select public.create_savings_goal(jsonb_build_object('group_id', tests.id('g'), 'name', 'x', 'tracks', 'percent',
    'people', tests.people('cam', 'zed'))) $$,
  '23514', 'savings_person_not_in_group', 'only people in the group have a share'
);
select throws_ok(
  $$ select public.create_savings_goal(jsonb_build_object('group_id', tests.id('g'), 'event_id', gen_random_uuid(),
    'tracks', 'percent', 'people', tests.people('cam'))) $$,
  '23514', 'event_not_in_group', 'the plan is one of the group''s'
);
reset role;
insert into public.events (id, group_id, title, window_start, window_end, timezone, created_by, status)
select gen_random_uuid(), tests.id('g'), 'Was ' || st, current_date + 1, current_date + 2, 'UTC', tests.uid('cam'), st::public.event_status
from unnest(array['cancelled', 'done']) st;
select tests.login('cam');
select throws_ok(
  format($$ select public.create_savings_goal(jsonb_build_object('group_id', tests.id('g'), 'event_id', %L, 'tracks', 'percent', 'people', tests.people('cam'))) $$, e.id),
  '23514', 'savings_plan_closed', 'nothing to save up for once a plan is ' || e.status
) from public.events e where e.group_id = tests.id('g') and e.status in ('cancelled', 'done') order by e.title;
select tests.login('zed');
select throws_ok(
  $$ select public.create_savings_goal(jsonb_build_object('group_id', tests.id('g'), 'name', 'x', 'tracks', 'percent', 'people', tests.people('zed'))) $$,
  '42501', 'not_a_member', 'outsiders cannot make one'
);
reset role;

select results_eq(
  $$ select user_id from public.notifications where type = 'savings.created' and data ->> 'goal_id' = tests.id('goal')::text order by 1 $$,
  $$ select u from unnest(array[tests.uid('ava'), tests.uid('mia'), tests.uid('lee')]) u order by 1 $$,
  'everyone with a share hears about it, except whoever made it and seats'
);
select results_eq(
  $$ select actor_id, data from public.activity where verb = 'savings.created' and subject_id = tests.id('goal') $$,
  $$ select tests.uid('cam'), jsonb_build_object('name', 'Lake weekend', 'event_id', tests.id('ev')) $$,
  'the feed says who made it and for which plan, with no number'
);

-- Updating progress -----------------------------------------------------------

-- Numbers that would stand out anywhere they leak.
select tests.login('ava');
select lives_ok($$ select public.set_savings_progress(tests.id('goal'), 7411, true, true) $$, 'the owner saves up too');
select lives_ok($$ select public.set_savings_progress(tests.id('goal'), 3209, true, true, tests.id('sam')) $$, 'an organizer updates a seat');
select throws_ok($$ select public.set_savings_progress(tests.id('goal'), 1, true, true, tests.uid('mia')) $$,
  '42501', 'not_allowed', 'not even the owner changes a real person''s number');
select tests.login('cam');
select lives_ok($$ select public.set_savings_progress(tests.id('goal'), 9973, true, true) $$, 'so does whoever made it');
select tests.login('mia');
select lives_ok($$ select public.set_savings_progress(tests.id('goal'), 24683, true, true) $$, 'going past your share is fine');
select throws_ok($$ select public.set_savings_progress(tests.id('goal'), 1, true, true, tests.id('sam')) $$,
  '42501', 'not_allowed', 'a plain member cannot update a seat');
select throws_ok($$ select public.set_savings_progress(tests.id('goal'), 1, true, true, tests.uid('ava')) $$,
  '42501', 'not_allowed', 'or anyone else');
select throws_ok($$ select public.set_savings_progress(tests.id('goal'), -1, true, true) $$,
  '22023', 'invalid_savings_progress', 'never below zero');
select throws_ok($$ select public.set_savings_progress(tests.id('goal'), null, true, true) $$,
  '22023', 'invalid_savings_progress', 'never empty');
select throws_ok($$ select public.set_savings_progress(tests.id('percent'), 101, true, true) $$,
  '22023', 'invalid_savings_progress', 'percent stops at 100');
select throws_ok($$ select public.set_savings_progress(gen_random_uuid(), 1, true, true) $$,
  'PT404', 'savings_goal_not_found', 'a goal that is gone');
select tests.login('nik');
select throws_ok($$ select public.set_savings_progress(tests.id('goal'), 1, true, true) $$,
  '23514', 'not_in_savings_goal', 'someone without a share has nothing to update');
select tests.login('zed');
select throws_ok($$ select public.set_savings_progress(tests.id('goal'), 1, true, true) $$,
  '42501', 'not_a_member', 'nor does an outsider');
select tests.login('lee');
select lives_ok($$ select public.set_savings_progress(tests.id('goal'), 5557, true, true) $$, 'lee is in, for now');
reset role;
select is(tests.sees_as('nik'), 'total=50833 ava=7411 cam=9973 lee=5557 mia=24683 sam=3209', 'everything adds up');

-- Someone leaves --------------------------------------------------------------

select tests.login('lee');
select lives_ok($$ select public.leave_group(tests.id('g')) $$, 'a share is no debt: anyone can leave');
reset role;
select is(tests.sees_as('ava'), 'total=45276 ava=7411 cam=9973 mia=24683 sam=3209', 'whoever left no longer counts');
select is(
  (select count(*)::int from public.savings_goal_people where user_id = tests.uid('lee')),
  0, 'and their number is not kept'
);
select tests.login('ava');
select ok(
  (select uncovered_cents in (20000, 20001) from public.group_savings_goals(tests.id('g')) where id = tests.id('goal')),
  'organizers see that a share is not covered anymore'
);
select tests.login('mia');
select is(
  (select uncovered_cents from public.group_savings_goals(tests.id('g')) where id = tests.id('goal')),
  null, 'others are not told'
);
reset role;

-- Who sees what: every combination, every kind of viewer -----------------------

create function tests.show(people boolean, total boolean) returns void
language sql security definer set search_path = '' as $$
  update public.savings_goals set people_open = people, total_open = total where id = tests.id('goal');
$$;

select tests.show(true, true);
select is(tests.sees_as(h), 'total=45276 ava=7411 cam=9973 mia=24683 sam=3209', h || ', all open: everything')
from unnest(array['ava', 'bo', 'cam', 'mia', 'nik']) h;

select tests.show(true, false);
select is(tests.sees_as(h), 'total=45276 ava=7411 cam=9973 mia=24683 sam=3209', h || ', total hidden: organizers see everything')
from unnest(array['ava', 'bo', 'cam']) h;
select is(tests.sees_as(h), 'total=- ava=7411 cam=9973 mia=24683 sam=3209', h || ', total hidden: each person, no total')
from unnest(array['mia', 'nik']) h;

select tests.show(false, true);
select is(tests.sees_as(h), 'total=45276 ava=7411 cam=9973 mia=24683 sam=3209', h || ', people hidden: organizers see everything')
from unnest(array['ava', 'bo', 'cam']) h;
select is(tests.sees_as('mia'), 'total=45276 ava=- cam=- mia=24683 sam=-', 'mia, people hidden: the total and her own');
select is(tests.sees_as('nik'), 'total=45276 ava=- cam=- mia=- sam=-', 'nik, people hidden: only the total');

select tests.show(false, false);
select is(tests.sees_as(h), 'total=45276 ava=7411 cam=9973 mia=24683 sam=3209', h || ', all hidden: organizers see everything')
from unnest(array['ava', 'bo', 'cam']) h;
select is(tests.sees_as('mia'), 'total=- ava=- cam=- mia=24683 sam=-', 'mia, all hidden: only her own');
select is(tests.sees_as('nik'), 'total=- ava=- cam=- mia=- sam=-', 'nik, all hidden: nothing');

select tests.login('mia');
select is(
  (select count(*)::int from public.group_savings_goals(tests.id('g')) r, jsonb_array_elements(r.people) p
   where r.id = tests.id('goal') and p ->> 'user_id' <> tests.uid('mia')::text and p ->> 'share_cents' is not null),
  0, 'a hidden row carries no share either, only who is in'
);
reset role;

-- Outsiders, whatever the setting.
create function tests.try_open(people boolean, total boolean, handle text) returns text
language plpgsql set search_path = '' as $$
declare said text := 'read';
begin
  perform tests.show(people, total);
  if handle = 'anon' then perform tests.login_anon(); else perform tests.login(handle); end if;
  begin
    perform public.group_savings_goals(tests.id('g'));
  exception when others then
    said := sqlerrm;
  end;
  perform set_config('role', 'postgres', true);
  return said;
end;
$$;
select is(tests.try_open(p, t, h), case h when 'anon' then 'permission denied for function group_savings_goals' else 'not_a_member' end,
  format('%s is refused (people open: %s, total open: %s)', h, p, t))
from unnest(array['zed', 'lee', 'anon']) h, unnest(array[true, false]) p, unnest(array[true, false]) t;

-- Every other way in, with everything hidden ------------------------------------

select tests.show(false, false);
select tests.login('ava');
select throws_ok($$ select * from public.savings_goal_people $$, '42501', null, 'nobody reads the numbers from the table, owners included');
select throws_ok($$ select name, target_cents from public.savings_goals $$, '42501', null, 'the goal row gives out no settings');
select throws_ok($$ update public.savings_goals set people_open = true $$, '42501', null, 'or takes any');
select throws_ok($$ insert into public.savings_goal_people (goal_id, user_id) values (tests.id('goal'), tests.uid('nik')) $$, '42501', null, 'nobody writes the numbers directly');
select throws_ok($$ select * from private.savings_goal_rows(tests.id('g'), tests.uid('ava')) $$, '42501', null, 'nobody reads as someone else');
select is((select count(*)::int from public.savings_goals), 2, 'members may watch the goal rows for changes');
select tests.login('zed');
select is((select count(*)::int from public.savings_goals), 0, 'outsiders see no goal row');
select tests.login('lee');
select is((select count(*)::int from public.savings_goals), 0, 'nor does someone who left');
select tests.login_anon();
select throws_ok($$ select id from public.savings_goals $$, '42501', null, 'nor does anon');
reset role;
select is(
  (select array_agg(c.column_name::text order by c.column_name) from information_schema.column_privileges c
   where c.table_schema = 'public' and c.table_name = 'savings_goals' and c.grantee = 'authenticated'),
  array['group_id', 'id', 'updated_at'], 'Realtime can only say that a goal changed'
);
select is(
  (select count(*)::int from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'savings_goal_people'),
  0, 'the numbers are never published'
);


select tests.login('mia');
select set_config('tests.mia_file', public.export_my_data()::text, true) is null as saved_file;
select tests.login('cam');
select set_config('tests.cam_file', public.export_my_data()::text, true) is null as saved_file;
reset role;
select ok(
  current_setting('tests.mia_file') !~ ': (7411|9973|3209|45276)\M',
  'a member''s backup has none of the hidden numbers'
);
select ok(current_setting('tests.mia_file') ~ '"saved": 24683\M', 'but it has their own');
select ok(
  current_setting('tests.cam_file') ~ '"saved": 7411\M' and current_setting('tests.cam_file') ~ '"saved": 45276\M',
  'an organizer''s backup has what they see on screen'
);
select is(
  (select count(*)::int from public.activity where group_id = tests.id('g') and data::text ~ ': "?(7411|9973|3209|45276|24683|5557|100003)\M')
    + (select count(*)::int from public.notifications where data ->> 'group_id' = tests.id('g')::text and data::text ~ ': "?(7411|9973|3209|45276|24683|5557|100003)\M'),
  0, 'the feed and the inbox never carry a number, hidden or not'
);
select is(
  (select count(*)::int from public.activity where verb like 'savings.%' and group_id = tests.id('g')), 2,
  'progress is not announced at all: only the two goals being made are in the feed'
);

-- Realtime: with both hidden, new progress does not even move the row.
update public.savings_goals set updated_at = '2026-01-01' where group_id = tests.id('g');
select tests.login('mia');
select lives_ok($$ select public.set_savings_progress(tests.id('goal'), 24684, false, false) $$, 'mia updates a hidden number');
select is((select updated_at from public.savings_goals where id = tests.id('goal')), '2026-01-01'::timestamptz, 'nobody is told that something changed');
select lives_ok($$ select public.set_savings_progress(tests.id('percent'), 40, true, true) $$, 'mia updates an open one');
select ok((select updated_at > now() - interval '1 day' from public.savings_goals where id = tests.id('percent')), 'which does reach open screens');
reset role;

-- Nothing here is money between people.
select is((select coalesce(sum(abs(net_cents)), 0) from public.group_balances where group_id = tests.id('g')), 0::numeric, 'balances do not know about savings');

-- Changing a goal ---------------------------------------------------------------

create function tests.settings(extra jsonb default '{}') returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'target_cents', 90000, 'split', 'equal', 'people_open', false, 'total_open', false,
    'people', tests.people('ava', 'cam', 'mia') || jsonb_build_array(jsonb_build_object('user_id', tests.id('sam')))
  ) || extra;
$$;

select tests.login('bo');
select lives_ok($$ select public.update_savings_goal(tests.id('percent'), jsonb_build_object('name', 'New sofa', 'people', tests.people('cam', 'mia', 'ava'))) $$,
  'a percent goal needs no target to be changed');
select throws_ok($$ select public.update_savings_goal(tests.id('goal'), tests.settings('{"target_cents": null}')) $$,
  '22023', 'savings_target_required', 'an amount goal keeps one');
select tests.login('mia');
select throws_ok($$ select public.update_savings_goal(tests.id('goal'), tests.settings()) $$, '42501', 'not_allowed', 'a plain member cannot change it');
select throws_ok($$ select public.delete_savings_goal(tests.id('goal')) $$, '42501', 'not_allowed', 'or delete it');
select tests.login('zed');
select throws_ok($$ select public.update_savings_goal(tests.id('goal'), tests.settings()) $$, '42501', 'not_a_member', 'an outsider cannot change it');
select throws_ok($$ select public.delete_savings_goal(tests.id('goal')) $$, '42501', 'not_a_member', 'or delete it');
select tests.login('bo');
select lives_ok($$ select public.update_savings_goal(tests.id('goal'), tests.settings()) $$, 'an admin splits it again');
select is(
  (select format('%s %s %s', target_cents, saved, uncovered_cents) from public.group_savings_goals(tests.id('g')) where id = tests.id('goal')),
  '90000 45277 0', 'the target is covered again and every number is still there'
);
select lives_ok($$ select public.update_savings_goal(tests.id('goal'), tests.settings() - 'people_open' - 'total_open' - 'split') $$, 'settings may be left out');
select results_eq(
  $$ select people_open, total_open, split from public.group_savings_goals(tests.id('g')) where id = tests.id('goal') $$,
  $$ values (false, false, 'equal') $$, 'what is left out stays as it was: hidden stays hidden'
);
select throws_ok($$ select public.update_savings_goal(tests.id('goal'), '[]') $$, '22023', 'invalid_savings_goal', 'settings are an object');

-- Opening up what people entered under a stricter promise.
select throws_ok($$ select public.update_savings_goal(tests.id('goal'), tests.settings('{"people_open": true}')) $$,
  '23514', 'savings_reveal_unconfirmed', 'showing numbers people entered for organizers takes a yes');
select throws_ok($$ select public.update_savings_goal(tests.id('goal'), tests.settings('{"total_open": true}')) $$,
  '23514', 'savings_reveal_unconfirmed', 'the total too');
reset role;
select is(tests.sees_as('mia'), 'total=- ava=- cam=- mia=24684 sam=-', 'and nothing opened up meanwhile');
select is((select count(*)::int from public.notifications where type = 'savings.visibility_changed' and data ->> 'goal_id' = tests.id('goal')::text), 0, 'nobody was told of a change that did not happen');
select tests.login('bo');
select lives_ok($$ select public.update_savings_goal(tests.id('goal'), tests.settings('{"total_open": true, "confirm_reveal": true}')) $$, 'with a yes it opens up');
reset role;
select results_eq(
  $$ select user_id, data - 'actor_id' from public.notifications where type = 'savings.visibility_changed' and data ->> 'goal_id' = tests.id('goal')::text order by 1 $$,
  $$ select u, jsonb_build_object('goal_id', tests.id('goal'), 'group_id', tests.id('g'), 'event_id', tests.id('ev'),
       'name', 'Lake weekend', 'people_open', false, 'total_open', true)
     from unnest(array[tests.uid('ava'), tests.uid('cam'), tests.uid('mia')]) u order by 1 $$,
  'and everyone in it is told who can see what now'
);

-- A number typed while the goal was being opened up waits until the person has seen that.
select tests.login('mia');
select throws_ok($$ select public.set_savings_progress(tests.id('goal'), 1, false, false) $$,
  '23514', 'savings_visibility_changed', 'a number typed under the old promise is refused');
select lives_ok($$ select public.set_savings_progress(tests.id('goal'), 24683, true, true) $$, 'one typed under a looser promise is fine');
select tests.login('bo');
select lives_ok($$ select public.update_savings_goal(tests.id('goal'), tests.settings()) $$, 'closing it again needs no yes');
reset role;
select is((select count(*)::int from public.notifications where type = 'savings.visibility_changed' and data ->> 'goal_id' = tests.id('goal')::text), 3, 'and no news');
select is((select count(*)::int from public.activity where verb = 'savings.visibility_changed' and subject_id = tests.id('goal')), 2, 'the feed records both changes');

-- Exact shares, and taking someone out.
select tests.login('cam');
select lives_ok(
  $$ select public.update_savings_goal(tests.id('goal'), tests.settings(jsonb_build_object('split', 'exact', 'people', jsonb_build_array(
    jsonb_build_object('user_id', tests.uid('mia'), 'share_cents', 50000),
    jsonb_build_object('user_id', tests.uid('cam'), 'share_cents', 20000),
    jsonb_build_object('user_id', tests.id('sam'), 'share_cents', 20000))))) $$,
  'whoever made it can set exact shares'
);
reset role;
select is(tests.sees_as('cam'), 'total=37865 cam=9973 mia=24683 sam=3209', 'whoever was taken out is gone, number included');
select results_eq(
  $$ select user_id, data from public.notifications where type = 'savings.removed' and data ->> 'goal_id' = tests.id('goal')::text $$,
  $$ values (tests.uid('ava'), jsonb_build_object('goal_id', tests.id('goal'), 'group_id', tests.id('g'), 'event_id', tests.id('ev'),
       'name', 'Lake weekend', 'actor_id', tests.uid('cam'))) $$,
  'and is told, without the number'
);
select tests.login('cam');
select lives_ok(
  $$ select public.update_savings_goal(tests.id('percent'), jsonb_build_object('name', 'Sofa', 'people', tests.people('cam', 'mia'),
    'due_on', null, 'people_open', true, 'total_open', true)) $$, 'a percent goal changes the same way');
reset role;
select is(
  (select count(*)::int from public.notifications where type = 'savings.removed' and data ->> 'goal_id' = tests.id('percent')::text),
  0, 'someone who had entered nothing is not bothered when taken out'
);
-- A day that has passed since, and a name as long as a plan's title, do not get in the way of an edit.
update public.savings_goals set due_on = '2020-01-01', name = repeat('Sofa ', 20) || 'x' where id = tests.id('percent');
select tests.login('cam');
select lives_ok(
  $$ select public.update_savings_goal(tests.id('percent'), jsonb_build_object('name', repeat('Sofa ', 20) || 'x', 'people', tests.people('cam', 'mia'),
    'due_on', '2020-01-01')) $$, 'a goal whose day has passed can still be changed');
select throws_ok(
  $$ select public.update_savings_goal(tests.id('percent'), jsonb_build_object('name', 'Sofa', 'people', tests.people('cam', 'mia'), 'due_on', '2020-01-02')) $$,
  '22023', 'savings_day_passed', 'but not to another day that has');
select throws_ok(
  $$ select public.update_savings_goal(tests.id('percent'), jsonb_build_object('name', repeat('Sofa ', 20) || 'y', 'people', tests.people('cam', 'mia'), 'due_on', '2020-01-01')) $$,
  '22023', 'savings_name_too_long', 'or to another name that is too long');
select lives_ok(
  $$ select public.update_savings_goal(tests.id('percent'), jsonb_build_object('name', 'Sofa', 'people', tests.people('cam', 'mia'), 'due_on', null)) $$, 'and both can be put right');
select results_eq(
  $$ select name, due_on, saved from public.group_savings_goals(tests.id('g')) where id = tests.id('percent') $$,
  $$ values ('Sofa', null::date, 20::bigint) $$, 'its overall number is the average'
);

-- The plan ----------------------------------------------------------------------

select is((select due_on from public.group_savings_goals(tests.id('g')) where id = tests.id('goal')), null, 'a poll has no day to count down to');
select lives_ok($$ select public.schedule_event(tests.id('ev'), (current_date + 42 + time '10:00') at time zone 'UTC') $$, 'the plan gets its time');
select is((select due_on from public.group_savings_goals(tests.id('g')) where id = tests.id('goal')), current_date + 42, 'then the goal follows the plan''s day');
select lives_ok($$ update public.events set title = 'Lake week' where id = tests.id('ev') $$, 'the plan gets a new title');
select is((select name from public.group_savings_goals(tests.id('g')) where id = tests.id('goal')), 'Lake week', 'and the goal with it');
select lives_ok($$ select public.cancel_event(tests.id('ev')) $$, 'the plan is called off');
select results_eq(
  $$ select event_id, due_on, saved from public.group_savings_goals(tests.id('g')) where id = tests.id('goal') $$,
  $$ values (tests.id('ev'), null::date, 37865::bigint) $$, 'the goal stays, with nothing to count down to'
);
select lives_ok($$ delete from public.events where id = tests.id('ev') $$, 'the plan is deleted');
select results_eq(
  $$ select event_id, name, saved from public.group_savings_goals(tests.id('g')) where id = tests.id('goal') $$,
  $$ values (null::uuid, 'Lake week', 37865::bigint) $$, 'the goal stays with the group, numbers and name included'
);
reset role;
select is(
  (select count(*)::int from public.activity where data ->> 'event_id' = tests.id('ev')::text and verb like 'savings.%')
    + (select count(*)::int from public.notifications where data ->> 'event_id' = tests.id('ev')::text and type like 'savings.%' and user_id <> tests.uid('lee')),
  0, 'news about the goal no longer points at the plan'
);
select ok(
  (select count(*) >= 3 from public.notifications where data ->> 'goal_id' = tests.id('goal')::text and data ->> 'event_id' is null),
  'it is all still there, and opens the group''s goals'
);

-- People ------------------------------------------------------------------------

select lives_ok($$ select private.claim_placeholder(tests.id('sam'), tests.uid('sami')) $$, 'sam joins and takes their seat');
select tests.login('sami');
select is(
  (select p ->> 'saved' from public.group_savings_goals(tests.id('g')) r, jsonb_array_elements(r.people) p
   where r.id = tests.id('goal') and p ->> 'user_id' = tests.uid('sami')::text),
  '3209', 'the share and the number entered for them are theirs now'
);
select lives_ok($$ select public.set_savings_progress(tests.id('goal'), 20000, false, false) $$, 'and they update it themselves');
select tests.login('ava');
select throws_ok($$ select public.set_savings_progress(tests.id('goal'), 1, false, false, tests.uid('sami')) $$,
  '42501', 'not_allowed', 'organizers no longer can');
reset role;
-- mia owes bo, so closing her account keeps her in the group: no member.left reaches open screens.
insert into public.settlements (group_id, from_user, to_user, amount_cents, currency, created_by)
values (tests.id('g'), tests.uid('bo'), tests.uid('mia'), 1000, 'USD', tests.uid('bo'));
update public.savings_goals set people_open = (id = tests.id('percent')), updated_at = '2026-01-01' where group_id = tests.id('g');
select tests.login('mia');
select lives_ok($$ select public.delete_my_account() $$, 'mia closes her account');
reset role;
select results_eq(
  $$ select id = tests.id('percent'), updated_at > '2026-01-01' from public.savings_goals where group_id = tests.id('g') order by 1 $$,
  $$ values (false, false), (true, true) $$, 'open screens hear that an open goal changed, and nothing about a hidden one'
);
delete from public.settlements where group_id = tests.id('g');
select is(tests.sees_as('ava'), 'total=29973 cam=9973', 'her number goes with it');

select tests.login('cam');
select lives_ok($$ select public.leave_group(tests.id('g')) $$, 'whoever made the goal leaves');
select throws_ok($$ select public.update_savings_goal(tests.id('goal'), tests.settings()) $$, '42501', 'not_a_member', 'and no longer runs it');
reset role;

-- Blocks: shared groups keep working, so a goal may name two people with a block between them.
insert into public.blocks (blocker_id, blocked_id) values (tests.uid('nik'), tests.uid('sami'));
select tests.login('sami');
select lives_ok(
  $$ select tests.remember('mine', public.create_savings_goal(jsonb_build_object('group_id', tests.id('g'), 'name', 'Kayak', 'tracks', 'percent',
    'people', tests.people('sami', 'nik', 'bo')))) $$, 'a block does not split a group''s goal');
reset role;
select results_eq(
  $$ select user_id from public.notifications where type = 'savings.created' and data ->> 'goal_id' = tests.id('mine')::text $$,
  $$ values (tests.uid('bo')) $$, 'but the blocker hears nothing from the person they blocked'
);

-- Archived and deleted groups -----------------------------------------------------

update public.groups set archived_at = now() where id = tests.id('g');
select tests.login('ava');
select throws_ok($$ select public.create_savings_goal(jsonb_build_object('group_id', tests.id('g'), 'name', 'x', 'tracks', 'percent', 'people', tests.people('ava'))) $$,
  '23514', 'group_archived', 'no new goal in an archived group');
select throws_ok($$ select public.update_savings_goal(tests.id('goal'), tests.settings()) $$, '23514', 'group_archived', 'no change');
select throws_ok($$ select public.set_savings_progress(tests.id('goal'), 1, true, true) $$, '23514', 'group_archived', 'no progress');
select throws_ok($$ select public.delete_savings_goal(tests.id('goal')) $$, '23514', 'group_archived', 'no delete');
select is((select count(*)::int from public.group_savings_goals(tests.id('g'))), 3, 'goals are still there to read');
reset role;
update public.groups set archived_at = null where id = tests.id('g');

select tests.login('ava');
select lives_ok($$ select public.delete_savings_goal(tests.id('mine')) $$, 'an organizer deletes a goal');
select is(
  (select data ->> 'name' from public.activity where verb = 'savings.deleted' and group_id = tests.id('g')),
  'Kayak', 'and the feed says so'
);
select lives_ok($$ select public.delete_group(tests.id('g')) $$, 'the group is deleted');
select throws_ok($$ select public.group_savings_goals(tests.id('g')) $$, 'PT404', 'group_deleted', 'its goals go out of sight');
select throws_ok($$ select public.set_savings_progress(tests.id('goal'), 1, true, true) $$, 'PT404', 'group_deleted', 'and take no progress');
reset role;

-- One-on-one tabs have no plans and no goals.
select tests.remember('tab', tests.group_with('ava', array['bo']));
update public.groups set is_direct = true where id = tests.id('tab');
select tests.login('ava');
select throws_ok($$ select public.create_savings_goal(jsonb_build_object('group_id', tests.id('tab'), 'name', 'x', 'tracks', 'percent', 'people', tests.people('ava'))) $$,
  '23514', 'savings_needs_group', 'no goal in a one-on-one tab');

-- Anon --------------------------------------------------------------------------

select tests.login_anon();
select throws_ok($$ select public.create_savings_goal('{}') $$, '42501', null, 'anon cannot make a goal');
select throws_ok($$ select public.update_savings_goal(gen_random_uuid(), '{}') $$, '42501', null, 'change one');
select throws_ok($$ select public.set_savings_progress(gen_random_uuid(), 1, true, true) $$, '42501', null, 'update one');
select throws_ok($$ select public.delete_savings_goal(gen_random_uuid()) $$, '42501', null, 'or delete one');

select * from finish();
rollback;
