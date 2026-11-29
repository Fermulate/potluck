-- Calendar sync: who can touch the new tables and RPCs, the dirty counter and its triggers, the
-- claim and finish of a run, tokens in Vault, the candidate query and the cron wake-up.
begin;
select plan(79);

select tests.create_user('ann');
select tests.create_user('bob');
select tests.create_user('cat');
select tests.create_user('dan');
select tests.create_user('eve');
select tests.remember('g', tests.group_with('ann', array['bob', 'dan'], '{}', 'Taco club'));
select tests.remember('g2', tests.group_with('cat'));
update public.profiles set timezone = 'Europe/Berlin' where id = tests.uid('ann');

-- Connections are made by the calendar-connect function with the service role.
set local role service_role;
select tests.remember('ca', calendar_connection_save(tests.uid('ann'), 'google', 'ann@gmail.test', 'rt-ann-1'));
select tests.remember('cb', calendar_connection_save(tests.uid('bob'), 'google', 'bob@gmail.test', 'rt-bob'));
select tests.remember('cc', calendar_connection_save(tests.uid('cat'), 'google', 'cat@gmail.test', 'rt-cat'));
select tests.remember('ce', calendar_connection_save(tests.uid('eve'), 'google', 'eve@gmail.test', 'rt-eve'));
reset role;

-- Privileges ---------------------------------------------------------------------------------------

select tests.login('ann');
select is((select status from public.calendar_connections), 'active', 'the owner sees the status of their connection');
select throws_ok($$ select calendar_id from public.calendar_connections $$, '42501', null, 'the remote calendar id is hidden');
select throws_ok($$ select refresh_token_secret_id from public.calendar_connections $$, '42501', null, 'the token secret id is hidden');
select throws_ok($$ select sync_version from public.calendar_connections $$, '42501', null, 'sync state is hidden');
select throws_ok($$ delete from public.calendar_connections $$, '42501', null, 'the owner cannot delete the row directly');
select throws_ok($$ update public.calendar_connections set status = 'active' $$, '42501', null, 'the owner cannot change the row');
select throws_ok($$ select * from public.calendar_sync_items $$, '42501', null, 'users cannot read sync items');
select throws_ok(
  format($$ insert into public.calendar_sync_items (connection_id, event_id, remote_id, content_hash) values (%L, gen_random_uuid(), 'x', 'x') $$, tests.id('ca')),
  '42501', null, 'users cannot write sync items'
);
select throws_ok($$ select * from public.calendar_oauth_states $$, '42501', null, 'users cannot read pending connects');
select throws_ok(
  $$ insert into public.calendar_oauth_states (state_hash, user_id, provider, code_verifier) values ('h', auth.uid(), 'google', 'v') $$,
  '42501', null, 'users cannot write pending connects'
);
select throws_ok(
  format($$ select calendar_refresh_token(%L) $$, tests.id('ca')),
  '42501', null, 'users cannot read refresh tokens'
);
select throws_ok(
  format($$ select calendar_connection_save(%L, 'google', 'evil@gmail.test', 'rt-evil') $$, tests.uid('bob')),
  '42501', null, 'users cannot save connections'
);
select throws_ok($$ select * from calendar_sync_claim() $$, '42501', null, 'users cannot claim runs');

select tests.login('bob');
select is((select count(*)::int from public.calendar_connections), 1, 'others'' connections are invisible');

select tests.login_anon();
select throws_ok($$ select * from public.calendar_sync_items $$, '42501', null, 'anon cannot read sync items');

reset role;
select is(
  (select array_agg(f order by f) from unnest(array[
     'public.calendar_events_for(uuid, timestamp with time zone)',
     'public.calendar_connection_save(uuid, text, text, text)',
     'public.calendar_refresh_token(uuid)',
     'public.calendar_refresh_token_save(uuid, text)',
     'public.calendar_sync_claim(integer)',
     'public.calendar_sync_finish(uuid, bigint, text, text, text)'
   ]) f
   where has_function_privilege('anon', f, 'execute') or has_function_privilege('authenticated', f, 'execute')),
  null,
  'no client role may execute the calendar RPCs'
);
select ok(
  (select bool_and(has_function_privilege('service_role', f, 'execute')) from unnest(array[
     'public.calendar_events_for(uuid, timestamp with time zone)',
     'public.calendar_connection_save(uuid, text, text, text)',
     'public.calendar_refresh_token(uuid)',
     'public.calendar_refresh_token_save(uuid, text)',
     'public.calendar_sync_claim(integer)',
     'public.calendar_sync_finish(uuid, bigint, text, text, text)'
   ]) f),
  'the service role may execute every calendar RPC'
);

