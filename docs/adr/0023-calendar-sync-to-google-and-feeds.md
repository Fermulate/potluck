# 23. Calendar sync: push to Google, the feed for everyone else

- Status: accepted
- Date: 2026-11-29

## Context

People want their Potluck plans in the calendar app they already use, and want them to stay right when a plan moves, is called off, or they change their RSVP or leave the group. Potluck already had a personal `.ics` feed (`ics-feed`) that any calendar app can subscribe to. Apple Calendar and Outlook refresh a subscribed feed often enough to be useful, but Google Calendar refreshes one only every several hours, sometimes a day, and nothing on our side can make it check sooner. Google is where most of our users keep their calendar.

The schema also held `calendar_connections`, made for a different feature: reading a user's busy times into the availability grid (`calendar_import`, `busy_blocks`). That feature is still off. This record goes the other way: Potluck writes into the user's calendar.

## Decision

- **Google gets push sync.** The user connects their Google account from Me. Potluck creates a secondary calendar named "Potluck" in that account and keeps their plans in it. The only Calendar scope asked for is `calendar.app.created`: Potluck can make calendars and manage events on them, and cannot read or change any other calendar. `openid email` names the account on Me.
- **Everyone else gets the feed.** Apple Calendar and Outlook subscribe to the existing feed (the Subscribe button opens a `webcal://` link; Outlook on the web takes the copied link under "Subscribe from web"). No Microsoft Graph push: Graph has no permission limited to calendars the app made (`Calendars.ReadWrite` reads and writes every calendar), and multi-tenant apps need publisher verification. The provider code is a registry keyed by provider id (`_shared/calendar/providers.ts`), so a Graph adapter can be added without touching the engine.
- **One rule for both paths.** `calendar_events_for(target, since)` returns the candidates and `toEntries` in `_shared/calendar/entries.ts` decides: a plan the user declined is left out, a maybe is tentative, a called off plan is cancelled (shown cancelled in the feed, removed from Google), and a plan with no end lasts its `duration_minutes`. The feed and Google always agree.
- **Sync is a reconcile, not a log of changes.** Triggers on `events`, `event_rsvps`, `group_members` and `groups` bump a counter (`calendar_connections.sync_version`) for each person a change can move. A cron job every minute wakes `calendar-sync` only when the flag is on and a connection is dirty. A run claims connections with a 5 minute lease, computes the desired plans, diffs them against `calendar_sync_items` (what it last pushed, with a content hash), and puts or deletes only the difference. It finishes with the version it claimed, so a change that lands during a run is picked up by the next one.
- **Every step converges.** The Google event id is the plan id without dashes, so retrying an insert after a crash updates the same event instead of making a second one (409 means update; 404 or 410 on update means insert). The calendar id is saved the moment the calendar is made. A calendar the user deleted is made again and refilled. The lower bound for plans is fixed (60 days before the connection was made), so old plans never age out and get deleted.
- **Tokens stay on the server.** Only the refresh token is stored, in Vault, behind service role only RPCs; every run trades it for a fresh access token, so no expiry is stored. A refused refresh token (`invalid_grant`, or a 403 that is not a rate limit) marks the connection `reconnect` and syncing stops until the user connects again. Rate limits, 5xx and network failures back off from 1 minute, doubling to 6 hours. Clients can see a connection's account, status and last update, never its secrets; they can no longer delete the row directly.
- **The connect flow is bound to the browser and the user.** `calendar-connect` start keeps a PKCE verifier under the sha256 of a random `state`. Google returns the browser to the app's `/me/calendar`, which finishes only if the `state` matches the one this tab kept in `sessionStorage`; the server then checks the state belongs to the signed-in caller and is under 10 minutes old, and exchanges the code with the client secret and the verifier. The redirect URI is on the app's own domain, which Google's verification needs. The function reads once as the caller first, so an unfinished two-step sign in cannot link an account.
- **Disconnect cleans up.** It deletes the Potluck calendar, revokes the token and deletes the row (a trigger drops the Vault secret, items cascade). Closing the account does the same, best effort.
- **Off until a person sets it up.** `app_config.google_calendar_sync` is off by default and the client id and secret are edge function secrets. Off means no Connect button, `start` answers `calendar_not_configured`, and the cron does nothing; existing connections stay, can still disconnect, and resume when it is back on. The feed needs no credentials and is always there.

## Consequences

- Google users see a new plan, a change or a call off within about a minute. Feed subscribers still depend on their app's refresh schedule.
- A plan the user declined now leaves the feed too. A maybe shows as tentative in both.
- `calendar_connections` serves both directions now. The busy-time import, if built, has to ask for its own read scope on the same row and keep using `access_token_secret_id` or move to the refresh token kept here.
- Google may class `calendar.app.created` as a sensitive scope. Until the consent screen is verified, only test users can connect (up to 100) and Google shows an unverified app warning.
- One more cron job (every minute, a single indexed query when idle) and two edge functions. Each sync run costs one token refresh and one calendar check plus one call per changed plan, well inside the free Google Calendar API quota and Supabase's free function invocations.
- The provider code is tested against an in-memory Google built from the documented API contract (`_shared/calendar/fake-google.ts`), not against a real account. The first real connect is the first end to end check.
- The "Group:" line Potluck adds to an event's description is English in Google, as it already was in the feed. Titles, descriptions and places are what the plan says.
