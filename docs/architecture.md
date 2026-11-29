# Architecture

Potluck is a static web app (installable PWA) backed entirely by Supabase. There is no application server: the client talks to Supabase directly and Postgres Row Level Security is the authorization layer.

## System context

Who talks to Potluck and what Potluck talks to.

```mermaid
flowchart LR
  member(["Group member<br/>splits costs, plans events"])
  guest(["Invitee<br/>opens an invite link"])
  calendar(["Calendar app<br/>subscribes to an .ics feed"])
  gcal[("Google Calendar API<br/>the Potluck calendar")]

  subgraph potluck["Potluck"]
    web["Web app (PWA)"]
    backend["Supabase project"]
  end

  frankfurter[("Frankfurter API<br/>ECB reference rates")]
  pushsvc[("Browser push services<br/>FCM, Mozilla, Apple")]
  smtp[("Resend SMTP<br/>auth emails")]

  member --> web
  guest --> web
  calendar -->|"GET ics-feed?token="| backend
  web --> backend
  backend -->|daily| frankfurter
  backend -->|web push, VAPID| pushsvc
  backend --> smtp
  backend -->|"OAuth, events push"| gcal
  pushsvc --> member
```

## Containers

There is no application server. The browser loads static files from Cloudflare and then talks to Supabase directly with the publishable key and the user's JWT.

```mermaid
flowchart TB
  user(["Browser"])

  subgraph cf["Cloudflare Workers (static assets)"]
    assets["apps/web dist<br/>index.html, JS, service worker<br/>SPA fallback for unknown paths"]
  end

  subgraph sb["Supabase"]
    auth["Auth (GoTrue)<br/>email + password, magic link"]
    rest["PostgREST<br/>tables + RPCs in public"]
    rt["Realtime<br/>postgres_changes"]
    storage["Storage<br/>avatars, group-covers, receipts"]
    edge["Edge Functions (Deno)<br/>notify, fx-sync, ics-feed, delete-account,<br/>mfa-recover, cancel-email-change,<br/>receipts-sweep, calendar-connect, calendar-sync"]
    subgraph pg["Postgres 17"]
      public["public schema<br/>tables, RLS, definer RPCs"]
      private["private schema<br/>policy helpers, triggers, jobs"]
      cron["pg_cron"]
      net["pg_net"]
      vault["Vault<br/>project_url, edge_secret"]
    end
  end

  user -->|HTTPS| assets
  user -->|supabase-js| auth
  user -->|supabase-js| rest
  user -->|websocket| rt
  user -->|upload, signed URL| storage
  user -->|"POST delete-account, mfa-recover (JWT)"| edge
  rest --> public
  public --> private
  rt --> public
  cron --> private
  private --> net
  net -->|"x-potluck-secret"| edge
  vault -.-> net
  edge -->|service role| rest
```

## Packages

A native app (Expo) is planned. Everything below the screens is shared:

| Package           | Purpose                                                                                                                    | Platform     |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------- | ------------ |
| `packages/core`   | split math, rounding, debt simplification, slot ranking and heat levels, recurrence dates, role checks, validation schemas | any (no DOM) |
| `packages/api`    | typed Supabase client, generated DB types, TanStack Query options                                                          | any (no DOM) |
| `packages/tokens` | design tokens as TS                                                                                                        | any          |
| `packages/i18n`   | strings, money/date formatting via `Intl`                                                                                  | any          |
| `packages/ui`     | web React components                                                                                                       | web          |
| `apps/web`        | web screens and routing                                                                                                    | web          |

### Package dependencies

Arrows point from a package to what it imports. Shared packages never import `@potluck/ui`, `@potluck/web` or `react-dom`; ESLint (`no-restricted-imports`, `no-restricted-globals` for `window`, `document`, `localStorage`) and a DOM-free `lib` in their tsconfig enforce it.

```mermaid
flowchart BT
  core["@potluck/core<br/>zod, date-fns-tz"]
  i18n["@potluck/i18n<br/>Intl only"]
  tokens["@potluck/tokens"]
  api["@potluck/api<br/>supabase-js, TanStack Query"]
  ui["@potluck/ui<br/>React DOM"]
  web["@potluck/web<br/>Vite, TanStack Router"]
  native["apps/native (planned, Expo)"]

  i18n --> core
  ui --> tokens
  web --> core
  web --> i18n
  web --> tokens
  web --> api
  web --> ui
  native -.-> core
  native -.-> i18n
  native -.-> tokens
  native -.-> api

  classDef shared fill:#eef6ee,stroke:#4a7a4a,color:#1d1a16
  classDef webonly fill:#f6eee6,stroke:#8a5a2a,color:#1d1a16
  class core,i18n,tokens,api shared
  class ui,web webonly
```

`packages/api` does not depend on `core`: it only knows the database types. Packages export TypeScript source (`"exports": { ".": "./src/index.ts" }`), so there is no build step between them; Vite and Vitest compile them on the fly.

## Ground rules

- Money is stored as integer minor units (`bigint` cents). Never floats.
- Every multi-row write (expense + splits, settle up, accept invite, lock event) goes through a `security definer` RPC that re-checks membership, so it is atomic and the same for every client.
- Timestamps are `timestamptz` (UTC). Clients render in the viewer's timezone (`profiles.timezone`).
- Migrations are additive. Native clients lag behind, so an RPC that needs a breaking change gets a `_v2` name instead.
- RLS is on for every table in `public`. Every policy has pgTAP coverage in `supabase/tests/`.
- Views use `security_invoker = true`.
- Helper functions used inside policies are `security definer`, `stable`, `set search_path = ''`, and live in a `private` schema so they are not exposed over the API.

## Schema (public)

The ER diagrams below are drawn from the migrations and split in three so they stay readable. Columns are trimmed to keys and the ones that matter for behavior; the lists after the diagrams have the rest. `profiles` and `groups` appear in more than one diagram.

### Diagram: identity, social and groups

```mermaid
erDiagram
  AUTH_USERS |o--|| profiles : "trigger creates (not for placeholders)"
  profiles ||--o| placeholders : "placeholder details"
  groups ||--o{ placeholders : "saved seats"
  profiles ||--o{ friend_invites : creates
  profiles ||--o{ friendships : "has (both directions)"
  profiles ||--o{ blocks : blocks
  profiles ||--o{ reports : files
  groups |o--o{ reports : "about"
  profiles ||--o{ group_members : joins
  groups ||--|{ group_members : has
  groups ||--o{ group_invites : has
  profiles |o--o{ group_invites : creates

  AUTH_USERS {
    uuid id PK
    text email
  }
  profiles {
    uuid id PK "auth.users id, or a placeholder's own"
    bool is_placeholder "no account (ADR 19)"
    text display_name "1..80 chars"
    text avatar_path
    text timezone "IANA, default UTC"
    char3 default_currency
    text locale
    timestamptz deleted_at "tombstone"
  }
  placeholders {
    uuid profile_id PK, FK
    uuid group_id FK
    text email "invite address, members see email_hint"
    uuid created_by FK
    timestamptz invited_at
    timestamptz reminded_at "one reminder"
  }
  friend_invites {
    uuid id PK
    text code UK
    uuid created_by FK
    text email "null: personal link"
    int max_uses
    int uses
  }
  friendships {
    uuid user_id PK, FK
    uuid friend_id PK, FK
  }
  blocks {
    uuid blocker_id PK, FK
    uuid blocked_id PK, FK
  }
  reports {
    uuid id PK
    uuid reporter_id FK
    uuid subject_user_id FK
    uuid group_id FK
    text reason
  }
  groups {
    uuid id PK
    text name
    char3 currency "locked once money exists"
    bool simplify_debts
    bool members_can_invite
    bool is_direct "hidden 1:1 group"
    uuid created_by FK
    timestamptz archived_at
  }
  group_members {
    uuid group_id PK, FK
    uuid user_id PK, FK
    group_role role "exactly one owner"
    timestamptz joined_at
  }
  group_invites {
    uuid id PK
    uuid group_id FK
    text code UK "url-safe, 10..64"
    text email "optional binding"
    uuid placeholder_id FK "claim link"
    group_role role "never owner"
    int max_uses
    int uses
    timestamptz expires_at
    timestamptz revoked_at
  }
```

### Diagram: money

```mermaid
erDiagram
  groups ||--o{ expenses : has
  groups ||--o{ settlements : has
  groups ||--o{ recurring_expenses : has
  expenses ||--|{ expense_splits : "split into"
  expenses ||--|{ expense_payers : "paid by"
  expenses ||--o{ expense_items : "itemized as"
  profiles ||--o{ expense_splits : owes
  profiles ||--o{ expense_payers : paid
  profiles ||--o{ expenses : "paid_by (largest payer)"
  profiles ||--o{ settlements : "from_user, to_user"
  recurring_expenses |o--o{ expenses : materializes
  events |o--o{ expenses : "event_id"
  fx_rates }o..o{ expenses : "rate snapshot"

  groups {
    uuid id PK
    char3 currency
  }
  profiles {
    uuid id PK
  }
  events {
    uuid id PK
  }
  expenses {
    uuid id PK
    uuid group_id FK
    uuid event_id FK
    text description
    bigint amount_cents "minor units, > 0"
    char3 currency
    numeric fx_rate "24,12, into group currency"
    uuid paid_by FK "largest payer, restrict"
    split_type split_type
    bool is_refund "signs flip in balances"
    bigint tax_cents "by item, as entered"
    bigint tip_cents
    bigint discount_cents
    date spent_at
    text receipt_path "group_id/..."
    uuid recurring_id FK
    uuid created_by FK
    timestamptz deleted_at "soft delete"
  }
  expense_splits {
    uuid expense_id PK, FK
    uuid user_id PK, FK "restrict"
    bigint share_cents "sum = amount_cents"
    numeric weight "percent or shares, display"
    bigint adjustment_cents "adjustment split, +/-"
  }
  expense_payers {
    uuid expense_id PK, FK
    uuid user_id PK, FK "restrict"
    bigint paid_cents "sum = amount_cents"
  }
  expense_items {
    uuid expense_id PK, FK
    smallint position PK
    text description
    bigint amount_cents
    uuid_array user_ids
  }
  expense_attachments {
    uuid expense_id PK, FK
    smallint position PK "0 to 4"
    uuid group_id FK
    text path "group_id/..., receipts bucket"
    text content_type
    uuid uploaded_by FK
  }
  recurring_expenses {
    uuid id PK
    uuid group_id FK
    bigint amount_cents
    char3 currency
    uuid paid_by FK
    split_type split_type
    jsonb splits "create_expense format"
    jsonb payers "several payers, or null"
    jsonb items "by-item bill, or null"
    recurrence recurrence
    date next_run_on
    smallint anchor_day
    bool active
  }
  settlements {
    uuid id PK
    uuid group_id FK
    uuid from_user FK "payer, restrict"
    uuid to_user FK "restrict"
    bigint amount_cents
    char3 currency
    numeric fx_rate
    timestamptz settled_at
    timestamptz deleted_at
  }
  fx_rates {
    char3 base PK
    char3 quote PK
    date day PK
    numeric rate "1 base = rate quote"
  }
```

The `group_balances` view (`security_invoker`) sums `expenses`, `expense_payers`, `expense_splits` and `settlements` into `(group_id, user_id, net_cents)`.

### Diagram: plans, feed and platform

```mermaid
erDiagram
  groups ||--o{ events : has
  events ||--o{ availability : collects
  events ||--o{ availability_requests : sends
  events ||--o{ event_rsvps : collects
  events |o--o{ comments : "event_id"
  expenses |o--o{ comments : "expense_id"
  groups ||--o{ comments : "group_id (derived)"
  groups ||--o{ activity : feed
  profiles ||--o{ availability : paints
  profiles ||--o{ event_rsvps : answers
  profiles ||--o{ busy_blocks : imports
  profiles ||--o{ calendar_connections : links
  calendar_connections ||--o{ calendar_sync_items : pushed
  profiles ||--o{ calendar_oauth_states : connecting
  profiles ||--o| calendar_feed_tokens : owns
  profiles ||--o{ notifications : receives
  profiles ||--o{ push_tokens : registers
  events ||--o{ event_guest_links : shares
  event_guest_links ||--o{ event_guests : admits
  event_guests ||--o{ event_guest_availability : paints
  profiles ||--o{ notification_prefs : chooses

  groups {
    uuid id PK
  }
  profiles {
    uuid id PK
  }
  expenses {
    uuid id PK
  }
  events {
    uuid id PK
    uuid group_id FK
    text title
    event_status status "polling, scheduled, cancelled, done"
    text timezone "IANA zone of the grid"
    date window_start "max 62 days"
    date window_end
    int day_start_minute
    int day_end_minute
    int slot_minutes "15, 30 or 60"
    int duration_minutes
    int min_attendees
    timestamptz starts_at
    timestamptz ends_at
    timestamptz reminder_sent_at
  }
  availability {
    uuid event_id PK, FK
    uuid user_id PK, FK
    timestamptz slot_start PK "UTC cell start"
    availability_level level "yes or maybe"
  }
  event_guest_links {
    uuid id PK
    uuid event_id FK
    uuid group_id FK
    text code UK "16 url-safe chars"
    int max_guests "1 to 100"
    timestamptz expires_at "24h, 7d or 30d"
    timestamptz revoked_at
  }
  event_guests {
    uuid id PK
    uuid link_id FK
    uuid event_id FK
    text display_name "1 to 40 chars"
    bytea token_hash "sha256, never readable"
  }
  event_guest_availability {
    uuid guest_id PK, FK
    timestamptz slot_start PK
    uuid event_id FK
    availability_level level
  }
  availability_requests {
    uuid event_id PK, FK
    uuid user_id PK, FK
    uuid requested_by FK
    timestamptz responded_at
  }
  event_rsvps {
    uuid event_id PK, FK
    uuid user_id PK, FK
    rsvp_status status
  }
  busy_blocks {
    bigint id PK
    uuid user_id FK
    timestamptz starts_at
    timestamptz ends_at
    text source
  }
  calendar_connections {
    uuid id PK
    uuid user_id FK
    text provider "google or microsoft"
    text status "active or reconnect"
    text calendar_id "the remote Potluck calendar"
    bigint sync_version "bumped by triggers"
    bigint synced_version "last finished run"
    uuid refresh_token_secret_id "Vault id"
  }
  calendar_sync_items {
    uuid connection_id PK, FK
    uuid event_id PK "no FK on purpose"
    text remote_id
    text content_hash
  }
  calendar_oauth_states {
    text state_hash PK "sha256 of the OAuth state"
    uuid user_id FK
    text code_verifier "PKCE"
  }
  calendar_feed_tokens {
    uuid user_id PK, FK
    text token UK "32+ chars"
  }
  comments {
    uuid id PK
    uuid group_id FK
    uuid expense_id FK
    uuid event_id FK
    uuid author_id FK
    text body
    timestamptz deleted_at
  }
  activity {
    uuid id PK
    uuid group_id FK
    uuid actor_id FK
    text verb
    uuid subject_id
    jsonb data
  }
  notifications {
    uuid id PK
    uuid user_id FK
    text type
    jsonb data
    timestamptz read_at
    text_array channels "push, email"
  }
  notification_prefs {
    uuid user_id PK, FK
    text category PK
    bool push "null = default"
    bool email "null = default"
  }
  push_tokens {
    uuid user_id PK, FK
    text token PK
    push_platform platform
    jsonb subscription "web push"
  }
  app_config {
    text key PK
    jsonb value
  }
```

### Enums

- `group_role`: `owner`, `admin`, `member`
- `split_type`: `equal`, `exact`, `percent`, `shares`, `adjustment`, `itemized`
- `event_status`: `polling`, `scheduled`, `cancelled`, `done`
- `availability_level`: `yes`, `maybe`
- `rsvp_status`: `going`, `maybe`, `declined`
- `push_platform`: `web`, `ios`, `android`
- `recurrence`: `weekly`, `biweekly` (every 2 weeks), `monthly`, `yearly`
- `group_type`: `home`, `trip`, `couple`, `other`

### Identity and social

- `profiles`: `id uuid pk` (the `auth.users` id), `is_placeholder bool default false`, `display_name text not null`, `avatar_path text`, `timezone text default 'UTC'`, `default_currency char(3) default 'USD'`, `locale text default 'en'`, `deleted_at timestamptz`, timestamps. Created by trigger on `auth.users` insert. A placeholder ([ADR 19](adr/0019-placeholder-members-and-claiming.md)) is a profile with no auth user, made by `add_placeholder_member`; since it cannot have a foreign key to `auth.users`, two triggers stand in for one: a real profile needs an auth user (`profile_without_account`), and deleting an auth user deletes its profile.
- `placeholders`: `profile_id pk → profiles`, `group_id → groups` (cascade), `email text?` (lower case; members read only the generated `email_hint`, `s***@example.com`), `created_by`, `created_at`, `invited_at`, `invites_sent`, `reminded_at`. One row per placeholder, for the one group it belongs to. A group delete takes its placeholders' profiles along (deferred trigger).
- `friend_invites`: `id`, `code text unique`, `created_by`, `email text?` (bound, single use, 30 days) or null with `max_uses` null (the personal link), `uses`, `expires_at`, `revoked_at`. Read and revoked by their creator only; written by `my_friend_link` and `create_friend_invite`.
- `friendships`: `(user_id, friend_id)` pk, `created_at`. Stored both directions. Created when two users share a group or by accepting a friend invite.
- `blocks`: `(blocker_id, blocked_id)` pk.
- `reports`: `id`, `reporter_id`, `subject_user_id?`, `group_id?`, `reason text`, `created_at`.