-- Save and Vault -----------------------------------------------------------------------------------

set local role service_role;
select is(calendar_refresh_token(tests.id('ca')), 'rt-ann-1', 'the refresh token round trips through Vault');
select is(
  calendar_connection_save(tests.uid('ann'), 'google', 'ann@gmail.test', 'rt-ann-2'),
  tests.id('ca'),
  'saving again keeps the connection'
);
select is(calendar_refresh_token(tests.id('ca')), 'rt-ann-2', 'saving again replaces the token');
select throws_ok(
  $$ select calendar_connection_save(tests.uid('ann'), 'google', 'ann@gmail.test', null) $$,
  '22023', 'invalid_payload', 'a save needs a refresh token'
);
select throws_ok(
  $$ select calendar_connection_save(tests.uid('ann'), 'yahoo', 'ann@gmail.test', 'rt') $$,
  '23514', null, 'an unknown provider is refused'
);
reset role;
select is(
  (select count(*)::int from vault.secrets s where s.name = 'calendar_refresh:' || tests.id('ca')),
  1,
  'one Vault secret per connection'
);
select is(
  (select s.id from vault.secrets s where s.name = 'calendar_refresh:' || tests.id('ca')),
  (select c.refresh_token_secret_id from public.calendar_connections c where c.id = tests.id('ca')),
  'the connection points at its secret'
);

-- Same account: the calendar and what is in it stay. Another account: start over.
update public.calendar_connections
set calendar_id = 'cal-ann', status = 'reconnect', failures = 3, retry_at = now() + interval '1 hour',
    last_error = 'auth', lease_until = now() + interval '1 minute', synced_version = sync_version
where id = tests.id('ca');
insert into public.calendar_sync_items (connection_id, event_id, remote_id, content_hash)
values (tests.id('ca'), gen_random_uuid(), 'r1', 'h1');
select set_config('tests.v', (select sync_version::text from public.calendar_connections where id = tests.id('ca')), true);
set local role service_role;
select calendar_connection_save(tests.uid('ann'), 'google', 'Ann@Gmail.test', 'rt-ann-3');
reset role;
select results_eq(
  $$ select calendar_id, status, failures, retry_at, last_error, lease_until, sync_version > current_setting('tests.v')::bigint
     from public.calendar_connections where id = tests.id('ca') $$,
  $$ values ('cal-ann'::text, 'active'::text, 0, null::timestamptz, null::text, null::timestamptz, true) $$,
  'reconnecting the same account keeps the calendar, clears the backoff and marks it dirty'
);
select is((select count(*)::int from public.calendar_sync_items where connection_id = tests.id('ca')), 1, 'and keeps the items');
set local role service_role;
select calendar_connection_save(tests.uid('ann'), 'google', 'ann.other@gmail.test', 'rt-ann-4');
reset role;
select is((select calendar_id from public.calendar_connections where id = tests.id('ca')), null, 'another account forgets the calendar');
select is((select count(*)::int from public.calendar_sync_items where connection_id = tests.id('ca')), 0, 'and its items');

-- A rotated refresh token is kept without touching the sync state.
select set_config('tests.v', (select sync_version::text from public.calendar_connections where id = tests.id('ca')), true);
set local role service_role;
select calendar_refresh_token_save(tests.id('ca'), 'rt-ann-5');
select is(calendar_refresh_token(tests.id('ca')), 'rt-ann-5', 'a rotated token replaces the old one');
reset role;
select is(
  (select sync_version from public.calendar_connections where id = tests.id('ca')),
  current_setting('tests.v')::bigint,
  'rotating the token does not mark the connection dirty'
);
select is(
  (select count(*)::int from vault.secrets s where s.name = 'calendar_refresh:' || tests.id('ca')),
  1,
  'still one Vault secret'
);

-- Dirty tracking -----------------------------------------------------------------------------------

create temp table versions (user_id uuid, sync_version bigint);
create function pg_temp.snap() returns void language sql as $$
  delete from versions;
  insert into versions select c.user_id, c.sync_version from public.calendar_connections c;
$$;
-- Handles of the users whose connection moved since the last snap.
create function pg_temp.marked() returns text[] language sql as $$
  select coalesce(array_agg(split_part(u.email, '@', 1) order by u.email), '{}')
  from public.calendar_connections c
  join versions v on v.user_id = c.user_id
  join auth.users u on u.id = c.user_id
  where c.sync_version > v.sync_version;
$$;

select pg_temp.snap();
insert into public.events (id, group_id, title, status, starts_at, ends_at)
values (tests.remember('e', gen_random_uuid()), tests.id('g'), 'Tacos', 'scheduled', now() + interval '1 day', now() + interval '1 day 2 hours');
select is(pg_temp.marked(), array['ann', 'bob'], 'a new plan marks the group''s connected members');

select pg_temp.snap();
update public.events set reminder_sent_at = now() where id = tests.id('e');
select is(pg_temp.marked(), '{}'::text[], 'a column no calendar shows marks nobody');

select pg_temp.snap();
update public.events set title = 'Big tacos' where id = tests.id('e');
select is(pg_temp.marked(), array['ann', 'bob'], 'a title change marks the members');

select pg_temp.snap();
update public.events set location = 'Park', starts_at = starts_at + interval '1 hour', ends_at = ends_at + interval '1 hour' where id = tests.id('e');
select is(pg_temp.marked(), array['ann', 'bob'], 'a time or place change marks the members');

select pg_temp.snap();
insert into public.event_rsvps (event_id, user_id, status) values (tests.id('e'), tests.uid('bob'), 'going');
select is(pg_temp.marked(), array['bob'], 'an RSVP marks only that user');

select pg_temp.snap();
update public.event_rsvps set updated_at = now() + interval '1 second' where event_id = tests.id('e');
select is(pg_temp.marked(), '{}'::text[], 'touching an RSVP without changing it marks nobody');

select pg_temp.snap();
update public.event_rsvps set status = 'declined' where event_id = tests.id('e');
select is(pg_temp.marked(), array['bob'], 'changing an RSVP marks that user');

select pg_temp.snap();
delete from public.event_rsvps where event_id = tests.id('e');
select is(pg_temp.marked(), array['bob'], 'removing an RSVP marks that user');

select pg_temp.snap();
insert into public.group_members (group_id, user_id) values (tests.id('g'), tests.uid('cat'));
select is(pg_temp.marked(), array['cat'], 'joining marks the new member');

select pg_temp.snap();
delete from public.group_members where group_id = tests.id('g') and user_id = tests.uid('cat');
select is(pg_temp.marked(), array['cat'], 'leaving marks the one who left');

select pg_temp.snap();
update public.events set group_id = tests.id('g2') where id = tests.id('e');
select is(pg_temp.marked(), array['ann', 'bob', 'cat'], 'a plan moving groups marks both groups');
update public.events set group_id = tests.id('g') where id = tests.id('e');

select pg_temp.snap();
update public.groups set name = 'Taco society' where id = tests.id('g');
select is(pg_temp.marked(), array['ann', 'bob'], 'a group rename marks its members');

select pg_temp.snap();
update public.groups set emoji = 'x' where id = tests.id('g');
select is(pg_temp.marked(), '{}'::text[], 'other group changes mark nobody');

select pg_temp.snap();
update public.groups set deleted_at = now() where id = tests.id('g');
select is(pg_temp.marked(), array['ann', 'bob'], 'deleting a group marks its members');
update public.groups set deleted_at = null where id = tests.id('g');

select pg_temp.snap();
update public.events set status = 'cancelled' where id = tests.id('e');
select is(pg_temp.marked(), array['ann', 'bob'], 'calling a plan off marks the members');