### Groups

- `groups`: `id`, `name text not null`, `emoji text`, `color text`, `cover_path text`, `currency char(3) not null default 'USD'`, `simplify_debts bool default true`, `members_can_invite bool default true`, `is_direct bool default false` (a hidden 2-person group used for 1:1 expenses between friends), `created_by`, timestamps, `archived_at`, `default_split jsonb` (where new expenses start, `{split_type: equal | percent | shares, splits: [{user_id, weight}]}`; written only by `set_default_split`), `type group_type default 'other'`, `starts_on date`, `ends_on date` (trip dates, both optional, `ends_on >= starts_on`), `deleted_at`, `deleted_by` (set by `delete_group`; a deleted group is hidden from everyone until `restore_group`, and purged after 30 days, [ADR 20](adr/0020-group-types-restorable-deletes-and-shared-notes.md)).
- `group_members`: `(group_id, user_id)` pk, `role group_role not null default 'member'`, `joined_at`. Exactly one `owner` per group (partial unique index).
- `group_whiteboards`: `group_id` pk, `body text` (up to 10000 characters), `version int`, `updated_by`, `updated_at`. The group's shared notes. Members read (live over realtime); written only by `save_group_whiteboard`.
- `group_invites`: `id`, `group_id`, `code text unique` (url-safe, 10+ chars), `email text?`, `role group_role default 'member'` (cannot be owner), `max_uses int?`, `uses int default 0`, `expires_at timestamptz?`, `created_by`, `revoked_at`, `placeholder_id uuid?` (a claim link: accepting it hands that placeholder to the account, single use, bound to the placeholder's email when it has one).

### Money

- `expenses`: `id`, `group_id not null`, `event_id?`, `description text not null`, `amount_cents bigint > 0`, `currency char(3)`, `fx_rate numeric(24,12) default 1` (rate into the group currency, snapshotted at creation), `paid_by uuid` (whoever paid the most, ties to the smaller id; kept for older clients), `split_type`, `category text`, `notes text`, `spent_at date default current_date`, `receipt_path text`, `recurring_id?`, `created_by`, timestamps, `deleted_at` (soft delete, restorable), `is_refund bool default false` (money coming back: the payers received it), `tax_cents`, `tip_cents`, `discount_cents` (by-item expenses, as entered).
- `expense_splits`: `(expense_id, user_id)` pk, `share_cents bigint not null`, `weight numeric` (percent or share count, for display), `adjustment_cents bigint` (adjustment splits). Constraint (deferred, via trigger): splits sum to `amount_cents`.
- `expense_payers`: `(expense_id, user_id)` pk, `paid_cents bigint > 0`, in the expense currency. Every expense has at least one row (backfilled from `paid_by`; a trigger keeps a single payer in step with `paid_by` and `amount_cents`, so writers that only know `paid_by` stay correct). Constraint (deferred, via trigger): payers sum to `amount_cents` (`payers_sum_mismatch`). Members read; writes only through the expense RPCs.
- `expense_items`: `(expense_id, position)` pk, `description`, `amount_cents`, `user_ids uuid[]`. A by-item bill as entered, so editing reopens it; the shares stay in `expense_splits`. Members read; written and dropped by `save_expense` together with the split.
- `expense_attachments`: `(expense_id, position)` pk (0 to 4: five files at most), `group_id`, `path` (in the `receipts` bucket, must start with `<group_id>/`), `content_type` (png, jpeg, webp, heic or pdf), `uploaded_by`, `created_at`. Receipts, photos and PDFs on an expense, in order; the first is also `expenses.receipt_path`, which older clients still read and write (a trigger mirrors their writes into the list). Members read; written only by `set_expense_attachments` and that trigger. See [ADR 21](adr/0021-receipt-scanning-and-attachments.md) and [receipts](receipts.md).
- `recurring_expenses`: template rows (`group_id`, `description`, `amount_cents`, `currency`, `paid_by`, `payers jsonb` (null when one person pays), `split_type`, `splits jsonb`, `items jsonb` with `tax_cents`, `tip_cents`, `discount_cents` (a by-item bill as entered, null otherwise; `splits` then holds the shares worked out from it), `recurrence`, `next_run_on date`, `anchor_day smallint` (day of month monthly and yearly ones repeat on; null falls back to the first posted expense's day), `active bool`, `notes` (copied to every posted expense)). `private.recurring_heads_ups (recurring_id, posts_on, user_id)` records who heard about which occurrence. A `pg_cron` job materializes due rows into `expenses` daily; changing a template only changes the copies still to come ([ADR 14](adr/0014-editable-recurring-templates.md)).
- `settlements`: `id`, `group_id`, `from_user`, `to_user`, `amount_cents > 0`, `currency`, `fx_rate`, `note`, `settled_at`, `created_by`, `deleted_at` (soft delete, restorable). A payment with a picked day is stored at noon of that day in the recorder's time zone (their profile) and keeps that day's rate.
- `payment_methods`: `(user_id, kind)` pk, `kind` (`paypal`, `venmo`, `cashapp`, `revolut`, `monzo`, `upi`, `interac`, `bank`), `handle` (normalized, checked by `private.valid_payment_handle`, same rules as `isValidHandle` in `packages/core`), timestamps. The owner writes; people who share a group with the owner (and no block between them) read. Cleared when the account closes. See [ADR 15](adr/0015-payment-links-and-cross-group-settle.md).
- `debt_reminders`: `id`, `group_id`, `from_user` (the person owed, who sent it), `to_user` (who owes), `amount_cents`, `currency`, `note` (optional, 280 characters), `sent_on date` (UTC), unique `(from_user, to_user, sent_on)`: one reminder a day per pair, whichever group the debt is in. Written only by `remind_debt`; the two people read.
- `fx_rates`: `(base, quote, day)` pk, `rate numeric(24,12)`, index on `(quote, day desc)` for the currency picker. Filled by the `fx-sync` edge function (Frankfurter API, free, no key), which stores cross rates with 12 decimals so weak currencies (IDR, KRW) keep at least 8 significant digits.
- View `group_balances` (`security_invoker`): `group_id`, `user_id`, `net_cents` (positive = is owed), in group currency.
- View `expense_ledger` (`security_invoker`): one row per live expense and person, `group_id`, `expense_id`, `user_id`, `spent_at`, `category`, `currency` (the group's), `total_cents`, `paid_cents`, `share_cents`, all in group currency by the same convert-once and largest-remainder rules as `group_balances`. Summing `paid_cents - share_cents` over a group gives the expense part of each balance. Payers come from `expense_payers` (spread by what each paid) and a refund flips `total_cents`, `paid_cents` and `share_cents`, as in `group_balances`. Totals and charts read it.

### Plans

- `events`: `id`, `group_id`, `title`, `description`, `location`, `emoji`, `status event_status default 'polling'`, `window_start date`, `window_end date`, `day_start_minute int default 480`, `day_end_minute int default 1320`, `slot_minutes int default 30`, `duration_minutes int default 120`, `min_attendees int default 2`, `starts_at timestamptz?`, `ends_at timestamptz?`, `rsvp_deadline timestamptz?`, `created_by`, timestamps.
- `availability`: `(event_id, user_id, slot_start)` pk, `level availability_level`.
- `availability_requests`: `(event_id, user_id)` pk, `requested_by`, `requested_at`, `responded_at`.
- `event_rsvps`: `(event_id, user_id)` pk, `status rsvp_status`, `updated_at`.
- `calendar_connections`: one linked calendar account per user and provider (`google`; `microsoft` is allowed by the check but has no adapter). Calendar sync ([ADR 23](adr/0023-calendar-sync-to-google-and-feeds.md)) adds `status` (`active`, or `reconnect` once the provider refused the refresh token), `calendar_id` (the Potluck calendar it made), the dirty counter `sync_version` / `synced_version`, `lease_until`, and the backoff `retry_at`, `failures`, `last_error`. Only the refresh token is kept, in Vault (`calendar_refresh:<id>`); a delete trigger drops it. Owners read `id, user_id, provider, account_email, status, last_synced_at, created_at`; nobody deletes the row directly (disconnect goes through `calendar-connect`). The busy-time import that the table was first made for (`calendar_import`, `busy_blocks`) is still off.
- `calendar_sync_items`: what sync last pushed per connection and plan (`remote_id`, `content_hash`). No foreign key to `events`, so a deleted plan still has the remote id its delete needs. Service role only.
- `calendar_oauth_states`: one pending connect (sha256 of the OAuth `state`, the PKCE verifier), valid 10 minutes, single use, purged after an hour. Service role only.
- `busy_blocks`: `(user_id, starts_at, ends_at, source)`; imported busy time, shown as hatched cells on the availability grid.
- `event_guest_links`: `id`, `event_id`, `group_id`, `code text unique` (16 url-safe chars), `created_by`, `max_guests int` (1 to 100), `expires_at`, `revoked_at`, `created_at`. Shareable links that let people without an account answer one polling plan ([ADR 16](adr/0016-guest-availability-links.md)).
- `event_guests`: `id`, `link_id`, `event_id`, `group_id`, `display_name` (1 to 40 characters after `private.clean_guest_name` drops invisible characters and collapses whitespace), `token_hash bytea` (sha256 of the token the guest's browser keeps; unique per link, never readable by clients), `saves` and `saves_window_start` (rate limit), `removed_at` (the organizer removed the answer; members no longer see the row and the token is refused), timestamps.
- `event_guest_availability`: `(guest_id, slot_start)` pk, `event_id`, `level`. Same shape as `availability`.

### Quick polls

Availability polls that need no account, group or event ([ADR 22](adr/0022-quick-polls-without-accounts.md)). Clients read and write none of these tables; RLS is on with no policies and `anon` and `authenticated` hold no grants.

- `quick_polls`: `id`, `code text unique` (16 url-safe chars), `title` (null, or 1 to 80 characters cleaned like guest names; the client shows a default for null), `timezone`, `window_start`, `window_end` (1 to 14 days, both included), `day_start_minute`, `day_end_minute`, `slot_minutes` (30 or 60), `duration_minutes` (15 to 1440), `names_required bool default true`, `max_people int default 10` (2 to 15), `creator_token_hash bytea` (sha256 of the creator's token), `expires_at`, `closed_at`, `created_at`.
- `quick_poll_answers`: `id`, `poll_id`, `seat int` (1, 2, 3... in answer order, unique per poll, never reused), `display_name` (1 to 40 characters after `private.clean_guest_name`; null when the poll does not ask for names), `token_hash bytea` (sha256 of the token the answering browser made; unique per poll; the creator's answer reuses `creator_token_hash`), `saves` and `saves_window_start` (rate limit), timestamps.
- `quick_poll_slots`: `(answer_id, slot_start)` pk, `level`. Same shape as `availability`.
- `private.quick_poll_creates`: `creator_hash` (sha256 of the first `x-forwarded-for` entry, null without one), `created_at`. One row per poll made, kept an hour, for the create rate limit; deleting a poll leaves its row.
- Screens: `/poll` makes a poll and `/p/<code>` shows it (`apps/web/src/features/quick-polls`), both open signed in or out. Results refresh by polling the preview (every 15 seconds while the tab is visible, and on focus): `anon` reads no tables, so there is no Realtime. `/p/*` is kept out of search engines by a robots meta tag and an `X-Robots-Tag` header (`apps/web/public/_headers`).

### Feed, notifications, platform

- `activity`: `id`, `group_id`, `actor_id`, `verb text` (`expense.created`, `settlement.created`, `member.joined`, `event.scheduled`, ...), `subject_id uuid`, `data jsonb`, `created_at`. Written by triggers.
- `comments`: `id`, `expense_id?`, `event_id?`, `settlement_id?` (exactly one of the three), `author_id`, `body`, `created_at`, `deleted_at`.
- `notifications`: `id`, `user_id`, `type text`, `data jsonb`, `read_at`, `created_at`, `channels text[]` (where it went besides the inbox: `push`, `email`; set by a trigger).
- `notification_prefs`: `(user_id, category)` pk, `push bool?`, `email bool?` (null = the category default), `updated_at`. Only settings someone changed; categories and their defaults live in `private.notification_categories`, the type to category map in `private.notification_types` ([ADR 11](adr/0011-notification-prefs-and-email.md)).
- `push_tokens`: `(user_id, token)` pk, `platform push_platform`, `subscription jsonb` (web push), `last_seen_at`.
- `app_config`: `key text pk`, `value jsonb` (feature flags, `min_client_version` per platform). Readable by everyone.
- `calendar_feed_tokens`: `user_id pk`, `token text unique` (32+ chars), `created_at`. The only credential for the `ics-feed` URL. Owners can read their row; nobody writes it directly.

## Roles

| Permission                                          | Owner | Admin                          | Member                                         |
| --------------------------------------------------- | ----- | ------------------------------ | ---------------------------------------------- |
| Add/edit own expenses, availability, RSVP, comments | yes   | yes                            | yes                                            |
| Create events, request availability                 | yes   | yes                            | yes                                            |
| Lock / cancel an event                              | yes   | yes                            | creator only                                   |
| Create guest links                                  | yes   | yes                            | yes                                            |
| Turn off a guest link                               | yes   | yes                            | link or plan creator                           |
| Remove a guest's answer                             | yes   | yes                            | plan creator only                              |
| Edit/delete others' expenses                        | yes   | yes                            | no                                             |
| Record a payment between two other members          | yes   | yes                            | no                                             |
| Edit/delete/restore a payment you were not part of  | yes   | yes                            | no                                             |
| Create invites                                      | yes   | yes                            | if `members_can_invite`                        |
| Create admin invites                                | yes   | no                             | no                                             |
| Remove members, change roles                        | yes   | admins can manage members only | no                                             |
| Edit group settings                                 | yes   | yes                            | no                                             |
| Delete group, transfer ownership                    | yes   | no                             | no                                             |
| Restore a deleted group, edit the group notes       | yes   | yes                            | yes                                            |
| Add someone not on Potluck yet                      | yes   | yes                            | if `members_can_invite`                        |
| Remind them (once)                                  | yes   | yes                            | yes                                            |
| Rename them                                         | yes   | yes                            | if `members_can_invite`, or whoever added them |
| Change their email                                  | yes   | yes                            | whoever added them                             |
| Remove them (balance zero)                          | yes   | yes                            | whoever added them                             |

A placeholder is always a plain member and can never be made admin or owner (`placeholder_member`). A member cannot leave or be removed while their `net_cents` in that group is non-zero. "Own" expenses are the ones you created or paid (any part of). Any member may save the group's default split.

`create_invite` is the source of truth for admin invites: only the owner can mint them, and `can()` in `packages/core/src/roles` applies the same rule.

## RPCs

| Function                                                                                                                                            | Notes                                                                                                                                                                                                                                                                                                                    |
| --------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `create_group(name, emoji, color, currency)`                                                                                                        | creator becomes owner                                                                                                                                                                                                                                                                                                    |
| `create_group_v2(name, emoji, color, currency, type, starts_on, ends_on)`                                                                           | v1 plus the group type and trip dates (kept for trips only)                                                                                                                                                                                                                                                              |
| `delete_group(group_id)` / `restore_group(group_id)` → group                                                                                        | owner deletes (settled groups only); any member restores within 30 days                                                                                                                                                                                                                                                  |
| `my_deleted_groups()` → rows `(id, name, emoji, color, type, cover_path, deleted_at, deleted_by, purge_after, member_count)`                        | the caller's deleted groups that can still be restored, newest first                                                                                                                                                                                                                                                     |
| `save_group_whiteboard(group_id, body, base_version)` → whiteboard row                                                                              | saves the shared notes on top of the version the editor started from; logged as `group.notes_updated`                                                                                                                                                                                                                    |
| `create_invite(group_id, role, max_uses, expires_at, email)` → invite                                                                               |                                                                                                                                                                                                                                                                                                                          |
| `invite_preview(code)` → group name, emoji, member count, first names                                                                               | callable by `anon`, for the join page                                                                                                                                                                                                                                                                                    |
| `invite_preview_v2(code)` → `invite_preview` plus `placeholder_name`, `email_hint`                                                                  | callable by `anon`; what the join page reads now. Members opening a used link get `valid`; counts and names skip placeholders                                                                                                                                                                                            |
| `add_placeholder_member(group_id, display_name, email?)` → profile id                                                                               | someone not on Potluck yet; makes their claim link and, with an email, the invite email ([ADR 19](adr/0019-placeholder-members-and-claiming.md))                                                                                                                                                                         |
| `update_placeholder(user_id, display_name?, email?)` / `remind_placeholder(user_id)` / `remove_placeholder(user_id)`                                | rename or re-address (fresh link and invite); the one reminder; remove when settled                                                                                                                                                                                                                                      |
| `my_friend_link(rotate)` → code / `create_friend_invite(email)` → invite                                                                            | the personal friend link; a single-use link bound to an email                                                                                                                                                                                                                                                            |
| `friend_invite_preview(code)` → inviter first name, avatar, status                                                                                  | callable by `anon`, for `/friend/<code>`                                                                                                                                                                                                                                                                                 |
| `accept_friend_invite(code)` → friend id / `add_friend(user_id)` / `remove_friend(friend_id)`                                                       | friendships both ways; adding needs a shared group; removing needs a settled 1:1 tab                                                                                                                                                                                                                                     |
| `block_user(user_id)` / `my_blocks()`                                                                                                               | block someone you know and drop the friendship both ways; the blocked list with names. Unblock is a direct delete on `blocks`                                                                                                                                                                                            |
| `can_split_with(person)` → boolean                                                                                                                  | whether a new expense with that person would go in (the friend page turns "Add expense" off); never says why not                                                                                                                                                                                                         |
| `accept_invite(code)` → group_id                                                                                                                    | validates expiry/uses/revoked, adds member, creates friendships                                                                                                                                                                                                                                                          |
| `set_member_role(group_id, user_id, role)` / `remove_member` / `leave_group` / `transfer_ownership`                                                 | role checks per table above                                                                                                                                                                                                                                                                                              |
| `get_or_create_direct_group(friend_id)` → group_id                                                                                                  | 1:1 expenses                                                                                                                                                                                                                                                                                                             |
| `create_expense(payload jsonb)` / `update_expense(id, payload jsonb)`                                                                               | validates splits sum, membership, fx snapshot; ignores the v2 keys                                                                                                                                                                                                                                                       |
| `create_expense_v2(payload jsonb)` / `update_expense_v2(id, payload jsonb)`                                                                         | v1 plus `payers`, `is_refund`, `items` with `tax_cents` / `tip_cents` / `discount_cents` ([ADR 12](adr/0012-several-payers-refunds-and-stored-items.md))                                                                                                                                                                 |
| `set_default_split(group_id, split jsonb)` → jsonb                                                                                                  | any member, from the expense form or group settings; `null` clears; logged as `group.default_split`                                                                                                                                                                                                                      |
| `import_expenses(group_id, rows, source, batch_id, fingerprint)` → `{expenses, payments}`                                                           | any member; up to 5,000 rows (sent here or staged) in one transaction, all or nothing; one `expenses.imported` activity entry ([ADR 18](adr/0018-export-backup-and-import.md))                                                                                                                                           |
| `import_stage(batch_id, group_id, rows)` → rows staged so far                                                                                       | any member; up to 2,000 rows a call into `private.import_rows`, written by the `import_expenses` call that names the batch                                                                                                                                                                                               |
| `export_my_data()` → jsonb                                                                                                                          | the caller's whole account, format `potluck-backup` version 1 ([backup-format.md](backup-format.md))                                                                                                                                                                                                                     |
| `delete_expense(id)` / `restore_expense(id)`                                                                                                        | soft delete                                                                                                                                                                                                                                                                                                              |
| `set_expense_attachments(id, attachments jsonb)` → attachments                                                                                      | replaces an expense's files (uploaded under the group folder, five at most); whoever may edit the expense; one history entry                                                                                                                                                                                             |
| `create_expense_with_attachments(payload, attachments jsonb)` → expense                                                                             | `create_expense_v2` with its files in one transaction; one history entry                                                                                                                                                                                                                                                 |
| `update_recurring_expense(id, payload jsonb)` → template                                                                                            | an admin or anyone it involves (creator, payer, someone in the split); the `create_expense_v2` payload plus `recurrence`, `next_run_on`; only future copies change ([ADR 14](adr/0014-editable-recurring-templates.md))                                                                                                  |
| `skip_recurring_expense(id)` → template                                                                                                             | an admin or anyone it involves; moves `next_run_on` one period on; logged as `recurring.skipped`                                                                                                                                                                                                                         |
| `make_expense_recurring(expense_id, recurrence)` → template                                                                                         | whoever may edit the expense; first copy one period after its date, or the next date still to come                                                                                                                                                                                                                       |
| `settle_up(group_id, to_user, amount_cents, currency, note)`                                                                                        |                                                                                                                                                                                                                                                                                                                          |
| `settle_up_v2(group_id, from_user, to_user, amount_cents, currency, note, settled_on)`                                                              | either direction; between two others for owners and admins; a picked day uses that day's rate                                                                                                                                                                                                                            |
| `settle_up_v3(..., request_id uuid)`                                                                                                                | `settle_up_v2` plus a request key: the same key from the same person returns the first payment (see Request keys)                                                                                                                                                                                                        |
| `update_settlement(id, payload jsonb)` / `restore_settlement(id)`                                                                                   | edit the keys sent; undo `delete_settlement`                                                                                                                                                                                                                                                                             |
| `settle_all(group_id, settled_on, note)` → settlements                                                                                              | records every debt involving the caller in one group                                                                                                                                                                                                                                                                     |
| `friend_balances()` → `(friend_id, group_id, currency, net_cents, archived)`                                                                        | what the caller and each person they share a group with owe each other, per group                                                                                                                                                                                                                                        |
| `settle_with_friend(friend_id, settled_on, note, amounts)` → settlements                                                                            | one payment per picked shared open group (all by default), groups locked in id order                                                                                                                                                                                                                                     |
| `remind_debt(group_id, user_id, note)` → reminder                                                                                                   | once a day per pair; notifies `debt.reminder`                                                                                                                                                                                                                                                                            |
| `simplified_debts(group_id)` → rows `(from_user, to_user, amount_cents)`                                                                            | greedy max-creditor/max-debtor, tie-break by user id                                                                                                                                                                                                                                                                     |
| `set_availability(event_id, slots jsonb)`                                                                                                           | replaces caller's rows for that event, marks request responded                                                                                                                                                                                                                                                           |
| `request_availability(event_id, user_ids uuid[])`                                                                                                   | creates notifications                                                                                                                                                                                                                                                                                                    |
| `best_slots(event_id, limit int default 5)` → `starts_at, ends_at, yes_count, maybe_count, score, missing uuid[]`                                   | score = yes + 0.5 * maybe, a person counts only if available for every slot in the duration, filtered by `min_attendees`, ordered by score desc then earliest                                                                                                                                                            |
| `schedule_event(event_id, starts_at)` / `cancel_event(event_id)`                                                                                    |                                                                                                                                                                                                                                                                                                                          |
| `my_timeline(from, to)`                                                                                                                             | upcoming events across all my groups with my RSVP and request state                                                                                                                                                                                                                                                      |
| `delete_my_account()`                                                                                                                               | anonymizes profile (tombstone name), removes PII, deletes auth user via edge function                                                                                                                                                                                                                                    |
| `create_guest_link(event_id, ttl, max_guests default 10)` → link                                                                                    | `ttl` is `24h`, `7d` or `30d`; any member, polling plans only                                                                                                                                                                                                                                                            |
| `revoke_guest_link(link_id)` → link                                                                                                                 | link creator, plan creator, admins                                                                                                                                                                                                                                                                                       |
| `remove_guest_answer(guest_id)`                                                                                                                     | plan creator or admins; the guest's slots go, their token is blocked, their seat frees up                                                                                                                                                                                                                                |
| `guest_link_preview(code, token default null)` → status, plan window, aggregated heat, the guest's own answer                                       | callable by `anon`, for `/a/<code>`                                                                                                                                                                                                                                                                                      |
| `set_guest_availability(code, name, token, slots)` → `guest_token, saved`                                                                           | callable by `anon`; adds or edits a guest's answer                                                                                                                                                                                                                                                                       |
| `create_quick_poll(payload)` → `code, creator_token, expires_at`                                                                                    | callable by `anon`; see Quick polls below                                                                                                                                                                                                                                                                                |
| `quick_poll_preview(code, token default null)` → status, grid, `is_creator`, every answer                                                           | callable by `anon`                                                                                                                                                                                                                                                                                                       |
| `set_quick_poll_availability(code, name, token, slots)` → `answer_token, saved`                                                                     | callable by `anon`; adds or edits the visitor's answer                                                                                                                                                                                                                                                                   |
| `close_quick_poll(code, token)` / `delete_quick_poll(code, token)`                                                                                  | callable by `anon`; creator token only                                                                                                                                                                                                                                                                                   |
| `search_money(query, in_group, person, from_day, to_day, categories, kinds, before_day, before_at, before_id, max_rows)` → expense and payment rows | live items across the viewer's groups (or one), newest first, keyset paged; see below                                                                                                                                                                                                                                    |
| `deleted_items(in_group, before_at, before_id, max_rows)` → deleted expenses and payments                                                           | most recently deleted first, with `deleted_by` from the feed                                                                                                                                                                                                                                                             |
| `friend_activity(friend, before_at, before_id, max_rows)` → feed rows                                                                               | entries that involve both the viewer and the friend                                                                                                                                                                                                                                                                      |
| `spending_summary(in_group, from_day, to_day, in_currency)` → rows per group, month and category                                                    | the viewer's totals in group currency, or converted into one currency; see below                                                                                                                                                                                                                                         |
| `calendar_events_for(target, since)` → plan rows with the target's own `rsvp`                                                                       | service role only. The one candidate query for the `.ics` feed and Google sync: scheduled, done and cancelled plans starting at or after `since` in groups the target is in now, deleted groups left out                                                                                                                 |
| `calendar_connection_save(target, provider, account_email, refresh_token)` → uuid / `calendar_refresh_token(connection)` → text                     | service role only. Store and read a connection's refresh token in Vault. Saving a different account than before forgets the old calendar and items; saving makes the connection active and dirty                                                                                                                         |
| `calendar_sync_claim(max_count default 20)` → connections / `calendar_sync_finish(connection, version, remote_calendar, outcome, error_code?)`      | service role only. Claim leases dirty active connections for 5 minutes (`skip locked`) and returns the owner's `timezone` and `locale` with each; finish records `ok` (synced up to the claimed version), `retry` (backoff from 1 minute doubling to 6 hours) or `reconnect`; any other outcome raises `invalid_payload` |
| `calendar_feed_token(rotate bool default false)` → text                                                                                             | returns (and creates on first call) the caller's `.ics` feed token; `rotate` issues a new one and breaks old subscriptions                                                                                                                                                                                               |
| `my_notification_prefs()` → rows `(category, push, email, push_allowed, email_allowed)`                                                             | every notification setting with the caller's effective value, in display order                                                                                                                                                                                                                                           |
| `set_notification_pref(category, push?, email?)`                                                                                                    | changes one setting; a null channel is left as it is                                                                                                                                                                                                                                                                     |
| `email_unsubscribe(token, action default 'unsubscribe')` → `{ category, email, subscribed, restored }`                                              | callable by `anon`: the signed token from an email is the credential. `preview` changes nothing, `unsubscribe`, `undo` restores what the unsubscribe changed; `email` is masked                                                                                                                                          |
| `email_outbox_report(batch, delivered, error?, rejected?)`                                                                                          | service role only: `notify` reports each email batch (sent, or back to pending with backoff, failed after 5 attempts)                                                                                                                                                                                                    |
| `create_mfa_recovery_codes()` → setof text                                                                                                          | aal2 only: replaces the caller's two-step recovery codes with ten new ones (`ABCDE-23456`), stored as SHA-256 in `private.mfa_recovery_codes`                                                                                                                                                                            |
| `mfa_recovery_codes_left()` → int                                                                                                                   | how many of the caller's recovery codes are unused                                                                                                                                                                                                                                                                       |
| `mfa_recovery_code_matches(target, code)` → bool / `forget_mfa_recovery_codes(target)`                                                              | service role only, for the `mfa-recover` edge function                                                                                                                                                                                                                                                                   |
| `record_mfa_recover_attempt(target)` → bool                                                                                                         | service role only: records a recovery try, false after five in fifteen minutes per account                                                                                                                                                                                                                               |
| `clear_mfa_recovery_codes()` → int                                                                                                                  | drops the caller's recovery codes once no verified factor is left (after turning two-step sign in off)                                                                                                                                                                                                                   |
| `notify_mfa_recovered(target)`                                                                                                                      | service role only: files an `account.mfa_removed` notice (category `security`: inbox, push, email) after a recovery                                                                                                                                                                                                      |

## Database implementation notes

The schema lives in `supabase/migrations`, pgTAP tests in `supabase/tests` (`pnpm db:test`), demo data in `supabase/seed.sql`. This section records what the migrations do beyond (or differently from) the tables above.

Functions are redefined by later migrations (`settle_up` has three versions). The live definition of every table, policy and function is in [`supabase/schema/current.sql`](../supabase/schema/current.sql), generated by `pnpm gen:schema` and checked in CI; [`agent-map.json`](agent-map.json) lists each RPC with its arguments, grants, error codes and the newest migration that defines it (`definedIn`).

### Errors

Every RPC raises `message = <stable snake_case code>`, `detail = <readable English>`, `errcode = <sqlstate>`. PostgREST returns the code as `message` and the English text as `details`; clients translate the code.

SQLSTATEs:

- `42501`: not signed in, or not allowed.
- `PT404`: not found. PostgREST answers 404. Migrations before `20261105200000_not_found_as_404.sql` show `P0002` (HTTP 500); that migration rewrote every body, so never copy `P0002` from an old file. pgTAP (`01_schema.test.sql`) and `apps/web/src/lib/server-codes.test.ts` fail on it.
- `22023`: invalid input.
- `23514`: business rule.

Where the wording lives (`errorMessage` in `apps/web/src/lib/errors.ts`): the screen's scope first (`expenses.errors.<code>` in `packages/i18n/src/en/money.ts`, `events.errors.<code>` in `en/plans.ts`), then the auth codes, then `errors.codes.<code>` in `en/shell.ts`, then the generic message. `server-codes.test.ts` fails when a code raised in any migration has no wording on any screen or is missing from this list. `docs/agent-map.json` (`errorCodes`) shows, per code, its SQLSTATEs, the functions that raise it and the keys that translate it.

Codes:

- Session and membership: `not_authenticated`, `account_deleted`, `not_a_member`, `not_allowed`, `blocked` (claiming internally; a block is never announced to the person blocked: joining a group or taking a seat across it raises `invite_revoked`, and a 1:1 tab or adding a friend raises `not_a_friend`), `mfa_required` (any request from a session that has not finished two-step sign in, see [Two-step sign in](#two-step-sign-in)), `session_ended` (any request with a token whose session was signed out elsewhere; the app signs that device out).
- Groups and roles: `group_name_required`, `invalid_currency`, `group_currency_locked`, `group_owner_required`, `group_archived` (any write into an archived group: expenses, recurring expenses, payments, plans, availability, comments, RSVPs), `group_has_balances` (deleting a group while anyone, former members included, has a non-zero balance), `member_not_found`, `member_has_balance`, `owner_must_transfer`, `already_owner`, `cannot_change_owner`, `cannot_remove_owner`, `use_transfer_ownership`, `use_leave_group`, `group_deleted` (any RPC on a group in its 30 days after deleting, and inserting expenses or members into it), `group_not_found` (restoring a group that is gone for good), `trip_dates_invalid`, `whiteboard_conflict` (someone saved the notes since the editor loaded them), `whiteboard_too_long`, `direct_group_not_deletable` (a one-on-one tab is never deleted).
- 1:1 tabs and friends: `invalid_friend`, `not_a_friend`, `friend_has_balance` (removing a friend with an open 1:1 balance), `person_not_found` (blocking someone you do not know).
- People not on Potluck yet: `already_member` (adding an email that is already in the group), `profile_without_account`, `placeholder_member` (a placeholder as admin, owner, or in another group), `placeholder_not_found`, `placeholder_claim_conflict` (the account is or was already in the group), `placeholder_exists` (same email waiting in the group), `placeholder_no_email`, `placeholder_already_reminded`, `invalid_name`, `invalid_email`, `too_many_invites` (20 emailed invites a day, 3 addresses per placeholder), `email_not_verified` (claiming, or an email-bound friend link, needs a confirmed email).
- Invites: `direct_group`, `invalid_role`, `invalid_max_uses`, `invalid_expiry`, `invite_not_found`, `invite_expired`, `invite_used_up`, `invite_revoked`, `invite_wrong_email`.
- Expenses: `invalid_payload`, `group_required`, `description_required`, `invalid_amount`, `invalid_receipt_path`, `too_many_attachments`, `attachment_not_found`, `payer_not_in_group`, `fx_rate_unavailable`, `expense_not_found`, `expense_deleted`, `event_not_in_group` (linking an expense to a plan in another group), `split_member_not_in_group` (moving money of someone who left), `invalid_payers`, `payers_sum_mismatch` (what each person paid does not add up to the amount, also from the deferred check), `blocked_person` (a new or restored expense, or an edit, import row or repeating expense, would name two people with a block between them; the detail names nobody. In a 1:1 tab the same refusal is `not_a_friend`).
- Splits: `invalid_splits`, `splits_required`, `splits_sum_mismatch`, `split_amount_required`, `percent_sum`, `invalid_weight`, `zero_shares`, `duplicate_user`, `adjustments_exceed_total`, `negative_share`, `items_required`, `invalid_items`.
- Repeating expenses: `recurring_not_found`, `already_recurring` (the expense is already part of a series), `invalid_next_run` (a next date in the past).
- Payments: `invalid_recipient`, `invalid_parties` (payer and payee must differ), `not_a_party` (a member recording a payment between two others), `note_too_long`, `settlement_not_found`, `settlement_deleted` (editing a deleted payment), `member_not_in_group` (moving the balance of someone who has left), `nothing_owed` and `already_reminded` (reminders, picked groups), `invalid_payment_handle` (payment methods).
- Import: `invalid_import` (not a list of rows, an unknown row kind or source, a row without a date, a rate that is not a positive number, a batch that is gone or someone else's), `fx_rate_out_of_range` (a rate a row brings is outside a fifth to five times the stored rate nearest its day, or there is none to compare with, and the row does not carry `fx_rate_confirmed`), `import_too_large` (more than 5000 rows in one import, 2000 in one call). Every other code `import_expenses` raises is the one `save_expense` or `check_payment` would (`not_a_party` for a payment between two others imported by a plain member), with the hint `import_row:<n>`, the row (from 1) that failed.
- Notifications: `invalid_notification_category`, `invalid_unsubscribe_link`, `notification_setting_required` (changing a required category, i.e. security notices).
- Search and totals: `invalid_date_range` (a `from_day` after `to_day`), `invalid_query` (over 200 characters), `invalid_cursor` (a page cursor missing its day, time or id).
- Plans: `event_not_found`, `event_not_polling`, `event_not_schedulable`, `event_done`, `starts_at_required`, `invalid_slot`, `invalid_slots`, `duplicate_slot`, `rsvp_closed` (RSVP after the event's `rsvp_deadline`).
- Guest links: `invalid_guest_link_ttl`, `invalid_guest_limit`, `guest_link_limit` (20 open links per plan), `guest_removed` (a token whose answer the organizer removed), `guest_link_not_found`, `guest_link_revoked`, `guest_link_expired`, `guest_link_full`, `invalid_guest_name`, `guest_slots_required` (a new guest with no times), `guest_rate_limited`, `guest_not_found`.
- Quick polls: `invalid_quick_poll` (the payload is not an object, or a value has the wrong type), `invalid_quick_poll_title`, `invalid_quick_poll_timezone`, `invalid_quick_poll_window`, `invalid_quick_poll_hours`, `invalid_quick_poll_slot_minutes`, `invalid_quick_poll_duration`, `invalid_quick_poll_ttl`, `invalid_quick_poll_people`, `invalid_quick_poll_name`, `invalid_quick_poll_token` (an answer token missing or outside 16 to 200 characters), `quick_poll_slots_required` (a new answer with no times), `quick_poll_not_found`, `quick_poll_expired`, `quick_poll_closed`, `quick_poll_full`, `quick_poll_rate_limited` (creates or saves).

### RPC details and deviations

- `create_group(name, emoji?, color?, currency?)` returns the `groups` row. Currency defaults to the caller's `default_currency`.
- `create_invite(group_id, role = 'member', max_uses?, expires_at?, email?)` returns the invite row. Members can invite only when `members_can_invite`; only the owner can create `admin` invites; direct and archived groups cannot have invites.
- `invite_preview(code)` returns `group_id, name, emoji, color, cover_path, member_count, first_names text[] (owner first, max 5), status ('valid' | 'expired' | 'revoked' | 'used_up' | 'archived'), is_member`. A signed in visitor who is not a member and has a block, in either direction, with someone in the group sees `revoked`, like a dead link. Seats are neither counted nor named. Unknown codes raise `invite_not_found`. `invite_preview_v2` adds `placeholder_name`, `email_hint` (only while the claim link works) and `email_matches` (signed in on a link bound to an email: whether it is this account's).
- `accept_invite(code)`: already being a member returns the group id without using up the invite. Email-bound invites compare against the auth email, case-insensitive. Archived groups raise `group_archived`; a block between the joiner and anyone in the group raises `invite_revoked`, so the blocked person cannot tell. A claim link (`placeholder_id`) also needs a confirmed email (`email_not_verified`) and then runs `private.claim_placeholder`, archived groups included.
- Claiming (`private.claim_placeholder(placeholder, account, announce)`, [ADR 19](adr/0019-placeholder-members-and-claiming.md)): runs from `accept_invite` and from the `on_auth_user_verified` trigger when an account confirms an email that matches a waiting placeholder (errors there are swallowed, so sign up never fails). Locks the group row `for no key update`, refuses an account that is or was in the group (`placeholder_claim_conflict`) or is blocked there, then, with `potluck.claiming` on, rewrites every column with a foreign key to `profiles` (from the catalog), the ids inside `activity.data`, notification payloads, `groups.default_split`, recurring `splits` / `payers` and `expense_items.user_ids`, befriends the group, deletes the placeholder, logs `member.claimed` and tells the owner, admins and whoever added them (`member.joined`). Amounts never change.
- Placeholders never get push or an inbox: a before insert trigger on `notifications` drops every row for one except `member.added`, which is their invite email, sent to `placeholders.email` with the claim link (`claim_code`). They are skipped by `request_availability`, `best_slots` (`missing`), friendships, `leave_group` (an owner left with only placeholders closes the group) and `delete_my_account` (never an heir).
- `add_placeholder_member(group_id, display_name, email?)`: an email already in the group raises `already_member`; an email of a confirmed, open account that is not in the group adds that account directly (`member.added` to them, logged as added by the caller) instead of a seat, unless a block stands between them and the group, which silently makes a seat. Seat emails are plain ASCII and compared after lower casing A to Z only (`private.ascii_lower`, `private.is_plain_email`; core `asciiLower`, `isPlainEmail`).
- `update_placeholder`: any member who may add people renames a seat; only whoever added it or an admin changes its email (`not_allowed`), never to the address of someone already in the group (`already_member`). The new invite counts toward the daily limit of whoever made the change. A new address revokes the old link, makes a new one (still owned by whoever added the seat), sends a fresh invite, logs `member.invite_changed` and tells whoever added the seat when someone else changed it. A removed seat that the history still names loses its email.
- Payments with a seat: the usual `private.check_payment` rule (a member records only payments they are part of; owners and admins any), so "Sam paid you" is recorded by you and the seat removed once settled. The balances tab offers "Record payment" on a seat's line to whoever it involves and to admins.
- Daily limit: `private.spend_invite_budget` logs every invite email a person sets off (a seat with an email, a seat's new address, an account added by email, a reminder) in `private.invite_sends` and refuses the 21st in a day (`too_many_invites`). The log names no seat and no group it depends on, so removing a seat or deleting a group gives nothing back; the `purge-invite-sends` job drops rows older than a week.
- A seat's invite and reminder are dropped (the reminder still counts as sent) when its email belongs to an account with a block, either way, with whoever sent them (`private.seat_email_blocked`).
- Blocks mute ([ADR 19](adr/0019-placeholder-members-and-claiming.md)): the before insert trigger on `notifications` drops any row whose `actor_id` the recipient has blocked, so nothing the blocked person does reaches the blocker, in shared groups too, except payment notifications (`settlement.*`, since `20261114161054_payments_across_blocks.sql`), so no payment changes without the blocker hearing. Shared groups keep working: their expenses and payments still count, but no new expense may name both of them (`blocked_person`, see "Blocks and expenses" below). The blocked person cannot join the blocker's groups, take a seat there, open a 1:1 tab, accept a friend link or add them back, and is told only what a dead link or a stranger gets. In a 1:1 tab that already exists, `private.freeze_blocked_direct_money` (before triggers on `expenses`, `settlements`, `recurring_expenses`, `comments`) refuses the blocked person's expense and repeating expense writes, and comments there, with `not_a_friend`; the blocker can still edit older expenses and comment, but cannot add a new expense there either, and turning a repeating expense off always works. Payments are mostly left out of the freeze (`20261114161054_payments_across_blocks.sql`): the blocker can record, edit, delete and restore any payment in the tab; the blocked person can record new ones (`import_expenses` included when the file holds only payments) and edit, delete or restore only those they recorded (`created_by`).
- `set_member_role`: admins may change roles of plain members only (including promoting to admin); nobody can grant `owner` here.
- Lock order (deadlock-free only if every function follows it):
  - `remove_member` / `leave_group` lock the group row before reading balances.
  - Every RPC that moves a balance (`create_expense`, `update_expense`, their `_v2` versions, `delete_expense`, `restore_expense`, `settle_up`, `settle_up_v2`, `update_settlement`, `delete_settlement`, `restore_settlement`, `import_expenses`) takes a share lock on the group row first, so nobody leaves between a balance check and a new expense. `set_default_split` moves nothing and takes no lock. The repeating expense RPCs (`update_recurring_expense`, `skip_recurring_expense`, `make_expense_recurring`) move nothing either, but take the same group share lock first so a membership check cannot race a member leaving.
  - `settle_all` and `settle_with_friend` read debts and then pay them, so they lock the group row `for no key update` (every shared group row, in id order, for `settle_with_friend`) before reading any balance. That waits for every share lock above and for another bulk settle, so the debts are read after those commit and the same debt is never paid twice.
  - Always the group row first, then the expense or payment row.
  - `delete_my_account` locks the rows of every group the account is in, in id order, before handing over ownership and removing zero-balance memberships.
  - The recurring expenses job share locks the group rows of every due template, in id order, before touching any template.
- `leave_group`: the owner must transfer first, unless nobody else active is left (they are alone, or only closed accounts remain, which cannot take ownership). Then leaving deletes the group, provided no active person (former members included) has an open balance there (`member_has_balance`); anything left is between the owner and closed accounts.
- `delete_group(group_id)`: owner only. Locks the group row, then refuses with `group_has_balances` unless every balance in `group_balances` (former members included, direct groups too) is zero. Since `20261113213126` it only stamps `deleted_at` and `deleted_by`, closes the group's open invite links with the same timestamp and logs `group.deleted` ([ADR 20](adr/0020-group-types-restorable-deletes-and-shared-notes.md)). From then on the group is invisible: `private.my_group_ids`, `is_group_member`, `is_group_admin`, `group_role` and `require_member` leave it out (the last raises `group_deleted`), triggers refuse new expenses (so the recurring job skips it) and memberships, and notifications about it are dropped. Clients cannot delete `groups` rows directly; a `before delete` trigger on `groups` also refuses any other delete of a group with open balances (only `delete_my_account`, `leave_group` when nobody active is left, and the purge remove rows).
- Since `20261113213127` the rest of the schema follows: `private.my_event_ids` and `can_manage_event` (plans, RSVPs, availability and their realtime), `my_timeline`, `private.monthly_summary` and the `ics-feed` function leave deleted groups out. `delete_group` refuses one-on-one tabs (`direct_group_not_deletable`), notifies the other members (`group.deleted`, data keyed `deleted_group_id` and `group_name`, since notifications naming a deleted group's `group_id` are dropped), and the `group.deleted` activity line stays readable to members (`private.my_deleted_group_ids`). `restore_group` notifies `group.restored`. `groups.cover_path` must be exactly `<group_id>/<file>` (`groups_cover_path_check`). With simplify off, debts can run in a circle while every net is zero: `delete_group` also refuses while `private.group_debts` has rows, the delete guard while `private.pairwise_debts` has rows for such a group, `friend_balances` and `settle_with_friend` skip deleted groups, and `settlements` inserts into a deleted group raise `group_deleted`. Deleting also revokes the group's guest links with the same timestamp (restoring reopens them), `export_my_data` leaves deleted groups out, `import_expenses` refuses them (`group_deleted`, through `require_member`), and `spendingByCategory` in core rolls subcategories up into their parent for totals and charts.
- `restore_group(group_id)`: any member, within 30 days of the delete (after that `group_not_found`, even before the purge runs); reopens the invite links `delete_group` closed (not ones revoked before) and logs `group.restored`. A live group comes back unchanged. The `purge-deleted-groups` job removes groups deleted more than 30 days ago (`private.purge_deleted_groups`, which checks `deleted_at` again as it deletes, so a group restored meanwhile stays), with everything in them.
- `create_group_v2(...)`: as `create_group`, plus `type` (default `other`) and trip dates; `trip_dates_invalid` when a trip ends before it starts; dates on any other type are dropped.
- `save_group_whiteboard(group_id, body, base_version)`: members of an open group (`group_archived` otherwise). Raises `whiteboard_conflict` (23514) when the stored `version` is not `base_version`; saving the same text changes nothing; otherwise bumps `version`. One `group.notes_updated` activity line per person per sitting: a save within ten minutes of that person's last one updates the line (`data`: `version`, `excerpt`, the first 140 characters).
- `get_or_create_direct_group(friend_id)`: the friend must be a friend or share a group, and neither may have blocked the other; a block, a closed account and a placeholder all raise `not_a_friend`. Creates a group named `Direct` (caller owner, friend admin, `members_can_invite = false`). That name is never shown: screens, notifications, activity and exports call the tab after the other person (core `groupDisplayName`, web `groupTitle`, "your tab with Jules" inside a notification sentence), as `private.monthly_summary` does, and `send_email_notifications` leaves `group_name` out for a tab.
- `can_split_with(person)` → boolean: whether a new expense with that person would go in, so the friend page and the 1:1 tab screens (Expenses, Balances, the quick add sheet) can turn "Add expense" off instead of failing. In an existing 1:1 tab: yes unless there is a block either way; otherwise the `get_or_create_direct_group` rules. A plain no, like `not_a_friend`, never says a block is the reason.
- Blocks and expenses (`20261114154849_block_shared_expenses.sql`): once either person has blocked the other, no new expense may name both of them, as payers or with a share (money on it), in any group. `private.require_no_blocked_pair(gid, people, fresh)` raises `blocked_person` (`23514`), or `not_a_friend` in a 1:1 tab, and its detail never names anyone. `private.save_expense` (so `create_expense_v2`, `create_expense_with_attachments`, `update_expense_v2` and v1) and `update_recurring_expense` check everyone in the result but only refuse when someone the call brings in is part of a blocked pair, so an expense from before the block keeps its details, amount and split editable. `import_expenses` checks it per row (step 14.5, `import_row:<n>`). `restore_expense` checks everyone with money on the expense (`20261114161054_payments_across_blocks.sql`): a deleted expense naming a blocked pair stays deleted. The nightly job skips a template naming a blocked pair: its due dates pass with nothing posted, it stays active, and the rest of the run goes on; the heads-up job sends nothing for it. Payments and settling up are never checked, and since `20261114161054` the 1:1 tab freeze lets the blocked person record new payments and change their own, so both people can always square up, and the blocker is told of each.
- `create_expense(payload)` / `update_expense(id, payload)` / `delete_expense(id)` / `restore_expense(id)` return the `expenses` row.
  - Payload keys: read `private.save_expense` in `supabase/schema/current.sql` (the live version; the comment at the top of the first expenses migration is older).
  - Extra payload key `recurrence` (`weekly` | `biweekly` | `monthly` | `yearly`, create only) also creates a `recurring_expenses` template whose first run is one period after `spent_at` (`private.recurring_step`); a backdated one catches up. A by-item bill's items, tax, tip and discount are stored on the template too.
  - `receipt_path` must start with `<group_id>/`. It is the first attachment: setting it from an older client replaces that file in `expense_attachments`, clearing it drops that file and the next one becomes the receipt.
  - Members edit expenses they created or paid (any part of); admins and the owner edit any.
- `set_expense_attachments(id, attachments)` and `create_expense_with_attachments(payload, attachments)`: see [receipts](receipts.md) for its checks, the history entry and the orphan sweep.
- `create_expense_v2(payload)` / `update_expense_v2(id, payload)` ([ADR 12](adr/0012-several-payers-refunds-and-stored-items.md)) take everything v1 does, plus:
  - `payers`: `[{user_id, paid_cents}]`, whole minor units, zero dropped, one row per person, summing to `amount_cents`; `paid_by` becomes whoever paid the most (ties: smaller id). Without `payers`, `paid_by` alone means one payer; on an expense several people paid, the same `paid_by` and amount keep the stored payers, a new amount refuses with `payers_sum_mismatch`. Only a new payer must be a member.
  - `is_refund`: the payers received the money; balances flip both signs. A refund cannot repeat.
  - `items` with `tax_cents`, `tip_cents`, `discount_cents` (by item only): stored as entered, and the server works out the shares from them (`private.itemized_splits`, same rule as core `splitItemized`), ignoring any `splits`. Rewriting the split any other way drops the stored items.
  - `split_type = 'adjustment'` with `splits: [{user_id, adjustment_cents}]` (`private.compute_split_rows`, same rule as core `splitAdjustment`).
  - v1 strips these keys, so an old client cannot set them; it still edits a several-payer expense's details.
- Repeating expenses ([ADR 14](adr/0014-editable-recurring-templates.md)):
  - `update_recurring_expense(id, payload)` merges the payload with the stored template like `update_expense_v2` does with an expense (same payers, split and items checks); `next_run_on` may not move before the caller's own today (`invalid_next_run`, `private.local_today` from `profiles.timezone`); a new date sets `anchor_day`, an interval change alone keeps it (unless it was weekly). Notes are copied to every posted expense. An admin or anyone it involves (`private.recurring_involves`: creator, payer, someone in the split) may edit or skip, as for expenses. A currency with no rate today raises `fx_rate_unavailable`. Logged as `recurring.updated` with `from_amount_cents`.
  - A template naming someone who left (or closed their account): its details stay editable; changing its amount, currency, payers or split raises `payer_not_in_group` / `split_member_not_in_group` unless the change takes them out; resuming it raises `split_member_not_in_group` (trigger `recurring_expenses_require_members`). It pauses when that person leaves, is removed or closes their account (trigger `group_members_pause_recurring`, `delete_my_account`), logged as `recurring.paused` and notified; the job pauses any it still finds.
  - `make_expense_recurring(expense_id, recurrence)` copies amount, currency, payers, split (as the create payload: people, weights, adjustments or exact shares) and items; refuses refunds (`invalid_payload`), deleted expenses (`expense_deleted`), expenses already in a series (`already_recurring`) and expenses naming someone who left (`split_member_not_in_group`). The first copy is `private.recurring_next_from(spent_at, recurrence, day, local_today(caller))`: missed periods are not charged. Logged as `recurring.created` with `expense_id`.
  - All three refuse archived groups (`group_archived`).
- Departed members: nothing may move a former member's balance.
  - Restoring fails if anyone in the expense has left.
  - Deleting fails if the payer or anyone with a share has left.
  - Editing the amount, currency, payers, refund flag or split of such an expense fails (`split_member_not_in_group`); its details stay editable. Every payer counts, not only `paid_by`.
  - `update_expense` keeps the stored splits when the payload leaves out `splits` (and amount and split type are unchanged), and checks the payer's membership only when the payer changes.
- Archived groups raise `group_archived` from every expense RPC, and from `settle_up`, `settle_up_v2`, `update_settlement`, `delete_settlement`, `restore_settlement`, `settle_all`, `remind_debt`, `set_availability`, `request_availability`, `schedule_event` and `cancel_event`. Money RPCs check with `private.require_unarchived(group_id)`, the others with `private.require_group_open(group_id)`; both do the same thing.
- Splits: `exact` and `itemized` need `share_cents` for every person, used as given (must sum to the amount). `equal`, `percent` (weights sum to exactly 100) and `shares` are always derived on the server with 6-decimal fixed-point weights and largest remainder, ties by user id, same as `packages/core`; any `share_cents` sent for them is ignored.
- `import_expenses(group_id, rows, source, batch_id?, fingerprint?)` ([ADR 18](adr/0018-export-backup-and-import.md)): `rows` is a list of `{kind: "expense", description, amount_cents, currency, spent_at, category, notes, is_refund, payers, splits, fx_rate?, fx_rate_confirmed?}` (an exact split with every payer) or `{kind: "payment", from_user, to_user, amount_cents, currency, paid_on, note, fx_rate?, fx_rate_confirmed?}`, appended to the rows staged under `batch_id` (`import_stage`, at most 2,000 a call, gone after an hour); `source` is `splitwise`, `potluck` or `csv`. Locks the group row once, checks membership and `group_archived` (and, in a 1:1 tab across a block, refuses the blocked side with `not_a_friend` when the file has any expense row, as every expense write there, ADR 19; payments alone import), then checks every row as a set (an expense row naming two people with a block between them fails with `blocked_person`, or `not_a_friend` in a 1:1 tab) with the checks `save_expense` makes for an exact split with payers and `private.check_payment` makes for a payment (as `settle_up_v2`), and raises the first failure with `import_row:<n>` before writing anything; every payment row also goes through `check_payment` itself. Then it inserts the expenses, payers, splits and payments one statement each (working tables in `private`, keyed by a run id; the `expenses_activity`, `expenses_sync_single_payer` and `expenses_notify` triggers have a WHEN clause that skips imported rows). A row in another currency is converted at its `fx_rate` (a Potluck file's Rate column, or one the person typed) or else the day's stored rate (`fx_rate_unavailable` without one). A rate a row brings needs a currency `fx_rates` knows (`invalid_currency`), and must lie between 0.2 and 5 times the stored rate for the pair nearest the row's day unless the row carries `fx_rate_confirmed` (`fx_rate_out_of_range`); no row may convert to more than 100,000,000,000 minor units (`invalid_amount`). Payments keep the day the file gives, at noon in the importer's time zone (`private.payment_time`, as `settle_up_v2`). Long text is cut to the column limits. While it runs, `potluck.importing` holds the group id: the `activity_hold_during_import` and `notifications_hold_during_import` triggers drop the per row activity and notifications (expense notifications too, written at commit), and one `expenses.imported` entry `{expenses, payments, source, fingerprint}` is logged.
- `export_my_data()` returns the caller's account as one JSON document: profile (with the sign in email), their own payment methods, everyone named in it, friends, and every group the caller is in with members, expenses (payers, splits, items, comments; deleted ones marked), payments (with comments), recurring templates and plans (RSVPs, availability, comments). Rates and weights are text. Field by field: [backup-format.md](backup-format.md).
- Request keys (`20261114193218_request_keys.sql`, [ADR 8](adr/0008-additive-migrations-and-versioned-rpcs.md#request-keys)): a save whose reply was lost must not land twice when the person presses Try again. The expense form and the payment form make one random id per draft (`newRequestId`, `apps/web/src/lib/request-id.ts`) and send it with every try: `request_id` in the `create_expense_v2` / `create_expense_with_attachments` payload, and the `request_id` argument of `settle_up_v3` (`settle_up_v2` plus the key; it calls v2, so the checks, locks and errors are v2's). `private.claim_request(kind, id)` inserts `(caller, kind, id)` into `private.request_keys`, whose primary key is that triple; a repeat finds the row and returns the expense or payment the first try made (still visible to the caller), so nothing is written. Two tries at once: the second waits on the key, then sees the first's row. A refused try rolls back its key, so the next try saves. `private.finish_request` records the row id; the key rows go with their expense or payment (`on delete cascade`). The key wins over the payload: a retry with a changed draft would still return the first save, so both forms hold their fields read only while a save is out and after a lost reply, and describe the row the server returned (toast, settled screen), never their own fields. Calls without a key, and older clients, behave as before. Edits are not keyed (saving the same change twice is harmless), and neither are `settle_all` / `settle_with_friend`, whose second run finds the debts already paid.
- `settle_up(group_id, to_user, amount_cents, currency?, note?)` returns the settlement. The payer is always the caller and `settled_at` is now. Kept for older clients; new clients call `settle_up_v3`.
- `settle_up_v2(group_id, from_user, to_user, amount_cents, currency?, note?, settled_on?)` returns the settlement. Members record payments they are part of (either direction); owners and admins also between two others (`not_a_party`). Both people must be current members (`member_not_in_group`). `settled_on` is a calendar day in the caller's time zone (from their profile): the payment is stored at noon of that day there, so it never lands on a neighbouring day, and its rate comes from that day. No day means now. Checks shared with `update_settlement` live in `private.check_payment`, mirrored by `paymentProblem` in `packages/core`.
- `update_settlement(id, payload)`: keys `from_user`, `to_user`, `amount_cents`, `currency`, `note` (null clears), `settled_on`. Same people as delete. A deleted payment raises `settlement_deleted`. The rate is kept unless the currency or the day changes. Changing people, amount, currency or rate of a payment with someone who left raises `member_not_in_group`; the note, and a day that keeps the rate, stay editable.
- `delete_settlement(id)`: soft delete by payer, recipient, recorder or admin. Refused with `member_not_in_group` when either side has left the group. `restore_settlement(id)` undoes it, same people, same refusal.
- `settle_all(group_id, settled_on?, note?)` and `settle_with_friend(friend_id, settled_on?, note?, amounts?)` record payments in the group currency (rate 1) for the debts `private.group_debts` reports: `simplified_debts` when the group simplifies, `private.pairwise_debts` otherwise. `private.pairwise_debts` mirrors `pairwiseDebts` in core: each expense's effect per person as in `group_balances` (payers credited, refunds flipped), and inside an expense the people behind pay the people ahead, each debtor spread over the creditors by what they are still owed. One expense's part of that between two people is core `expenseBetween` (null when one of them is not in it, 0 when both are but nothing passes between them, say both owe whoever paid): the friend page shows it on each row and the one-friend export in its between column. Summed with the payments between them it is their `pairwise_debts` row, so with simplify off a friend page's rows add up to the group's standing; with simplify on the standing is the simplified debt (`friend_balances` reads `private.group_debts`), which can move money between people, so the rows are the history behind it, not its sum. `settle_with_friend` skips archived groups and groups either person has left; `amounts` (`{group_id: cents}`) picks groups and pays part (`invalid_amount` above what is owed, `nothing_owed` for a group with nothing to settle). Both return the payments made.
- `friend_balances()` returns one row per group and person the caller has a debt with, using the same `private.group_debts`, while both are still members of that group (a departed member's debts cannot move); archived groups are flagged.
- `remind_debt(group_id, user_id, note?)`: the caller must be owed by `user_id` in that group (`nothing_owed`); one per UTC day per pair, whichever group (`already_reminded`). Uses `require_group_open`. Sends `debt.reminder` with the note.
- `simplified_debts(group_id)`: greedy largest creditor vs largest debtor, ties by user id. Always simplifies, whatever `groups.simplify_debts` says (the client decides what to show).
- `set_availability(event_id, slots)` returns the number of slots saved. `slots` is an array of `{slot_start, level}` objects; `level` defaults to yes. Every slot must be a grid cell: inside the date window and `[day_start_minute, day_end_minute)` in `events.timezone`, aligned to `slot_minutes`. Only while the event is `polling`. Replaces are serialized per event and caller with a transaction advisory lock, so a save still in flight and the flush sent as the page is left apply one after the other.
- `request_availability(event_id, user_ids?)` returns how many people were asked. `null` or empty means every member (except the caller) who has not answered.
- `best_slots(event_id, limit = 5)`: candidates are the distinct `slot_start`s in current members' and the plan's guests' availability (guests count exactly like members, toward `min_attendees` too, and their guest ids can appear in `missing`); durations round up to whole cells; yes needs yes on every covered cell, maybe needs yes or maybe on all of them; `missing` lists members who cannot make the whole duration, sorted by id; `min_attendees` counts yes + maybe; capped at 100 rows. Same rules as `rankSlots` in `packages/core`. Past candidates are not filtered out.
- Guest links ([ADR 16](adr/0016-guest-availability-links.md)):
  - `create_guest_link(event_id, ttl, max_guests = 10)` returns the link row. Any member, while the plan is `polling` and the group open; at most 20 open links per plan. It takes a `no key update` lock on the event row, so it serializes with `schedule_event` and `cancel_event`.
  - `guest_link_preview(code, token?)` returns `status`: `revoked`, `archived`, `removed` (the token's answer was removed), `scheduled` (the plan has a time; only for a guest who answered through this link, with the title, emojis, host, `my_name` and `starts_at`, `ends_at`), `expired`, `closed` (cancelled, or scheduled for anyone who did not answer), `full` or `open`. `open` and `full` carry the title, emoji, group emoji, the link creator's first name, the grid fields, `expires_at`, `max_guests` and `guest_count` (removed guests not counted). Only `open` carries `respondents`, `heat` (`[{slot_start, yes, maybe}]` from members and guests not removed, never names or ids) and, when `token` matches a guest of this link, `my_name` and `my_slots`. A guest who already answered sees `open` on a full link. Unknown codes raise `guest_link_not_found`.
  - `set_guest_availability(code, name, token, slots)` locks the link row, checks revoked, expired, archived and polling in that order, cleans the name with `private.clean_guest_name` (1 to 40 characters after invisible and zero width characters are dropped and whitespace collapsed; `cleanGuestName` in core is the same rule) and checks the slots like `set_availability`. A token whose answer was removed raises `guest_removed`. A token that matches a guest on this link edits that guest (60 saves per hour). Anything else is a new guest, who needs at least one slot, a free seat (`guest_link_full`) and the link under 20 new guests in 10 minutes, and gets a fresh 24 byte token back. The table keeps `sha256(token)` only.
  - `remove_guest_answer(guest_id)` locks the link row first (link before event, as in `set_guest_availability`, so no save lands after the removal), then deletes the guest's slots and marks them removed: their seat frees up, members stop seeing them, and their token can no longer answer or see the plan.
- Quick polls ([ADR 22](adr/0022-quick-polls-without-accounts.md)), all `security definer` and callable by `anon` and `authenticated`:
  - Status has one owner, `private.quick_poll_status(poll, answered)`: `expired` (`expires_at` passed), then `closed` (`closed_at` set), then `full` (the visitor has not answered and `max_people` answers exist), else `open`.
  - The grid rule has one owner, `private.grid_slots(timezone, window_start, window_end, day_start_minute, day_end_minute, slot_minutes, slots)`; `private.event_slots` hands an event's grid to it.
  - `create_quick_poll(payload)` checks every key (`22023` codes above), then takes an advisory lock and refuses a sixth poll in an hour from the same client (sha256 of the first `x-forwarded-for` entry of `request.headers`; no limit per client without one) and a 201st in an hour overall (`quick_poll_rate_limited`). It returns the code, a fresh 24 byte creator token (only its sha256 is kept) and `expires_at` (`ttl` `24h` or `7d`).
  - `quick_poll_preview(code, token?)` raises `quick_poll_not_found` for an unknown code. `expired` returns the status only. `open`, `full` and `closed` return the title, the grid, `names_required`, `max_people`, `expires_at`, `is_creator` (the token is the creator token) and `answers`: `[{seat, name, mine, slots: [{slot_start, level}]}]` by seat, `name` null when the poll does not ask for names, never ids or hashes.
  - `set_quick_poll_availability(code, name, token, slots)` refuses a token that is missing or outside 16 to 200 characters (`invalid_quick_poll_token`), then locks the poll row, refuses `expired`, `closed` and, for a new answer, `full`, cleans the name when the poll asks for names (ignores it otherwise) and checks the slots against the grid. The browser makes the token (the creator uses the creator token) and keeps it before its first save, so a save resent after a lost reply sends the same one. A token that matches an answer edits it (60 saves an hour). Otherwise a new answer takes the next seat under that token and needs at least one slot. Only the sha256 is kept; `answer_token` is the token as sent.
  - `close_quick_poll(code, token)` sets `closed_at` (again changes nothing); `delete_quick_poll(code, token)` deletes the poll, its answers and slots. Both take the creator token only (`not_allowed`).
- `schedule_event(event_id, starts_at)` also reschedules an already scheduled event and sets `ends_at = starts_at + duration`. `reminder_sent_at` is cleared only when the start time actually changes, so locking in the same time again does not send a second reminder. `cancel_event` is idempotent. Owner, admins or the event creator.
- `my_timeline(from = now(), to = now() + 60 days)` returns `event_id, group_id, group_name, group_emoji, group_color, title, emoji, location, status, timezone, starts_at, ends_at, window_start, window_end, rsvp_deadline, my_rsvp, going_count, availability_requested, availability_submitted` for scheduled events in range and open polls overlapping it.
- `search_money(...)`: every argument is optional. Matches `query` (case-insensitive substring, wildcards taken literally) against the description, the notes, live comments on the expense, the payer's or anyone in the split's display name, and an amount (`12`, `12.50`, `$12.50`, `12.50 EUR`, in the expense's own currency; three digits after the separator also read as thousands, and a reading with more decimals than the currency has is ignored, so `1,000` finds 1,000.00 USD and 1000 JPY but not 1.00 USD); payments match on their note, live comments on the payment, either person's name and the amount. Filters: one group (`not_a_member` if the caller is not in it), a person who paid or is in the split (either side of a payment), inclusive `from_day` / `to_day` (`spent_at`, or the payment's day in the caller's time zone), `categories` (matched exactly; an expense without one is `other`; a category filter leaves payments out; `searchMoney` in `@potluck/api` and core `matchesExpenseFilters` add the subcategories of a picked top level id with `withSubcategories()`), `kinds` (`expense`, `payment`). Rows carry `kind`, `id`, `group_id`, `day`, `at` (`created_at` or `settled_at`), `description` (or the payment note), `category`, `amount_cents`, `currency`, `group_currency`, `group_amount_cents`, `paid_by` (or the sender), `to_user`, `created_by`, `my_paid_cents` and `my_share_cents` (from `expense_ledger`, null when the caller is not in it), `deleted_at`, `matched` (`description`, `notes`, `comment`, `person`, `amount`) and `snippet` (the comment or name that matched). The payment's day is in the caller's zone (`private.user_time_zone`, UTC when the profile's zone is unknown), as in `spending_summary` and `deleted_items`. Order `(day, at, id)` descending; pass the last row's three as `before_*` for the next page. `max_rows` is clamped to 1..100. Trigram indexes (`pg_trgm`) on `expenses.description`, `expenses.notes`, `settlements.note` and live comments on expenses and on payments keep the text match off sequential scans; perf01 in `supabase/snippets/perf_volume.sql` (12 groups, about 2,400 expenses) searches in 15 to 35 ms.
- `spending_summary(in_group?, from_day?, to_day?, in_currency?)`: rows `group_id, currency, month, category, expense_count, spend_cents, paid_cents, share_cents, payments_made_cents, payments_received_cents, unconverted_count`. Expense rows group by month (`spent_at`) and category (`other` when empty); each month with payments to or from the caller has one more row with a null category (month in the caller's time zone). `spend_cents` is the whole group's spending, the rest are the caller's. Over all time `paid - share + made - received` is the caller's balance. Without `in_group`, every group the caller is in, each in its own currency. With `in_currency`, every amount (spend, paid, share, each payment), already in its group's currency, is converted once more with `private.insights_fx_rate(group currency, in_currency, day)` and `private.convert_minor` at the expense's date (a payment's day): `private.fx_rate`'s lookup, plus a step through USD, then EUR, when the two currencies have no rate between them (only this view triangulates; expenses and balances never do). Anything with no rate even then is left out and counted in `unconverted_count`, and `expense_count` counts converted expenses only; a malformed code raises `invalid_currency`. Same rules as `spendingSummary` in `packages/core/src/insights` (`inCurrency`, `rateOn`), tested with the same case in `supabase/tests/25_search_insights.test.sql`. Ordered by month, group, category, so clients page past the row cap with `range`.
- `deleted_items(in_group, before_at?, before_id?, max_rows = 50)`: members only (`not_a_member`). Rows `kind, id, group_id, day, description, category, amount_cents, currency, paid_by, to_user, created_by, deleted_at, deleted_by`, ordered `(deleted_at, id)` descending and paged on both. `deleted_by` is the actor of the latest `expense.deleted` or `settlement.deleted` feed entry for the row (index `activity_subject_id_idx`). Restoring uses `restore_expense` for expenses and `restore_settlement` for payments.
- `friend_activity(friend, before_at?, before_id?, max_rows = 30)`: feed rows (with `actor_info` and `group_info` as jsonb) from the caller's groups where both people paid for or share in the expense (expense entries, and comments on such an expense), the payment is between the two of them, or the entry is in their one-to-one group (except its member and group bookkeeping). Not the friend's other actions. `invalid_friend` for yourself, `invalid_cursor` for half a cursor.
- `delete_my_account()` returns void. It:
  - tombstones the profile (`Former member`, avatar cleared, timezone and locale reset, `deleted_at` set);
  - hands owned groups to the longest-standing admin (else member), or deletes groups with nobody else;
  - removes zero-balance memberships (open balances stay);
  - deletes push tokens, calendar links, busy blocks, notifications, availability, RSVPs, friendships and blocks, and revokes the open invites it made (seat claim links stay open).
  - Closed accounts then get `account_deleted` from every RPC.
  - Money tables reference `profiles` with `on delete restrict`, so the `delete-account` edge function must soft delete the auth user (`auth.admin.deleteUser(id, true)`); a hard delete would cascade into the profile and is refused.
  - The edge function also removes the avatar files under `<uid>/` in the `avatars` bucket, and a trigger on `profiles.deleted_at` drops the `calendar_feed_tokens` row so old feed URLs stop working.

### Seats

People not on Potluck yet. Notes for changing anything that touches seats, claims or blocks ([ADR 19](adr/0019-placeholder-members-and-claiming.md)).

- A placeholder (seat) is a `profiles` row with `is_placeholder` and no auth user; `profiles` has no foreign key to `auth.users` (`profiles_need_account` and `on_auth_user_deleted` keep that rule for real people).
- `private.claim_placeholder` rewrites every foreign key to `profiles(id)` it finds in the catalog, private tables included. A new column that holds a person: make it a foreign key to `profiles`, or add it (jsonb, arrays) to `claim_placeholder`.
- Triggers on tables with user ids return early when `private.claiming()` if they log, notify, bump `updated_at`, guard archived groups or freeze a 1:1 tab.
- `notifications_skip_placeholders` lets a seat get only `member.added`, never across a block with the sender (held back on the seat as `held_by`, sent once when that block is lifted, `private.release_held_invites`), and drops any row whose `data.actor_id` the recipient blocked: put `actor_id` in new notification data.
- Leave seats out of anything that asks someone to act (availability, RSVPs, `best_slots` missing lists, heirs). Repeating expenses treat a seat like any member: one that names it keeps running after a claim, and removing a seat pauses them like anyone leaving.
- Seat emails are looked up through `private.account_emails` (every account email, lower cased A to Z, indexed, kept by a trigger on `auth.users`), never by lower casing `auth.users` row by row.
- Core mirrors: roles `placeholder.add`, `placeholder.edit`, `placeholder.remove`; `placeholderSchema` and `isPlainEmail` (`private.placeholder_email`, `private.is_plain_email`); `asciiLower` (`private.ascii_lower`).
- Web: a member or person with `is_placeholder` is a saved seat (dashed row, "Not on Potluck yet" badge), split with like anyone, never offered roles, friendship, blocking or a 1:1 tab (`features/groups/placeholders.tsx`, rules in `placeholder-helpers.ts`). The friend page reads the same `friend_balances` as the Friends list. API: `packages/api/src/people.ts`.
- Tests: `27_placeholder_members`, e2e `people.spec.ts`.

### Migration notes by feature

Read before a migration that touches one of these. The general rules and the RPC skeleton are in `supabase/AGENTS.md`; seats are [above](#seats).

- Deleted groups ([ADR 20](adr/0020-group-types-restorable-deletes-and-shared-notes.md)): `delete_group` only stamps `groups.deleted_at`. `my_group_ids`, `is_group_member`, `is_group_admin`, `group_role`, `require_member`, `my_event_ids` and `can_manage_event` hide stamped groups, so policies and RPCs built on them need nothing more. Code that reads `group_members` or `groups` directly must add `g.deleted_at is null`; inserting expenses, payments or members into a deleted group raises `group_deleted`. `purge-deleted-groups` removes them after 30 days (test 28).
- Expense files ([ADR 21](adr/0021-receipt-scanning-and-attachments.md)): `expense_attachments` rows are written only by `set_expense_attachments`, `create_expense_with_attachments` and the `receipt_path` mirror trigger; the `receipts` bucket policies stay the only storage rules (a deleted group's files vanish with it from `my_group_ids`). The sweep and pgTAP storage deletes: [receipts](receipts.md).
- Payers: expense payers live in `expense_payers` (deferred sum check). A trigger keeps a lone payer in step with `expenses.paid_by`, so an insert that only sets `paid_by` is still right; several payers are written by `private.save_expense`. Balances and departed checks read payers, not `paid_by` ([ADR 12](adr/0012-several-payers-refunds-and-stored-items.md)).
- Repeating expenses ([ADR 14](adr/0014-editable-recurring-templates.md)): a template keeps the `create_expense_v2` payload shape (`splits`, `payers`, `items` with tax, tip, discount) and only shapes future copies. Dates step through `private.recurring_step` (core `nextOccurrence`); "who it names and whether they all still belong" is `private.recurring_departed` / `recurring_blocked`, shared by the job, the heads-up and the resume trigger; whether it names two people with a block between them is `private.recurring_has_blocked_pair` (job and heads-up skip it, it stays active); who may change one is `private.recurring_involves` (RPCs and policies alike). The heads-up job runs at :05 and :35, per person (`profiles.timezone`), deduplicated by `private.recurring_heads_ups`. Edits go through `update_recurring_expense`, never new direct grants.
- Calendar sync ([ADR 23](adr/0023-calendar-sync-to-google-and-feeds.md)): triggers bump `calendar_connections.sync_version` for everyone a change can move: `events` (insert, delete, and an update of `title`, `description`, `location`, `starts_at`, `ends_at`, `duration_minutes`, `status`, `timezone` or `group_id`; the members of the old and the new group), `event_rsvps` (that person), `group_members` (that person, on insert, delete and a seat claim rewriting `user_id`), `groups` (`name`, `deleted_at`; its members) and `profiles` (`locale`; that person, whose events name the group in their language). A new plan field a calendar shows must join that `when` list, `calendar_events_for`, and the renderers in `_shared/calendar/` and `ics-feed/ics.ts`. A run finishes with the version it claimed, so a change that commits during a run makes the connection dirty again.
- Guests ([ADR 16](adr/0016-guest-availability-links.md)) are rows, not users: availability reads (`best_slots`, heat) count `event_guest_availability` too.
- Two-step sign in ([ADR 13](adr/0013-two-step-sign-in-enforced-in-the-database.md)): `private.check_request()` is PostgREST's pre-request hook and refuses a token whose session was signed out (`session_ended`, `20261114072312`) and an unfinished two-step session. Add any other per-request rule there (PostgREST runs one function). A table added to the `supabase_realtime` publication also needs the restrictive "two-step sign in done" `select` policy; Storage already has one for every bucket.
- Payments beyond v1 (`settle_up_v2`, edit, restore, bulk settle, reminders, payment methods, `private.pairwise_debts` with the core cases) are tested in `23_payments.test.sql`. Debts for bulk writes come from `private.group_debts`, never from the client ([ADR 15](adr/0015-payment-links-and-cross-group-settle.md)).
- Notifications ([ADR 11](adr/0011-notification-prefs-and-email.md)), settings are per category:
  - A category with `notification_categories.required` (today `security`: `account.mfa_removed`) cannot be switched off: `my_notification_prefs` leaves it out, `set_notification_pref` raises `notification_setting_required`, unsubscribe links skip it, stored settings are ignored, and its emails carry no unsubscribe links (`REQUIRED_CATEGORIES` in `supabase/functions/notify/email.ts`).
  - A new notification type is ONE row in your migration: `insert into private.notification_types (type, category) values ('<type>', '<category>') on conflict (type) do nothing;` Without it the type still reaches the inbox and push, but ignores the person's settings and is never emailed. Then add copy: `apps/web/src/features/notifications/describe.ts` (inbox), `supabase/functions/notify/message.ts` (push), and optionally `supabase/functions/notify/email.ts` (otherwise a generic email).
  - A new category is a row in `private.notification_categories` (defaults, allowed channels), its labels under `settings.notificationPrefs.categories` in `packages/i18n/src/en/me.ts`, and an entry in `NOTIFICATION_CATEGORIES` (`packages/api/src/notification-prefs.ts`) and `LOOK` (`apps/web/src/features/me/notification-prefs.tsx`).
  - Routing is a before insert trigger on `public.notifications`, so any insert (through `private.notify` or not) gets its `channels`; push and the email outbox follow from them. Email only flows while `app_config.email_notifications` is true. A payload with `"quiet": true` gets no channels at all (inbox only); the repeating expense heads-up uses it at night (ADR 14). Tests: `17_notification_prefs`, `18_monthly_summary`.
  - Email delivery is a state machine on `private.email_outbox` (`pending`, `sending`, `sent`, ...): `private.send_email_notifications` hands batches to `notify`, which must always answer with `public.email_outbox_report` (service role only). Never mark a row sent anywhere else.

### Schema additions

- `events.timezone` (IANA zone the window is expressed in, default `UTC`) and `events.reminder_sent_at` (set by the reminder job).
- `comments.group_id`, filled from the expense, event or payment by a trigger and used by RLS.
- `calendar_connections`: `id`, `account_email`, `access_token_secret_id`, `refresh_token_secret_id` (Vault ids, not readable by clients), unique `(user_id, provider)`. Calendar sync columns: see [Plans](#plans).
- `busy_blocks.id` (identity) with unique `(user_id, starts_at, ends_at, source)`.
- `recurring_expenses.category`, `created_by`, timestamps. `push_tokens.created_at`, `app_config.updated_at`.
- A group's currency cannot change once it has expenses or settlements.
- Exactly one owner per group is enforced by the partial unique index plus a deferred constraint trigger. Splits summing to the amount is a deferred constraint trigger.

### Money math

`group_balances` matches `computeBalances` in `packages/core`:

- Each expense is converted once (`round(amount * fx_rate)`, half away from zero, adjusted for currencies whose minor unit is not 2 digits).
- The converted total is spread over the payers in proportion to `paid_cents`, and over the splits in proportion to `share_cents`, both by largest remainder (ties by user id), so every expense nets to exactly zero. Payers are credited, the split debited; a refund flips both (`expenseEffect` in core).
- Settlements are converted the same way.
- `fx_rate` is snapshotted on write from the latest `fx_rates` row on or before the expense date (inverse pair as fallback, `round(1 / rate, 12)`); clients cannot supply their own rate, except in an import (see FX snapshot below).

### Core and SQL twins

These rules exist in `packages/core` and in SQL. Change both sides in the same PR and give both the same test cases. Read the SQL side's live body in `supabase/schema/current.sql`.

| core (`packages/core/src`)                     | SQL                                                                  |
| ---------------------------------------------- | -------------------------------------------------------------------- |
| `money/` splits, `allocate()`                  | `private.compute_splits`                                             |
| `money/splitAdjustment`                        | `private.compute_split_rows`                                         |
| `money/splitItemized` (tax, tip, discount)     | `private.itemized_splits`                                            |
| `money/checkPayers`, `primaryPayer`            | payers checks in `private.save_expense`                              |
| `balances/expenseEffect`, `computeBalances`    | view `public.group_balances` (payers credited, refunds flipped)      |
| `balances/pairwiseDebts`, `expenseBetween`     | `private.pairwise_debts` (settle all, friend balances)               |
| `payments/paymentProblem`, `settleAllPayments` | `private.check_payment`, `public.settle_all`                         |
| `payments/isValidHandle`                       | `private.valid_payment_handle` (table `payment_methods`)             |
| `balances/simplifyDebts`                       | `public.simplified_debts`                                            |
| `currency/convert`, `minorUnits`, `invertRate` | `private.convert_minor`, `private.minor_units`, `private.fx_rate`    |
| `availability/` slots, `rankSlots`, heat       | `public.set_availability` grid check, `public.best_slots`            |
| `people/cleanGuestName`                        | `private.clean_guest_name`                                           |
| `quick-polls/` limits                          | `public.create_quick_poll` checks, `public.quick_polls` checks       |
| `recurrence/nextOccurrence` (biweekly too)     | `private.recurring_step` (used by the materialize job)               |
| `recurrence/firstOccurrenceFrom`               | `private.recurring_next_from` (`make_expense_recurring`)             |
| `roles/can()`                                  | role checks inside each RPC                                          |
| `groups/checkTripDates`                        | `groups_trip_dates_check`, `create_group_v2`                         |
| `groups/daysLeftToRestore` (30 days)           | `my_deleted_groups`, `restore_group`, `private.purge_deleted_groups` |

Seats, search and spending totals have their own twins (see [Seats](#seats) and [Money conventions](#money-conventions)).

### Access

Clients write directly (RLS-checked) only to these tables. Everything else goes through RPCs.

- `profiles`: own display fields.
- `groups`: admins edit settings (name, emoji, color, cover, currency, house rules, archived, type and trip dates); deleting goes through `delete_group`.
- `group_invites`: revoke or delete, admins or creator.
- `events`: members insert polls; creator or admins edit details and delete.
- `event_rsvps`: own, until `rsvp_deadline`, withdrawing included.
- `comments`: insert own, author edits, author or admin soft deletes.
- For `events`, `event_rsvps` and `comments`, every write is refused in archived groups: inserts and updates raise `group_archived` from a trigger, with the same check in the policies; deletes, and withdrawing an RSVP after the deadline, match no row.
- `notifications`: own `read_at`, delete.
- `notification_prefs`: read own; writes only through `set_notification_pref` and `email_unsubscribe`.
- `push_tokens`, `blocks`, `reports`, `busy_blocks`, `payment_methods`: own rows.
- `friendships`: delete, either side (the friends page uses `remove_friend`, which removes both directions at once).
- `blocks`: insert and delete own (`block_user` also ends the friendship; unblocking is a direct delete).
- `reports`: insert own.
- `friend_invites`: read and revoke own.
- `placeholders`: read only (members of its group, every column but `email`); written by the placeholder RPCs.
- `recurring_expenses`: an admin or anyone it involves (`private.recurring_involves`: creator, payer, someone in the split) may change `active` (pause, resume) or delete; every other change goes through `update_recurring_expense`. Archived groups raise `group_archived` from a trigger. Turning `active` back on moves a past `next_run_on` to the next occurrence on or after today, so paused periods are never charged, and is refused while the template names someone who left.
- `event_guest_links`, `event_guests`, `event_guest_availability`: no direct writes at all; members read them (`event_guests` without `token_hash`, `saves`, `saves_window_start`).
- `quick_polls`, `quick_poll_answers`, `quick_poll_slots`: no grants and no policies; only the quick poll RPCs touch them.

Who can read what:

- Profiles are visible to yourself, people you share a group with (placeholders included, since they are members), friends, and anyone who has left (or closed their account in) one of your groups, so old expenses, payments and activity keep their names. A placeholder is never `auth.uid()`, so `my_group_ids()` and every own-row policy need no change for them.
- Former members are tracked in `private.former_members` by a trigger on `group_members`, only while something in the group (an expense, payment, comment, or a feed entry for something they did there, not their joining or leaving) still names them. Rejoining removes the row.
- Busy blocks are private. `app_config` is readable by `anon`.
- A calendar connection is readable by its owner only, without its secret ids, calendar id or sync state; `calendar_sync_items` and `calendar_oauth_states` are readable by nobody but the service role.
- Guests are not users and read nothing directly: `anon` has no grants on the guest tables, only the two guest RPCs, which show one link's plan window and aggregated counts.
- Quick polls are readable by anyone with the code, through `quick_poll_preview` only, and only until they expire.

### Activity and notifications

Activity verbs: `group.created`, `group.updated` (also type and trip dates), `group.default_split`, `group.deleted`, `group.restored`, `group.notes_updated`, `member.joined`, `member.added` (someone put a placeholder, or an account by its email, in the group; the actor is who added them), `member.claimed` (a placeholder was taken over by an account; `data.name` is the seat's name), `member.invite_changed` (a seat's invite email changed; the row never holds an address), `member.left`, `member.removed`, `member.role_changed`, `expense.created`, `expense.updated`, `expense.deleted`, `expense.restored`, `settlement.created`, `settlement.updated`, `settlement.deleted`, `settlement.restored`, `event.created`, `event.scheduled` (also on reschedule), `event.cancelled`, `availability.requested`, `comment.created`, `recurring.created`, `recurring.updated`, `recurring.skipped`, `recurring.paused` (subject: the template; paused when someone in it left, with `user_ids`, no actor), `expenses.imported` (one per import, `{expenses, payments, source, fingerprint}`). Every `expense.updated` row carries `changes`: `{field: {from, to}}` for each field the edit changed (`description`, `amount_cents`, `currency`, `spent_at`, `category`, `notes`, `is_refund`, `receipt`, `event_id`, `tax_cents`, `tip_cents`, `discount_cents`, `items` (the bill's lines as entered), `attachments` (`{from, to}` file counts, from `set_expense_attachments`), plus `payers` and `split` as `{type, shares}` when those changed beyond rescaling to a new amount; `private.expense_row_changes` builds the row part). `private.save_expense` writes that row itself, once per edit, so payer and split changes are in it; it sets `potluck.expense_logged` for the update so the `expenses_activity` trigger stays out of the way, and the trigger still logs (with row `changes`) any other update. An edit that only changes the split or who paid is also notified as `expense.updated` from `save_expense`, since the notification triggers only compare expense columns; people dropped from the split or the payers are notified too. Every payer hears about a new expense, like the people in the split. The expense page reads its history (`expense.*` rows for that subject) from `activity` and renders every change, old value to new.

Notification types: `group.deleted`, `group.restored` (the other members; category groups), `expense.created` (split members and payers, each with their `share_cents` and `paid_cents` (`20261114072315`), so the inbox and push say "You owe" or "You get back" by core `expenseEffect` rules and name refunds as such), `expense.updated`, `expense.deleted`, `expense.restored` (everyone in the expense), `settlement.created` (both people in the payment), `settlement.updated`, `settlement.deleted`, `settlement.restored` (both people in the payment, old and new; an edit counts when it changes people, amount, currency or day), `debt.reminder` (the person reminded, with the note), `member.added` (someone else put you in a group, not 1:1 tabs: a placeholder's invite email and its one reminder (`reminder: true`), an account added by its email, and the inbox note an account gets when signing up claims a seat), `member.invite_changed` (whoever added a seat, when someone else changes its email), `friend.added` (someone accepted your friend link), `summary.monthly` (monthly job, everyone with a non-zero balance), `member.joined` (owner and admins, not for direct groups), `event.created`, `event.scheduled`, `event.cancelled`, `availability.requested`, `comment.created`, `event.reminder` (going or maybe), `rsvp.reminder` (no answer yet), `recurring.upcoming` (at 09:00 on each person's local day before a repeating expense posts, or as soon as possible if that passed, never after it posts, inbox only when that is late and at night (`data.quiet`); to its payers and everyone with a share, each with their own `share_cents`, `paid_cents`, the `posts_on` date, the `deadline` (00:10 UTC that day) and their `timezone`; Reminders setting), `recurring.paused` (one was paused because someone in it left; to whoever set it up, else the owner and admins; edits and deletions setting). The actor and closed accounts are never notified. `data` carries `group_id`, the subject id and `actor_id`.

Every notification lands in the inbox. `notifications_route` (before insert) fills `channels` from `private.notification_channels(user, type)`: the type's category in `private.notification_types`, the person's `notification_prefs` row or the category default, and for email also `app_config.email_notifications` and a confirmed address. A type with no category row is pushed and never emailed. New type: one insert into `private.notification_types` (see [migration notes](#migration-notes-by-feature)). Categories and defaults: new expenses, edits and deletions, payments, comments, groups, reminders push and email; plans push only; the monthly summary emails only.

### Storage, realtime, cron

- Buckets: `avatars` (public, `<user_id>/...`, owner writes), `group-covers` (public URLs, `<group_id>/<file>`, members list, owner and admins write), `receipts` (private, `<group_id>/...`, members read and upload, uploader or admins replace and delete).
- `supabase_realtime` publishes `availability`, `event_guest_availability`, `expenses`, `expense_splits`, `settlements`, `activity`, `notifications`, `event_rsvps`, `events`, `group_members`, `group_whiteboards`.
- pg_cron: `materialize-recurring-expenses` daily at 00:10 UTC (catches up at most 12 periods per template per run; deactivates templates whose people left or closed their account; retries when an FX rate is missing), `recurring-heads-up` at :05 and :35 every hour (`recurring.upcoming` at 09:00 local the day before; a late one between 22:00 and 07:00 local is inbox only), `event-reminders` hourly at :05 (reminders once per event starting within 24h, then marks ended events `done`) and `fx-sync` daily at 16:30 UTC (calls the `fx-sync` edge function through `private.invoke_edge_function`) and `purge-deleted-groups` daily at 03:20 UTC (removes groups deleted more than 30 days ago; one that cannot go is skipped with a warning).
- Database to edge function hooks (`20261105160000_edge_function_hooks.sql`): `private.invoke_edge_function(fn, body)` posts through `pg_net` with the `x-potluck-secret` header. It reads `project_url` and `edge_secret` from Vault and does nothing when either is missing, so the local stack and CI never call out. The `notifications_push` trigger calls `notify` for every new notification routed to push.
- Email: `notifications_queue_email` puts rows routed to email in `private.email_outbox` (`pending`, `folded`, `sending`, `sent`, `failed`, `dropped`); the `email-notifications` job hands them to `notify` in batches and `notify` reports each batch through `email_outbox_report` (see Scheduled jobs). Unsubscribe tokens are HMACs keyed by `private.signing_keys`, made by `private.unsubscribe_token(uid, category)`; `private.email_unsubscribe_undo` keeps what an unsubscribe changed so undo restores exactly that.

### Local demo data

`supabase/seed.sql` creates `ava`, `ben`, `cleo`, `dev`, `eli` and `fay` at `@potluck.test` (password `potluck-demo`), the groups Hike crew, Roommates and Dim sum club, a 1:1 between Ava and Fay, about 30 expenses (all split types, one in EUR), settlements, a polling hike with availability from five people and an open request, a scheduled taco night with RSVPs, comments, and an invite code `hikecrew-demo`.

## Security model

The browser is untrusted. It holds the publishable key and, once signed in, a short-lived JWT (`jwt_expiry = 3600`, refresh tokens rotate). Everything it can do is decided inside Postgres.

### Layers

1. **Grants.** Every table starts with `revoke all ... from anon, authenticated`, then each migration grants back only the columns a client may touch. For example `profiles` grants `update (display_name, avatar_path, timezone, default_currency, locale)`, so a client cannot set `deleted_at` even on its own row. In the database, `anon` gets `select` on `app_config` and `execute` on `invite_preview`, `invite_preview_v2`, `friend_invite_preview` (the link code is the credential) and `email_unsubscribe` (which needs a signed token), and nothing else. The public `avatars` and `group-covers` buckets serve files by URL without signing in; listing `group-covers` takes membership of the group.
1. **Grants.** Every table starts with `revoke all ... from anon, authenticated`, then each migration grants back only the columns a client may touch. For example `profiles` grants `update (display_name, avatar_path, timezone, default_currency, locale)`, so a client cannot set `deleted_at` even on its own row. In the database, `anon` gets `select` on `app_config` and `execute` on `invite_preview`, `email_unsubscribe` (which needs a signed token), `guest_link_preview` and `set_guest_availability` (which need a guest link code), the five quick poll RPCs (`create_quick_poll`, and four that need a poll code), and nothing else. The public `avatars` and `group-covers` buckets serve files by URL without signing in; listing `group-covers` takes membership of the group.
1. **Row Level Security.** Enabled on every table in `public`. Policies answer "which rows" using helpers from the `private` schema. Policies use `(select auth.uid())` and `group_id = any (array(select private.my_group_ids()))` so Postgres evaluates them once per statement instead of once per row, and can read only the caller's rows through the `group_id` indexes.
1. **Security definer RPCs.** Multi-row writes (expense plus splits, settle up, joining, role changes, scheduling) have no insert or update policy at all. They go through `public.*` functions that run as the owner, start with `private.require_user()` (signed in, account not closed) and `private.require_member(group_id)`, then check the role rules themselves. All of them set `search_path = ''` and schema-qualify every name.
1. **Triggers and constraints** hold invariants no client can skip: exactly one owner per group, splits sum to the amount, group currency locked once money exists, `comments.group_id` copied from the parent, only the author edits a comment body.

### The private schema

`private` is not in `[api].schemas`, so PostgREST never exposes it. `revoke all on schema private from public` plus `alter default privileges ... revoke execute on functions from public` means a new function is callable by nobody until a migration grants it. API roles get `usage` on the schema and `execute` only on the policy helpers (`is_group_member`, `group_role`, `is_group_admin`, `my_group_ids`, `my_event_ids`, `shares_group_with`, `my_contact_ids`, `can_manage_event`) and a few pure functions (`try_uuid`, `minor_units`, `convert_minor`, `is_time_zone`). The helpers are `security definer` so they can read `group_members` without recursing into its own policy, and they only ever answer questions about `auth.uid()`.

Trigger functions, cron jobs, `require_user`, `require_member`, `member_balance`, `compute_splits`, `invoke_edge_function`, `notify`, `notification_channels` and `unsubscribe_token` are not executable by `anon` or `authenticated`. Private tables (`former_members`, `invite_sends`, `notification_categories`, `notification_types`, `email_outbox`, `signing_keys`, `import_batches`, `import_rows`, `request_keys`, `quick_poll_creates`, and the per call working tables `import_input`, `import_people`, `import_payer`, `import_rates`) are not readable by them either. `mfa_satisfied`, `session_active` and `check_request` are executable by every API role because PostgREST and the realtime policies call them as the caller. `private.mfa_recovery_codes` and `private.mfa_recover_attempts` are readable by nobody but their owner.

### Two-step sign in

Accounts can add an authenticator app (Supabase Auth TOTP). Supabase hands out an `aal1` token after the password, magic link or OAuth step and an `aal2` token once a code is verified; the database decides what an `aal1` token of such an account may do ([ADR 13](adr/0013-two-step-sign-in-enforced-in-the-database.md)).

- `private.mfa_satisfied()` is true unless the caller has a verified factor and an `aal1` token.
- PostgREST runs `private.check_request()` before every request (`pgrst.db_pre_request` on the `authenticator` role, set in `20261113100257_two_factor_enforcement.sql`). It raises `session_ended` (42501) for a token whose `session_id` is no longer in `auth.sessions` (signed out everywhere, or a password change elsewhere), then `mfa_required` (42501), so tables and RPCs alike are closed to a revoked session and to a half finished sign in.
- Realtime does not go through PostgREST, so each published table has a restrictive `select` policy, "two-step sign in done", on the same check.
- The app sends such a session to `/two-factor` (`needsSecondFactor()` in `apps/web/src/lib/auth.ts`, checked by the `_app` and `/welcome` routes). Turning two-step sign in off takes a fresh code; Supabase refuses to remove a verified factor from an `aal1` session.
- Storage: a restrictive policy on `storage.objects` ("two-step sign in done", every command, every bucket) applies the same check.
- Recovery: the caller's `aal1` token plus one recovery code, posted to the `mfa-recover` edge function, removes every factor (admin API) and then every code. Five tries per account per fifteen minutes (`record_mfa_recover_attempt`). The app refreshes the session, which no longer needs a second step. Turning two-step sign in off from Me clears the codes (`clear_mfa_recovery_codes`).
- Auth settings that back this up: TOTP on, `secure_password_change` (an emailed code for password changes from sessions older than a day), and security emails for password, email and authenticator changes and a newly linked sign in method (`supabase/config.toml`, bodies in `supabase/templates/`).

### Storage

Paths start with an owning id, and policies parse it with `storage.foldername(name)[1]`. `private.try_uuid` turns a malformed folder into `null` instead of an error, so a bad path is denied.

| Bucket         | Public read | Path prefix  | Write                                                                                   | Limits                     |
| -------------- | ----------- | ------------ | --------------------------------------------------------------------------------------- | -------------------------- |
| `avatars`      | yes         | `<user_id>`  | the user                                                                                | 5 MB, png/jpeg/webp/gif    |
| `group-covers` | by URL      | `<group_id>` | owner and admins of a live group; members list                                          | 10 MB, png/jpeg/webp       |
| `receipts`     | no          | `<group_id>` | members upload; the uploader (`owner_id`) or an admin replaces or deletes; members read | 10 MB, images, heic or pdf |

`create_expense` also refuses a `receipt_path` that does not start with `<group_id>/`, and `set_expense_attachments` and a check on `expense_attachments` do the same for every attachment, so an expense cannot point at another group's files. Attachments (up to five per expense) live in `receipts` too, so the member, uploader and two-step policies above cover every one of them ([ADR 21](adr/0021-receipt-scanning-and-attachments.md)).

### Edge function auth

Each function uses one of three schemes. `verify_jwt` is set per function in `supabase/config.toml`.

| Function              | `verify_jwt` | Credential                                       | Checked by                                                                                                                                                                                                              |
| --------------------- | ------------ | ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `delete-account`      | true         | the user's JWT                                   | the gateway, then `auth.getUser()`; the RPC runs as the caller so its own checks apply                                                                                                                                  |
| `notify`              | false        | `x-potluck-secret` header equal to `EDGE_SECRET` | `hasEdgeSecret()`, constant-time compare; only `private.invoke_edge_function` knows the secret (from Vault)                                                                                                             |
| `fx-sync`             | false        | same shared secret                               | same                                                                                                                                                                                                                    |
| `receipts-sweep`      | false        | same shared secret                               | same                                                                                                                                                                                                                    |
| `calendar-connect`    | true         | the user's JWT                                   | the gateway, then `auth.getUser()`, then one read as the caller so `private.check_request()` refuses an unfinished two-step sign in or a session signed out elsewhere; the rest runs with the service role              |
| `calendar-sync`       | false        | same shared secret as `notify`                   | `hasEdgeSecret()`; called by the `calendar-sync` cron through `private.invoke_edge_function`                                                                                                                            |
| `ics-feed`            | false        | `?token=` from `calendar_feed_tokens`            | lookup with the service role; unknown or short tokens get a plain 404. Calendar apps cannot send headers, hence the query string                                                                                        |
| `unsubscribe`         | false        | `?token=` signed unsubscribe token               | no privilege of its own: a POST (RFC 8058 one-click) calls the anon `email_unsubscribe` RPC with the publishable key; Postgres checks the HMAC. GET only redirects to the web page, which asks before changing anything |
| `mfa-recover`         | true         | the user's JWT (`aal1` is enough) and a code     | the gateway, then `auth.getUser()`; the code is checked by `mfa_recovery_code_matches` with the service role                                                                                                            |
| `cancel-email-change` | true         | the user's JWT                                   | the gateway, then `auth.getUser()`; refuses an unfinished two-step sign in by its `aal` claim                                                                                                                           |

The service-role client (`_shared/admin.ts`) bypasses RLS, so each function authorizes the caller before touching it.

## Realtime

The `supabase_realtime` publication carries `availability`, `event_guest_availability`, `expenses`, `expense_splits`, `settlements`, `activity`, `notifications`, `event_rsvps`, `events` and `group_members`. Realtime applies the subscriber's RLS `select` policies before it delivers a change, so a client only hears about rows it could read anyway. Each of these tables also has a restrictive policy that sends nothing to a session that still owes its two-step code.

Clients do not patch their cache from the payload. A change invalidates the matching TanStack Query keys and the query refetches through the normal RLS path. Each screen owns one channel, mounted while it is open; `notifications-<userId>` lives in the app layout and is the only one open on every screen. Channels opened through `useRealtime` (`apps/web/src/lib/realtime.ts`) get a `:<n>` mount counter suffix so a remount never joins the topic the previous mount is still leaving.

| Channel                  | Mounted by                                                                       | Tables (filter)                                                                                                                   | Refetches                                                                                                                      |
| ------------------------ | -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `notifications-<userId>` | app layout                                                                       | `notifications` (`user_id=eq.<userId>`)                                                                                           | the notification list and the unread badge; every `groups` key on a `group.deleted` or `group.restored` notification           |
| `groups-live`            | the Groups tab                                                                   | `group_members`, `expenses`, `settlements` (`group_id=in.(<my groups>)`), own joins                                               | every `groups` key: list, detail, invites, friends                                                                             |
| `groups-live-<groupId>`  | the group layout                                                                 | same three tables (`group_id=eq.<groupId>`)                                                                                       | same                                                                                                                           |
| `friends-live`           | the Friends page                                                                 | `expenses`, `settlements`, `group_members` (`group_id=in.(<my groups>)`), own joins                                               | the friends list with its net balances                                                                                         |
| `money:<groupId>`        | the Expenses, Balances and Totals tabs, Recently deleted, an expense detail page | `expenses`, `settlements`, `activity` inserts (`group_id=eq.<groupId>`)                                                           | group money queries, the changed expense, the activity feed, comments on a commented expense                                   |
| `payment:<paymentId>`    | a payment detail page                                                            | `settlements` (`id=eq.<paymentId>`), `activity` inserts (`group_id=eq.<groupId>`)                                                 | the payment, its comments                                                                                                      |
| `activity-feed`          | the Activity tab                                                                 | `activity` inserts (`group_id=in.(<my groups>)`), own joins                                                                       | the activity feed                                                                                                              |
| `insights-live`          | the Spending screen                                                              | `expenses`, `settlements` (`group_id=in.(<my groups>)`), own joins                                                                | the cross-group totals                                                                                                         |
| `group-plans:<groupId>`  | the group's Plans tab                                                            | `events` (`group_id=eq.<groupId>`)                                                                                                | the group's event list and the timeline                                                                                        |
| `plan:<eventId>`         | an event page                                                                    | `availability`, `event_guest_availability`, `event_rsvps` (`event_id=eq`), `events` (`id=eq`), `activity` inserts (`group_id=eq`) | heatmap, `best_slots`, requests; guests, their slots and link usage; the event, timeline and group event list; RSVPs; comments |

The cross-group channels (`groups-live`, `friends-live`, `activity-feed`, `insights-live`) go through `useMyGroupsRealtime` (`apps/web/src/features/groups/use-groups.ts`): they wait for the group list, filter every table to `group_id=in.(...)` over the viewer's group ids so the server does not fan every change in the database out to the socket for RLS to sift, and also listen for `group_members` inserts with `user_id=eq.<viewer>`. A join refreshes the group list, which resubscribes with the new id. Realtime caps an `in` filter at 100 values; past that the channel falls back to unfiltered and relies on RLS. Realtime cannot filter delete events, so the channels that watch `group_members` keep an unfiltered listener for its deletes (leaving, removals); any of those also refreshes the group list.

Channels batch invalidations for 300 ms (`useBatchedInvalidate` in `apps/web/src/lib/realtime.ts`) so a friend dragging across twenty cells, or the several change events one expense save emits, cause one refetch, not twenty. The notifications channel invalidates per event; it fires rarely enough that batching would not matter.

## Scheduled jobs

All jobs are `pg_cron` entries created by migrations, so every environment gets the same schedule. `cron.schedule` with an existing name updates the job, which keeps the migrations rerunnable. Times are UTC.

| Job                              | Schedule       | Runs                                                                 | Does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| -------------------------------- | -------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `materialize-recurring-expenses` | `10 0 * * *`   | `private.materialize_recurring_expenses()`                           | Writes due recurring templates as real expenses, catching up at most 12 periods per template. Deactivates templates whose payer or people left or closed their account, logging `recurring.paused` and telling whoever set it up (a backstop: leaving, removal and `delete_my_account` already pause them right away, except in archived groups, where nothing runs anyway). Leaves a template due when no FX rate exists yet. Skips the due dates of a template naming two people with a block between them, posting nothing                                                                                      |
| `recurring-heads-up`             | `5,35 * * * *` | `private.send_recurring_heads_ups()`                                 | `recurring.upcoming` to everyone a template names (payers and people with a share), with their own share, at 09:00 on their local day before it posts (`profiles.timezone`, UTC when Postgres does not know it), or on the next run if that passed, never at or after 00:10 UTC on the posting date; a late one landing between 22:00 and 07:00 local is marked quiet and stays in the inbox (no push, no email). Once per person and occurrence (`private.recurring_heads_ups`). Skips paused templates, archived groups and templates naming someone who left; each person opts out with their Reminders setting |
| `event-reminders`                | `5 * * * *`    | `private.send_event_reminders()` then `private.finish_past_events()` | `event.reminder` to going and maybe, `rsvp.reminder` to members who have not answered, once per event starting in the next 24 hours. Then flips ended scheduled events to `done`                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `fx-sync`                        | `30 16 * * *`  | `private.invoke_edge_function('fx-sync')`                            | Asks the edge function to pull the day's ECB rates. The ECB publishes around 16:00 CET                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `receipts-sweep`                 | `40 3 * * *`   | `private.invoke_edge_function('receipts-sweep')`                     | Asks the edge function to delete receipt files older than a day that no expense or attachment uses (`orphan_receipts`), through the Storage API                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `email-notifications`            | `* * * * *`    | `private.send_email_notifications()`                                 | Does nothing while `app_config.email_notifications` is off. Otherwise hands `notify` the outbox rows whose subject has been quiet for 60 seconds, one email per expense (nothing if it was added and deleted inside the hold), re-checking settings, in batches of 50 per call. Re-sends batches with no report after 10 minutes (same batch id, the provider's idempotency key, when exactly the same rows go again; otherwise a new one), retries reported failures with backoff up to 5 attempts, drops rows older than a day                                                                                   |
| `monthly-summary`                | `0 15 1 * *`   | `private.send_monthly_summaries()`                                   | One `summary.monthly` notification (inbox card, email when on, never push) for everyone with a non-zero balance, about the month that just ended                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `purge-import-batches`           | `*/15 * * * *` | `delete from private.import_batches`                                 | Drops staged import parts older than an hour (an import nobody finished), with their rows                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `purge-invite-sends`             | `20 3 * * *`   | `delete from private.invite_sends`                                   | Drops invite log rows older than a week; the daily invite limit only reads the last day                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `purge-quick-polls`              | `25 * * * *`   | `private.purge_quick_polls()`                                        | Deletes quick polls past `expires_at` with their answers and slots, and create log rows older than an hour                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `calendar-sync`                  | `* * * * *`    | `private.request_calendar_sync()`                                    | Does nothing while `app_config.google_calendar_sync` is off or no active connection is dirty with a free lease and no future `retry_at`. Otherwise asks the `calendar-sync` function to push the claimed connections' plans to Google                                                                                                                                                                                                                                                                                                                                                                              |

Each recurring template (in both recurring jobs) runs inside its own `begin ... exception` block, so one bad template logs a warning and the rest still run.

## Money conventions

- **Integer minor units.** Every amount is a `bigint` in the currency's minor unit: cents for USD, yen for JPY, fils for KWD. `private.minor_units()` and `minorUnits()` in `packages/core/src/currency` share the same ISO 4217 table (0, 2 or 3 digits). No floats anywhere, in SQL or TypeScript. Core uses `BigInt` for intermediate products.
- **Rounding is half away from zero.** Postgres `round(numeric)` does this; `convert()` in core reproduces it, so a client preview equals the stored value.
- **Largest remainder, uuid tie-break.** Splitting an amount by weights gives everyone `floor(amount * w / sum)`. The leftover units go one each to the largest fractional remainders. Ties go to the smaller user id compared as plain code points, which matches Postgres `uuid` ordering. `allocate()` in core, `private.compute_splits()` and the `group_balances` view all use this rule, so the same input gives the same cents on every client and on the server. Percent, shares and the equal part of an adjustment split all round this way, so the same split typed as percents, shares or adjustments puts the extra cent on the same person (`split-remainder.test.ts` and `31_split_rounding.test.sql` share the cases).
- **Fixed-point weights.** Percent and shares weights are scaled to 6 decimals before splitting. Percent weights must sum to exactly 100. The expense form keeps typed percents exactly as typed (no rebalancing) and blocks saving until they make 100; cents are only worked out from them.
- **FX snapshot.** `fx_rate` is written once, when the expense or settlement is saved: the latest `fx_rates` row on or before `spent_at` (settlements: the day they were paid, today unless one was picked), with the inverse pair as a fallback. Clients cannot send a rate, except in an import: a row may carry the rate its Potluck file was written with, or one the importer typed for a day without a stored rate ([ADR 18](adr/0018-export-backup-and-import.md)). Editing an expense keeps its rate unless the currency changes. A missing rate raises `fx_rate_unavailable`.
- **Rates travel as text.** `fx_rate` is `numeric(24,12)`, up to 24 digits; a JS number keeps about 16. `packages/api` selects `fx_rate::text` and `rate::text`, and `convert()` / `invertRate()` in core work on the decimal text, so a client total matches `group_balances` to the minor unit even for rates like 16000.123456789012.
- **Convert once per expense.** Balances convert the expense total into group currency once, spread that converted total over the payers (by what each paid) and over the splits (by share), both by largest remainder. Each expense nets to exactly zero in group currency. A refund flips the signs.
- **Spending totals have twins.** `expense_ledger` and `spending_summary` match `ledgerLines` and `spendingSummary` in `packages/core/src/insights` (same cases in `25_search_insights.test.sql`); a change to how a balance is computed changes `group_balances`, `expense_ledger` and core together ([ADR 17](adr/0017-search-and-spending-totals-in-sql.md)). The web search, filters, Totals and Recently deleted live in `apps/web/src/features/insights/`.

## Time zones

- Instants are `timestamptz` and travel as UTC ISO strings. Calendar dates (`spent_at`, `window_start`, `window_end`, `next_run_on`) are `date` with no zone; `packages/i18n` renders them pinned to UTC so June 12 stays June 12 for everyone.
- `profiles.timezone` (IANA) is the viewer's zone, UTC included; the device zone stands in only while the profile loads or when it has none (`resolveTimeZone` in `apps/web/src/lib/locale.ts`, used by every screen). `formatDate` and friends in `packages/i18n` require a `timeZone` argument and never fall back to the host zone.
- `events.timezone` is the zone the availability grid is drawn in. A cell is a wall-clock time in that zone, stored as its UTC instant in `availability.slot_start`. `buildSlots()` in core skips wall times that do not exist (spring forward) and uses the first of a repeated hour (fall back), so "8 pm" stays 8 pm across a DST change. `set_availability` checks every slot against the same grid with `at time zone`. The web grid keeps rows and columns on that event-zone grid and labels them in the viewer's zone: each row takes the viewer time most of its slots share, and a day the viewer's clock moved against (a DST switch inside the window) shows how far its cells sit off the row labels ("+1 h"). Every viewer hour gets an axis label, so an hourly poll seen from a half hour zone reads "3:30 AM", "4:30 AM".
- Cron runs in UTC. `materialize-recurring-expenses` uses `current_date` in UTC.

## Edge functions

- `notify`: fans a notification out to web push (VAPID), and sends outbox batches (`{ batch, emails }`) through the sender in `notify/sender.ts` (Resend's batch endpoint; off until `RESEND_API_KEY` and `EMAIL_FROM` are set). It answers at once, sends in the background (`EdgeRuntime.waitUntil`) with backoff on rate limits, and reports each batch with `email_outbox_report`. Expo push tokens are skipped until the native app ships.
- `unsubscribe`: one-click unsubscribe target (RFC 8058) for the `List-Unsubscribe` header.
- `ics-feed`: per-user `.ics` subscription URL (token in query string). Its plans come from `calendar_events_for` and the rule in `_shared/calendar/entries.ts`, the same as Google sync: a plan the owner declined is left out, a maybe is `STATUS:TENTATIVE`, a called off one `STATUS:CANCELLED`, and a plan with no end ends `duration_minutes` after it starts. The line naming the group is in the owner's `profiles.locale` (English fallback), as in Google.
- `calendar-connect`: links and unlinks a Google account (`{ action: 'start' | 'finish' | 'disconnect' }`). Start stores a PKCE verifier under the sha256 of a random `state` and returns the consent URL; finish takes the `code` and `state` the app's `/me/calendar` page got back, checks the state is the caller's and under 10 minutes old, trades the code for tokens and keeps the refresh token in Vault. It refuses a grant without `calendar.app.created` or without a refresh token (`calendar_scope_missing`, and revokes it). Disconnect deletes the Potluck calendar, revokes the token, and deletes the row; while Google cannot be reached to delete the calendar it answers `calendar_provider_error` and keeps the row and its token, and so does finishing a connect of a different account (the new grant is revoked). The redirect URI is `APP_URL/me/calendar`, built on the server. Errors: `invalid_request`, `calendar_link_expired`, `calendar_scope_missing` (400), `not_authenticated` (401), `calendar_provider_error` (502), `calendar_not_configured` (503, no `GOOGLE_CALENDAR_CLIENT_ID` / `GOOGLE_CALENDAR_CLIENT_SECRET` or the flag is off).
- `calendar-sync`: the push engine in `_shared/calendar/` ([ADR 23](adr/0023-calendar-sync-to-google-and-feeds.md)). It claims up to 20 dirty connections, answers 202 and works in `EdgeRuntime.waitUntil`. Per connection: refresh the access token, check the Potluck calendar (make a new one if the user deleted it), diff the desired plans against `calendar_sync_items` by content hash, and put or delete only the difference. The Google event id is the plan id without dashes, so a run that died after an insert never makes a duplicate. Provider errors are classified once in `google.ts`: a refused refresh token or a 403 that is not a rate limit is `reconnect`, rate limits, 5xx, network failures and an access token that stopped working mid run (401) are `retry`, and any other 4xx is `rejected`: for one plan the run carries on with the other changes and then ends as `retry`. A stored time zone that is not an IANA name is left off the event or the new calendar.
- `fx-sync`: daily FX rates from Frankfurter.
- `receipts-sweep`: deletes orphaned receipt files listed by `orphan_receipts` (service role only), through the Storage API so the stored objects go too ([receipts](receipts.md)).
- `delete-account`: first removes the Potluck calendar of the caller's linked Google account, revokes its token and drops the link (after one read as the caller, so `private.check_request()` applies before anything is removed); when Google cannot be reached it logs that and goes on, and `delete_my_account()` drops the link, leaving the calendar in Google. Then it runs `delete_my_account()` as the caller and soft deletes the auth user with the service role.
- `mfa-recover`: trades a two-step recovery code for removing the caller's authenticator factors (logic in `recover.ts`, tested under Node).
- `cancel-email-change`: calls off a pending email change by setting the address back to the current one with the admin API.
- `notify` writes push copy in the recipient's `profiles.locale` (`notify/copy.ts`, English fallback).

There is no `og-invite` function yet. Invite links render the SPA, so link previews show the generic app title.

## Hosting

- Web: Cloudflare Workers static assets, worker `potluck` (`apps/web/wrangler.jsonc`), https://potluck.fermulate.com (custom domain, [ADR 10](adr/0010-custom-domains.md)); https://potluck.potluck-web.workers.dev still serves the same worker. PR previews are worker versions with a `pr-<number>` alias. User guide: https://docs.potluck.fermulate.com (repo `Fermulate/potluck-docs`).
- Backend: Supabase project `mzotlkpghnrwbezcazld`.
- Email: auth email goes through Resend SMTP from `Potluck <no-reply@fermulate.com>` (`[remotes.production.auth.email.smtp]` in `supabase/config.toml`, 30 an hour), with the templates in `supabase/templates/`. Notification email is built and off until `app_config.email_notifications` is turned on ([launch checklist](launch-checklist.md#3-email)).