select pg_temp.snap();
delete from public.events where id = tests.id('e');
select is(pg_temp.marked(), array['ann', 'bob'], 'deleting a plan marks the members');

-- Claim --------------------------------------------------------------------------------------------

update public.calendar_connections set synced_version = sync_version, lease_until = null, retry_at = null;
update public.calendar_connections set sync_version = sync_version + 1 where id = tests.id('ca');
set local role service_role;
select results_eq(
  $$ select id, user_id, provider, timezone, sync_version = (select c.sync_version from public.calendar_connections c where c.id = tests.id('ca'))
     from calendar_sync_claim() $$,
  $$ values (tests.id('ca'), tests.uid('ann'), 'google'::text, 'Europe/Berlin'::text, true) $$,
  'a claim hands out only dirty connections, with the owner''s time zone and the version it read'
);
reset role;
select ok(
  (select lease_until between now() + interval '4 minutes' and now() + interval '6 minutes' from public.calendar_connections where id = tests.id('ca')),
  'the claim leases the connection for 5 minutes'
);
set local role service_role;
select is((select count(*)::int from calendar_sync_claim()), 0, 'a leased connection is not handed out twice');
reset role;
update public.calendar_connections set lease_until = now() - interval '1 second' where id = tests.id('ca');
set local role service_role;
select is((select count(*)::int from calendar_sync_claim()), 1, 'an expired lease can be claimed again');
reset role;

update public.calendar_connections set lease_until = null, retry_at = now() + interval '1 minute' where id = tests.id('ca');
set local role service_role;
select is((select count(*)::int from calendar_sync_claim()), 0, 'a connection waiting to retry is skipped');
reset role;
update public.calendar_connections set retry_at = now() - interval '1 second' where id = tests.id('ca');
set local role service_role;
select is((select count(*)::int from calendar_sync_claim()), 1, 'once its retry time passes it is claimed');
reset role;

update public.calendar_connections set lease_until = null, retry_at = null, status = 'reconnect' where id = tests.id('ca');
set local role service_role;
select is((select count(*)::int from calendar_sync_claim()), 0, 'a connection that needs a reconnect is skipped');
reset role;
update public.calendar_connections set status = 'active' where id = tests.id('ca');

update public.profiles set deleted_at = now() where id = tests.uid('ann');
set local role service_role;
select is((select count(*)::int from calendar_sync_claim()), 0, 'a deleted profile is skipped');
reset role;
update public.profiles set deleted_at = null where id = tests.uid('ann');

update public.calendar_connections set sync_version = sync_version + 1 where id = tests.id('cb');
set local role service_role;
select is((select count(*)::int from calendar_sync_claim(1)), 1, 'max_count caps the claim');
select is((select count(*)::int from calendar_sync_claim(1)), 1, 'the next claim gets the next connection');
reset role;

-- Finish -------------------------------------------------------------------------------------------

update public.calendar_connections set lease_until = null, synced_version = 0, sync_version = 5, calendar_id = null,
  failures = 0, retry_at = null, last_error = null, last_synced_at = null
where id = tests.id('ca');
set local role service_role;
select calendar_sync_finish(tests.id('ca'), 5, 'cal-1', 'ok');
reset role;
select results_eq(
  $$ select synced_version, calendar_id, lease_until, last_synced_at is not null from public.calendar_connections where id = tests.id('ca') $$,
  $$ values (5::bigint, 'cal-1'::text, null::timestamptz, true) $$,
  'ok records the claimed version, the calendar and the time, and frees the lease'
);
set local role service_role;
select calendar_sync_finish(tests.id('ca'), 3, 'cal-1', 'ok');
reset role;
select is((select synced_version from public.calendar_connections where id = tests.id('ca')), 5::bigint, 'an older run never moves the version back');
set local role service_role;
select calendar_sync_finish(tests.id('ca'), 99, 'cal-1', 'ok');
reset role;
select is((select synced_version from public.calendar_connections where id = tests.id('ca')), 5::bigint, 'a version past the current one is not trusted');

-- A change that lands during a run keeps the connection dirty after it.
update public.calendar_connections set sync_version = 6 where id = tests.id('ca');
set local role service_role;
select set_config('tests.v', (select sync_version::text from calendar_sync_claim() where id = tests.id('ca')), true);
reset role;
update public.calendar_connections set sync_version = sync_version + 1 where id = tests.id('ca');
set local role service_role;
select calendar_sync_finish(tests.id('ca'), current_setting('tests.v')::bigint, 'cal-1', 'ok');
reset role;
select ok(
  (select sync_version > synced_version from public.calendar_connections where id = tests.id('ca')),
  'a change during the run leaves the connection dirty'
);

set local role service_role;
select calendar_sync_finish(tests.id('ca'), 7, null, 'retry', 'http_503');
reset role;
select results_eq(
  $$ select failures, last_error, calendar_id, lease_until, retry_at between now() + interval '59 seconds' and now() + interval '61 seconds'
     from public.calendar_connections where id = tests.id('ca') $$,
  $$ values (1, 'http_503'::text, 'cal-1'::text, null::timestamptz, true) $$,
  'the first retry waits a minute and keeps the calendar'
);
set local role service_role;
select calendar_sync_finish(tests.id('ca'), 7, 'cal-2', 'retry', 'http_503');
reset role;
select results_eq(
  $$ select failures, calendar_id, retry_at between now() + interval '119 seconds' and now() + interval '121 seconds'
     from public.calendar_connections where id = tests.id('ca') $$,
  $$ values (2, 'cal-2'::text, true) $$,
  'the next retry waits twice as long and keeps a calendar made during the run'
);
update public.calendar_connections set failures = 40 where id = tests.id('ca');
set local role service_role;
select calendar_sync_finish(tests.id('ca'), 7, null, 'retry', 'http_429');
reset role;
select ok(
  (select retry_at between now() + interval '6 hours' - interval '1 second' and now() + interval '6 hours' + interval '1 second'
   from public.calendar_connections where id = tests.id('ca')),
  'backoff stops at 6 hours'
);
set local role service_role;
select calendar_sync_finish(tests.id('ca'), 7, 'cal-2', 'ok');
reset role;
select is((select failures from public.calendar_connections where id = tests.id('ca')), 0, 'a good run resets the failures');

set local role service_role;
select calendar_sync_finish(tests.id('ca'), 7, null, 'reconnect', 'invalid_grant');
reset role;
select results_eq(
  $$ select status, last_error, lease_until, calendar_id from public.calendar_connections where id = tests.id('ca') $$,
  $$ values ('reconnect'::text, 'invalid_grant'::text, null::timestamptz, 'cal-2'::text) $$,
  'reconnect stops the connection until the user connects again'
);
set local role service_role;
select throws_ok(
  format($$ select calendar_sync_finish(%L, 7, null, 'done') $$, tests.id('ca')),
  '22023', 'invalid_payload', 'an unknown outcome is refused'
);
select throws_ok(
  format($$ select calendar_sync_finish(%L, 7, null, null) $$, tests.id('ca')),
  '22023', 'invalid_payload', 'a missing outcome is refused'
);
reset role;

-- Candidates ---------------------------------------------------------------------------------------

select tests.remember('g3', tests.group_with('ann', '{}', '{}', 'Gone club'));
insert into public.events (id, group_id, title, status, starts_at, ends_at, duration_minutes)
values
  (tests.remember('p1', gen_random_uuid()), tests.id('g'), 'Picnic', 'scheduled', now() + interval '2 days', null, 90),
  (tests.remember('p2', gen_random_uuid()), tests.id('g'), 'Movie', 'cancelled', now() + interval '3 days', now() + interval '3 days 2 hours', 120),
  (tests.remember('p3', gen_random_uuid()), tests.id('g'), 'Hike', 'done', now() - interval '3 days', now() - interval '3 days' + interval '1 hour', 60),
  (tests.remember('p4', gen_random_uuid()), tests.id('g'), 'Old party', 'scheduled', now() - interval '90 days', now() - interval '90 days' + interval '1 hour', 60),
  (tests.remember('p5', gen_random_uuid()), tests.id('g3'), 'Ghost dinner', 'scheduled', now() + interval '1 day', now() + interval '1 day 1 hour', 60);
insert into public.events (id, group_id, title)
values (tests.remember('p6', gen_random_uuid()), tests.id('g'), 'Still polling');
insert into public.event_rsvps (event_id, user_id, status) values (tests.id('p1'), tests.uid('ann'), 'maybe');
insert into public.event_rsvps (event_id, user_id, status) values (tests.id('p1'), tests.uid('bob'), 'declined');
update public.groups set deleted_at = now() where id = tests.id('g3');

set local role service_role;
select results_eq(
  format($$ select id, title, status::text, rsvp::text, group_name, duration_minutes, ends_at is null
            from calendar_events_for(%L, now() - interval '60 days') $$, tests.uid('ann')),
  format($$ values (%L::uuid, 'Hike'::text, 'done'::text, null::text, 'Taco society'::text, 60, false),
                   (%L::uuid, 'Picnic'::text, 'scheduled'::text, 'maybe'::text, 'Taco society'::text, 90, true),
                   (%L::uuid, 'Movie'::text, 'cancelled'::text, null::text, 'Taco society'::text, 120, false) $$,
         tests.id('p3'), tests.id('p1'), tests.id('p2')),
  'candidates: locked in, done and called off plans since the bound, with the user''s own RSVP; no polls, no deleted groups'
);
select is(
  (select rsvp::text from calendar_events_for(tests.uid('bob'), now() - interval '60 days') where id = tests.id('p1')),
  'declined',
  'each user gets their own RSVP'
);
select is(
  (select count(*)::int from calendar_events_for(tests.uid('ann'), now() - interval '100 days') where id = tests.id('p4')),
  1,
  'an earlier bound reaches older plans'
);
select is(
  (select count(*)::int from calendar_events_for(tests.uid('cat'), now() - interval '100 days')),
  0,
  'plans of groups the user is not in are left out'
);
reset role;

-- Deleting a connection takes its tokens -----------------------------------------------------------

select set_config('tests.secret', (select refresh_token_secret_id::text from public.calendar_connections where id = tests.id('cb')), true);
insert into public.calendar_sync_items (connection_id, event_id, remote_id, content_hash)
values (tests.id('cb'), gen_random_uuid(), 'r', 'h');
delete from public.calendar_connections where id = tests.id('cb');
select is((select count(*)::int from vault.secrets where id = current_setting('tests.secret')::uuid), 0, 'deleting a connection deletes its Vault secret');
select is((select count(*)::int from public.calendar_sync_items where connection_id = tests.id('cb')), 0, 'and its items');

select set_config('tests.secret', (select refresh_token_secret_id::text from public.calendar_connections where id = tests.id('ce')), true);
select tests.login('eve');
select delete_my_account();
reset role;
select is((select count(*)::int from vault.secrets where id = current_setting('tests.secret')::uuid), 0, 'closing the account deletes the Vault secret too');

-- Cron wake-up -------------------------------------------------------------------------------------

select vault.create_secret('http://edge.test', 'project_url');
select vault.create_secret('test-secret', 'edge_secret');
update public.calendar_connections set status = 'active', lease_until = null, retry_at = null, sync_version = synced_version + 1
where id = tests.id('ca');
create function pg_temp.wakeups() returns int language sql as $$
  select count(*)::int from net.http_request_queue q where q.url = 'http://edge.test/functions/v1/calendar-sync';
$$;

select private.request_calendar_sync();
select is(pg_temp.wakeups(), 0, 'with the flag off the cron does nothing');

update public.app_config set value = 'true' where key = 'google_calendar_sync';
select private.request_calendar_sync();
select is(pg_temp.wakeups(), 1, 'with the flag on and a dirty connection the cron calls calendar-sync');

update public.calendar_connections set synced_version = sync_version where id = tests.id('ca');
select private.request_calendar_sync();
select is(pg_temp.wakeups(), 1, 'nothing dirty, no call');

update public.calendar_connections set sync_version = sync_version + 1, lease_until = now() + interval '1 minute' where id = tests.id('ca');
select private.request_calendar_sync();
select is(pg_temp.wakeups(), 1, 'a run already holding the lease is not woken twice');

select * from finish();
rollback;
