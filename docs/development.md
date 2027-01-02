# Development

Everything you need to run Potluck on your machine and change it. For how changes get reviewed and merged, see [CONTRIBUTING.md](../CONTRIBUTING.md).

## Prerequisites

| Tool    | Version                          | Notes                                                                                                                          |
| ------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Node.js | 22.18 or newer (`.nvmrc`: 22)    | `engine-strict=true` in `.npmrc` fails the install on an older Node; 22.18 adds the type stripping `pnpm test:functions` needs |
| pnpm    | 9 (`packageManager` pins 9.15.9) | `corepack enable` picks the pinned version                                                                                     |
| Docker  | recent Docker Desktop or Engine  | runs the local Supabase stack                                                                                                  |
| Git     | any recent                       | on Windows, see [Windows notes](#windows-notes)                                                                                |

The Supabase CLI comes in as a dev dependency, so `pnpm db:start` works without a global install. `npx supabase <command>` runs the same binary for commands without a script.

## First run

```sh
git clone https://github.com/Fermulate/potluck.git
cd potluck
pnpm install
pnpm db:start                 # Postgres, Auth, Storage, Realtime, Studio in Docker
cp .env.example .env.local    # then paste the publishable key printed by db:start
pnpm dev                      # http://localhost:5173
```

`db:start` applies every migration and loads `supabase/seed.sql`, so you can sign in straight away with a [demo account](#demo-data).

## Environment variables

The web app reads `.env.local` from the repo root (`envDir` in `apps/web/vite.config.ts`). Only `VITE_*` variables reach the browser, and everything in them is public.

| Variable                        | Local value                                        | What it is                                                                                                                   |
| ------------------------------- | -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `VITE_SUPABASE_URL`             | `http://127.0.0.1:54321`                           | Supabase API URL                                                                                                             |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | printed by `pnpm db:start` (`npx supabase status`) | publishable (anon) key. RLS decides what it can do                                                                           |
| `VITE_APP_URL`                  | `http://localhost:5173`                            | base URL for links the app builds (invites, redirects) and for the social preview tags and site name JSON-LD in `index.html` |
| `VITE_VAPID_PUBLIC_KEY`         | empty, or your own key                             | web push public key. Leave empty to turn push off locally                                                                    |
| `VITE_DOCS_URL`                 | empty                                              | user guide that help links open. Empty means the public guide at `https://docs.potluck.fermulate.com`                        |

`pnpm build` (a production build) stops with an error when `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY` or `VITE_APP_URL` is missing, so a deploy can never ship pointing at a local Supabase or with a literal `%VITE_APP_URL%` in `index.html`. `pnpm dev` and the unit tests keep working without them.

`.env` and `.env.*` are git-ignored except `.env.example`. Server-side secrets never go in these files; see [deployment.md](deployment.md#edge-function-secrets).

## Local Supabase

`supabase/config.toml` drives the local stack. Ports:

| Service                                     | URL                                                       |
| ------------------------------------------- | --------------------------------------------------------- |
| API (PostgREST, Auth, Storage)              | http://127.0.0.1:54321                                    |
| Postgres                                    | `postgresql://postgres:postgres@127.0.0.1:54322/postgres` |
| Studio                                      | http://127.0.0.1:54323                                    |
| Email catcher (sign-up and magic link mail) | http://127.0.0.1:54324                                    |

Local auth differs from production on purpose: email confirmation is off, the minimum password length is 6, and MFA is off. The production values are under `[remotes.production]` in the same file.

Useful commands:

```sh
pnpm db:start        # start the stack (no-op if it is already running)
npx supabase status  # URLs and keys again
pnpm db:reset        # drop and rebuild from migrations + seed
npx supabase stop    # stop containers, keep data
```

### Shared local stack

There is one stack per machine. `project_id = "potluck"` and the ports above are fixed, so every clone and every worktree (`.claude/worktrees/*` included) talks to the same containers and the same database.

- `pnpm db:reset` drops all data and applies the migrations of the checkout you run it from, for everyone. Run it only when nobody else (another worktree, another agent) is using the stack, and expect `pnpm db:test` and `pnpm verify:db` to test whatever schema was reset last.
- Do not `supabase stop` a stack you did not start.
- e2e runs create users and set today's EUR to USD rate in this database.
- To get a separate stack for one checkout, change `project_id` in its `supabase/config.toml` and move every `port`, `shadow_port` and `inspector_port` value to a free block (for example 55321 and up), then point `VITE_SUPABASE_URL` and the publishable key in that checkout's `.env.local` at it. Do not commit that change.

### Worktrees

- Each worktree needs its own `pnpm install` and a copy of `.env.local` (Claude Code copies the files listed in `.worktreeinclude`).
- `.claude/worktrees/` is ignored by git, ESLint and Prettier, so linting the main checkout never walks into a worktree.
- Two checkouts can run e2e at once only on different ports: `E2E_PORT=4174 pnpm e2e`.

### Edge functions locally

Database hooks (`notify` on new notifications, the daily `fx-sync`) do nothing locally, because the Vault secrets `project_url` and `edge_secret` do not exist there. That keeps tests and seeding from making network calls.

To work on a function, serve it and call it yourself:

```sh
# supabase/functions/.env (git-ignored)
EDGE_SECRET=any-long-random-string
VAPID_PUBLIC_KEY=...
VAPID_PRIVATE_KEY=...
VAPID_SUBJECT=mailto:you@example.com
APP_URL=http://localhost:5173
```

```sh
npx supabase functions serve --env-file supabase/functions/.env
curl -X POST http://127.0.0.1:54321/functions/v1/fx-sync \
  -H "x-potluck-secret: any-long-random-string"
```

Generate a VAPID key pair with `npx web-push generate-vapid-keys`. `SUPABASE_URL`, `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` are injected by the runtime.

To exercise the hooks end to end, create the two Vault secrets in your local database, with `project_url` set to an address the database container can reach (for example `http://host.docker.internal:54321`), and `edge_secret` equal to `EDGE_SECRET`.

## Demo data

`supabase/seed.sql` writes through the real RPCs, so balances, activity and notifications look like production. All dates are relative to now.

| Email               | Name       | Role                               |
| ------------------- | ---------- | ---------------------------------- |
| `ava@potluck.test`  | Ava Chen   | owns Hike crew                     |
| `ben@potluck.test`  | Ben Ortiz  | owns Roommates, admin of Hike crew |
| `cleo@potluck.test` | Cleo Park  | admin of Roommates                 |
| `dev@potluck.test`  | Dev Patel  | admin of Dim sum club              |
| `eli@potluck.test`  | Eli Novak  | member                             |
| `fay@potluck.test`  | Fay Okafor | owns Dim sum club, 1:1 with Ava    |

Password for all of them: `potluck-demo`. Open http://localhost:5173/join/hikecrew-demo to try the invite flow. The seed also has about 30 expenses across every split type (one in EUR), settlements, a polling hike with availability from five people and an open request, and a scheduled taco night with RSVPs.

For performance work, `supabase/snippets/perf_volume.sql` adds 40 more accounts (`perf01`..`perf40@perf.potluck.test`, same password) with 15 groups, 3,000 expenses, settlements and 40 events, and `supabase/snippets/perf_hot_paths.sql` prints `EXPLAIN (ANALYZE, BUFFERS)` for the hot read paths as one of them. Both are for the local database only; see [dogfood/performance.md](dogfood/performance.md).

## Scripts

Run from the repo root. Turbo runs the per-package scripts in dependency order and caches what it can.

| Command               | What it does                                        |
| --------------------- | --------------------------------------------------- |
| `pnpm dev`            | Vite dev server for `apps/web`                      |
| `pnpm build`          | production build of every package that has one      |
| `pnpm typecheck`      | `tsc --noEmit` in every workspace                   |
| `pnpm lint`           | ESLint over the repo, zero warnings allowed         |
| `pnpm test`           | Vitest in every workspace                           |
| `pnpm test:coverage`  | Vitest with the coverage thresholds CI enforces     |
| `pnpm test:functions` | Node tests for the edge function helpers            |
| `pnpm e2e`            | Playwright journeys (see [testing.md](testing.md))  |
| `pnpm verify`         | every check of the CI check job                     |
| `pnpm verify:db`      | every check of the CI db job                        |
| `pnpm format`         | Prettier over the repo                              |
| `pnpm db:start`       | start local Supabase                                |
| `pnpm db:reset`       | rebuild the local database from migrations and seed |
| `pnpm db:types`       | regenerate `packages/api/src/database.types.ts`     |
| `pnpm db:test`        | run the pgTAP tests in `supabase/tests`             |
| `pnpm gen:routes`     | regenerate `apps/web/src/routeTree.gen.ts`          |
| `pnpm gen:schema`     | regenerate `supabase/schema/current.sql`            |
| `pnpm gen:map`        | regenerate `docs/agent-map.json`                    |
| `pnpm gen:skills`     | copy `.agents/skills` to `.claude/skills`           |
| `pnpm gen` / `gen:db` | the generators without / with the database          |

Filter to one package with `pnpm --filter @potluck/core test`, run one file with `pnpm --filter @potluck/core exec vitest run src/currency/currency.test.ts`, or run Vitest in watch mode inside a package with `pnpm vitest`.

Every generated file has a `--check` mode that `pnpm verify` or `pnpm verify:db` runs, so a stale one fails CI with the command to fix it.

## Windows notes

- **Path length.** pnpm's virtual store paths can pass the Windows limit, which shows up as `ERR_PACKAGE_IMPORT_NOT_DEFINED` from Vite or Vitest. The repo's `.npmrc` sets `virtual-store-dir-max-length=50` to prevent it. If you still hit it (an old `node_modules`, or a global config overriding it), delete `node_modules` and reinstall with the variable set:

  ```sh
  export npm_config_virtual_store_dir_max_length=50
  pnpm install
  ```

  `git config --global core.longpaths true` avoids the same problem in Git.

- **Line endings.** `.gitattributes` forces LF. If your editor writes CRLF, Prettier and ESLint will complain.
- **Shell.** The repo scripts are plain Node (`scripts/*.mjs`), so they run the same from Git Bash, WSL or PowerShell.
- **Non-interactive shells** (CI, coding agents): `export CI=true` stops pnpm and turbo from prompting.
- **Docker.** Docker Desktop with the WSL 2 backend runs the Supabase stack. Give it at least 4 GB of memory.

## Regenerating database types

`packages/api/src/database.types.ts` is generated from the local database. After any migration:

```sh
pnpm db:reset   # apply the migration from scratch
pnpm db:types   # supabase gen types typescript --local, then prettier
```

Commit the regenerated file in the same PR as the migration. Do not edit it by hand. `pnpm gen:db` regenerates it together with the schema snapshot and the agent map.

## The schema snapshot

`supabase/schema/current.sql` is `supabase db dump` of the `public` and `private` schemas after every migration ran, plus the realtime publication and the cron jobs. Functions are redefined across migrations (`settle_up` has three versions), so this is the one place to read the live definition of a table, policy or function. `pnpm gen:schema` regenerates it; CI fails when it is stale. [`agent-map.json`](agent-map.json) indexes it: each RPC's arguments, grants and error codes, and the newest migration that defines it.

## Writing a migration

1. `npx supabase migration new <short_name>` creates `supabase/migrations/<timestamp>_<short_name>.sql`. Never pick a timestamp by hand, and make sure it sorts after the newest migration on `main` (rebase and rename if not): a later `create or replace` silently wins over an earlier one, whatever the merge order.
2. Redefining a function: copy its live body from `supabase/schema/current.sql`, not from the migration that first created it, and say so in the header ("Body as in X plus ...").
3. Follow the existing patterns:
   - `revoke all ... from anon, authenticated`, then grant the exact columns clients need.
   - `alter table ... enable row level security` and policies for every new table in `public`. Use `(select auth.uid())` and the helpers in `private`. For membership checks on read policies write `group_id = any (array(select private.my_group_ids()))`: it runs once per statement and, unlike `in (select ...)`, can use the `group_id` index.
   - Functions: `security definer` only when they must bypass RLS, always `set search_path = ''`, schema-qualify every name, raise errors as `message = '<snake_case_code>', detail = '<English>', errcode = '<sqlstate>'` with `PT404` for not found (never `P0002`, which old files still show).
   - New `public` functions: `revoke execute on function public.<name>(...) from public, anon;` then `grant execute ... to authenticated, service_role;`. Supabase's default privileges grant execute on new public functions to `anon`; only `invite_preview`, `email_unsubscribe`, `guest_link_preview` and `set_guest_availability` are meant to be anon-callable.
   - Balance-moving RPCs share lock the group row (`perform 1 from public.groups g where g.id = gid for share`) before `private.require_member` and before any expense or payment row; bulk settles take it `for no key update` instead (see the lock order in [architecture](architecture.md)). Writes into a group call `private.require_unarchived` (money) or `private.require_group_open` (everything else). One exception: small immutable SQL helpers evaluated per row (`private.minor_units`, `private.convert_minor`) use a SQL-standard body (`return ...`) and no `set` clause, so the planner can inline them. Those bodies are bound when the function is created, so the caller's search path cannot change them. `supabase db advisors` reports them as `function_search_path_mutable`; that warning is expected.
   - Helpers that clients must not call go in `private` and get an explicit `grant execute` only if a policy needs them.
   - Additive only. A breaking RPC change is a new `_v2` function ([ADR 8](adr/0008-additive-migrations-and-versioned-rpcs.md)).
4. If the change affects money or scheduling rules, change the matching function in `packages/core` too and test both.
5. Give every new error code wording (see [Adding strings](#adding-strings)) and add it to the error list in [architecture.md](architecture.md#errors).
6. Update `supabase/tests/01_schema.test.sql` if you added a table, a public RPC, an anon-callable RPC, a realtime table, an `app_config` key or a cron job (its header lists what it pins), and bump `plan(N)`.
7. `pnpm db:reset`, `pnpm db:test`, `pnpm gen:db`, then `pnpm verify:db`.
8. Update [architecture.md](architecture.md) if you added a table, RPC, bucket, channel or job.

Never change the schema in the Supabase dashboard. Production is only changed by `supabase db push` from the deploy workflow.

## Writing pgTAP tests

Tests live in `supabase/tests/*.test.sql` and run in file name order. `000_setup.test.sql` installs helpers in a `tests` schema:

| Helper                                                         | Does                                                                          |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `tests.create_user('alice')`                                   | auth user `alice@test.local`, returns the id                                  |
| `tests.uid('alice')`                                           | that user's id                                                                |
| `tests.login('alice')` / `tests.login_anon()`                  | switch to the `authenticated` or `anon` role with JWT claims                  |
| `reset role`                                                   | back to the superuser                                                         |
| `tests.group_with(owner, members[], admins[], name, currency)` | builds a group directly, returns its id. Everything after `owner` is optional |
| `tests.remember('g', id)` / `tests.id('g')`                    | stash ids between statements                                                  |
| `tests.people('alice', 'bob')`                                 | split payload `[{user_id}, ...]`                                              |

A test file is one transaction that rolls back:

```sql
begin;
select plan(3);

select tests.create_user('owner');
select tests.create_user('stranger');
select tests.remember('g', tests.group_with('owner'));

select tests.login('stranger');
select is((select count(*)::int from public.groups), 0, 'non-members see no groups');
select throws_ok(
  format($$ select public.create_invite(%L) $$, tests.id('g')),
  '42501', 'not_a_member', 'non-members cannot invite'
);

select tests.login('owner');
select lives_ok(
  format($$ select public.create_invite(%L) $$, tests.id('g')),
  'the owner can invite'
);

select * from finish();
rollback;
```

For every policy, test both sides: who can read or write, and who cannot. For every RPC, test the rejections, not only the happy path.

`plan(N)` is a hand count; `finish()` fails with "planned N but ran M" when it is off. Two files share the prefix `14_`; a new file takes the next free number after the highest one (`ls supabase/tests`). Run one file with `npx supabase test db supabase/tests/000_setup.test.sql supabase/tests/<file>.test.sql`.

## Adding strings

1. Find the feature file in `packages/i18n/src/en/` (`groups.ts`, `money.ts`, `plans.ts`, ...). Add the key there, never in `en.ts`.
2. Use `{name}` placeholders and pass already formatted values (`formatMoney`, `formatDate`). For counts, add `_one` and `_other` (and optionally `_zero`) siblings and look up the base key with `{ count }`.
3. No em or en dashes in copy. The voice notes are at the top of `en.ts` and in [design.md](design.md).
4. In code: `t('expenses.paidSummary', { name, amount })`. A wrong key or a missing placeholder fails `pnpm typecheck`.

Error codes from the database: `errorMessage(error, scope)` in `apps/web/src/lib/errors.ts` tries the screen's scope first (`expenses.errors.<code>` in `en/money.ts`, `events.errors.<code>` in `en/plans.ts`, `quickPolls.errors.<code>` in `en/quick-polls.ts`, `savings.errors.<code>` in `en/savings.ts`), then the auth codes, then `errors.codes.<code>` in `en/shell.ts`, then a generic message. Put the wording in the scope of the screen that shows it, or in `errors.codes` when several do. `apps/web/src/lib/server-codes.test.ts` fails when a code raised in any migration has no wording.

A new namespace needs one line in `en.ts` to add it to the dictionary.

## Export, backup and import

[ADR 18](adr/0018-export-backup-and-import.md) has the decisions and [backup-format.md](backup-format.md) the JSON format. Notes for working on it (kept out of the AGENTS.md files, which have a size limit):

- **SQL.** `import_expenses` repeats the checks `private.save_expense` makes, as set queries (for speed), and sends every payment through `private.check_payment`. A new expense rule goes in both places. While an import runs, `potluck.importing` holds the group id and triggers on `activity` and `notifications` drop the per row entries for that group: keep new per row side effects going through those tables, or check the setting yourself.
- **Core.** `packages/core/src/portability/` holds CSV reading and writing, Potluck's spreadsheet export (`ledgerCsv`) and its reader, the Splitwise reader, `planImport` (file rows to `import_expenses` rows, with the rate each row gets) and the backup schema. The export's balance columns come from `expenseEffect`; keep the round trip tests passing. `nearestRate` picks the same stored rate the server holds a typed rate against.
- **Web.** Everything lives in `apps/web/src/features/export-import`. Every spreadsheet goes through `groupCsv` / core `ledgerCsv` with `ledgerLabels()`, files are saved with `saveFile`, and import files are read by `readFile` (a worker for large files), then planned in core. Seats are members, so a name in a file can be matched to one (labelled "not on Potluck yet").
- **Strings.** The copy is the `transfer` namespace. `transfer.csv` names the spreadsheet columns, which the import reads back in the current language and in English, so renaming one breaks reading older files in that language: translate it once and leave it.

## Adding a route

Routes are files under `apps/web/src/routes/`, picked up by the TanStack Router Vite plugin, which regenerates `routeTree.gen.ts` while `pnpm dev` or `pnpm build` runs. Without Vite, `pnpm gen:routes` does the same (a new route fails `pnpm typecheck` until the tree is regenerated). Do not edit that file.

- Signed-out pages must be added to the public paths in `apps/web/src/features/shell/use-auth-redirects.ts`, or signing out on them redirects to `/sign-in`.

- Signed-in screens go under `routes/_app/`. The `_app.tsx` layout redirects to `/sign-in` without a session, to `/welcome` until the account is onboarded, and renders the shell from `features/shell/app-layout.tsx` (side rail, bottom tabs, quick-add sheet).
- `$param` segments become params: `routes/_app/groups/$groupId/balances.tsx` is `/groups/:groupId/balances`.
- Files and folders starting with `-` are ignored by the router (`routes/-dev-kit/`), so colocated helpers go there.
- Keep route files thin. Put screens and hooks in `apps/web/src/features/<feature>/` and import them.
- Code splitting is automatic (`autoCodeSplitting: true`).
- Route files are part of the first download, so keep their non-component parts light: no schema libraries (search params use `src/lib/search.ts`) and no feature modules. A `validateSearch` returns every key it owns, `undefined` when the value is no good: TanStack Router lays validated params over the raw ones, so a dropped key would still reach the screen as whatever the address held (`?q=30` is the number 30; text params take it back as `"30"` with `textValue`). A `loader` that calls `prefetch.<screen>()` from `src/lib/prefetch.ts` starts the screen's queries while its code loads; it must not await them.
- `/` is prerendered at build time (`prerender-landing.ts`) and, for signed-out visitors, stays static apart from the demo. A change to the landing page shows up there automatically; anything on it must render without a browser (no `window` during render). `pnpm dev` does not prerender.

```tsx
// apps/web/src/routes/_app/groups/$groupId/recurring.tsx
import { createFileRoute } from '@tanstack/react-router'
import { RecurringScreen } from '@/features/recurring/recurring-screen'

export const Route = createFileRoute('/_app/groups/$groupId/recurring')({
  component: RecurringScreen,
})
```

Deep links work in production because the Worker serves `index.html` for unknown paths.

## Web feature notes

Notes for changing particular screens in `apps/web`. The general rules are in `apps/web/AGENTS.md`.

- Categories: pick with `CategoryPicker` (`features/expenses/form/category-picker.tsx`, the five categories the group uses most, the rest behind "More", plus a row of subcategories) and label with `categoryLabel()`. A new expense's category follows core `suggestCategory` (group history from `categoryHistoryQueryOptions`) until someone taps one. Subcategories are stored as their own ids; totals and charts roll them up with core `parentCategory()`.
- Groups ([ADR 20](adr/0020-group-types-restorable-deletes-and-shared-notes.md)): a deleted group is gone from every query for 30 days; "Recently deleted" (`features/groups/recently-deleted.tsx`) reads `my_deleted_groups`, and its old address shows the deleted page with Restore (`MissingGroup`). Covers render through `GroupCover` / `coverSrc()` (public URL, works signed out). The Notes tab (`notes-page.tsx`) saves with a base version and subscribes to `group_whiteboards`, refetching through `useRealtime`'s `onSubscribed` once the channel joins (an edit saved while it was joining sends no change event, and every channel asks Realtime to hold `SUBSCRIBED` until Postgres changes flow with `postgres_changes_options.wait`; the plan page's `useEventRealtime` does the same for paints and guest answers); keep that pattern for any other shared text. Long names with no spaces use `wrap-anywhere`, not `break-words`, so they cannot widen a grid column or the phone page.
- Loading, failing, empty: a failed read must never look like loading or like an empty list. Before its skeleton and its empty state, a screen asks `loadProblem(...queries)` (`features/shell/load-state.ts`) and shows `LoadProblem` with Try again (`inline` for a part of a screen); `isNotFoundError()` picks out what does not exist, ids that are no ids included. `mfa_required` from any request refreshes the session: it leads to the code screen when a code is owed, and reads again when only the token was old. (Turning two-step sign in on ends the other devices' sessions in Supabase, so those get `session_ended` and sign in again.)
- Errors and offline: a screen that throws renders `RouteError` (`features/shell/route-error.tsx`, the router's `defaultErrorComponent` and the root's `errorComponent`) with Try again and Go home. An address no screen answers to renders `RouteNotFound` (same file) as a whole page at the root, even for a miss under a layout (`notFoundMode: 'root'`); both fallbacks are set in `features/shell/router-options.ts`, which `main.tsx` spreads into the router. `OfflineBanner` (root layout) shows while `useOnline()` (`src/lib/online.ts`, `navigator.onLine` plus its events) is false. A form in `MoneyPageShell` disables its save offline, shows `OfflineSaveNote` and calls `useWarnBeforeUnload` while its entry would be lost; do the same for any new save button there. A save that fails because Potluck could not be reached (`isNetworkError` in `src/lib/errors.ts`, classified once in the mutation's `onError`) gets no toast: the form stays as typed and read only (a `fieldset disabled` around its fields, also while the save is out) so a retry repeats exactly what was sent, `OfflineSaveNote` (`failed`) says so, the save button itself reads Try again (one action, never a second button beside it), and the group's money queries are invalidated so a save that did arrive shows up once back online. Saves are never retried by themselves. A new expense or payment carries one request id per form (`newRequestId` in `src/lib/request-id.ts`, kept in `useState`), sent with every try, so a retry after a lost reply returns the first save instead of a second (ADR 8, Request keys), and the success message describes the returned row, not the form; a new create form that can be retried does the same. A held payment form keeps showing the debt it was sent against (the same snapshot the settled screen uses), since the refetched debts may already count it.
- Going back: every `Sheet` (and dialog) has a history entry of its own while open, so the browser's back button and Android's back gesture close the top sheet and stay on the page (`packages/ui/src/back-to-close.ts`). The router never sees those entries: `closeSheetsOnBack` (`src/lib/back.ts`, called in `main.tsx`) makes each navigation wait until they are gone. Forward onto an entry whose sheet or form is gone steps straight off it. To go back from code use `useGoBack()`, never `router.history.back()`, which might only take the sheet's entry.
- A form that would lose what was typed asks once through `useDiscardGuard` (`features/shell/use-discard-guard.tsx`), on close, on back and on a link elsewhere: the expense form, the plan form and the edit plan sheet. Call `release()` before navigating after a save. In a sheet pass `inSheet` and give `close` to the sheet's `onOpenChange` (`EditPlanSheet`). Form tests without a router mock it with `src/test/discard-guard.ts`.
- Typed amounts (`packages/ui/src/decimal-input.ts`, rules at the top, every language and number of decimals in `decimal-input.test.ts`): a comma and a point are both understood. Text stays as typed while typing and is redrawn when the field is left. Nothing is guessed or cut: text that could be two amounts, or has more decimals than the currency, has no value, and one line says why where the field's errors show (`amountProblem`). Such a field counts as empty for the form's state, so a form calls `focusUnread()` before it saves. Money fields go through `useMoneyText`, percents through `PercentInput`.
- Names: `useNameOf(groupId)` and `memberName()` give the first name, and tell apart two members who share one ("Uncle B.", core `shortName`). Do not call core `firstName` on someone shown next to others.
- Painted times (`features/plans/my-availability.ts`): one `MyTimes` per plan and person holds the unsent map, beside the query cache and not in the painter, so leaving a plan offline and coming back never leaves an older map to be sent after a newer one. It is only sent while the person who painted it is signed in, and dropped for anyone else.
- Undo inside a sheet: a sheet makes everything behind it inert, so a toast's Undo cannot be tapped or reached by keyboard while it is open. Put Undo in the sheet where the thing was (the invite panel shows one `RevokedNote` per revoked link, in that link's slot, and each takes focus when its link goes) and raise the toasts, one per link still undoable, only once the sheet closes (`inSheet`; the members page's inline panel keeps the notes alone). Each note lasts as long as the toast would (8 s), and a reply that lands after the panel is gone raises the toast directly.
- Blocks in forms: the expense form tells whoever placed a block, by name and before saving, when the person they blocked is in the split or among the payers (`blockedOnExpense`, from `my_blocks`, the same rule as `private.blocked_pair`); everyone else only hears the server's neutral `blocked_person`. Payment controls in a 1:1 tab follow `useBlockedInTab` (`features/friends/split-note.ts`): the blocked side sees Edit, Delete and Restore only on payments they recorded, and `paymentErrorMessage` words any remaining refusal for a payment. Who may edit a payment is `mayEditPayment` (`features/settle/payment-rules.ts`), used by the Edit button on the payment's page, the payment menu in the expenses list (hidden in an archived group) and `/payments/$paymentId/edit`, which sends anyone else back to the payment's page. Never show who blocked whom to the blocked side.
- Sessions ended elsewhere: `endEndedSession` leaves a flag (`sessionEndedHere`, cleared by the sign-in page) so sign in says why once. `confirmSession` leaves it itself as soon as `getUser` answers that the session is gone, before any sign out, because auth-js has already dropped the stored session inside `getUser` by then (and fired `SIGNED_OUT`, which may open sign in first); the sign-in page also listens (`onSessionEnded`) for a flag left after it opened. `useSessionCheck` checks on open and on focus or visibility (those two throttled to one check per 30 seconds), and its timer starts again after every check, so no two checks while on screen are more than 30 seconds apart.
- Split editor people are listed with `viewerFirst()` (you, then member order) in every split type, by item too, with the same avatar size; payloads keep member order. `CategoryPicker` rows are radio groups with one Tab stop and arrow keys.
- Percent splits (`features/expenses/form/split-state.ts`): `PercentInput` passes on every keystroke and `typePercent` changes only that person, so a typed percent is never rewritten; `percentLeft` drives the "left to assign" or "too much" status, and core `splitPercent` refuses the save until the total is 100. Only the slider handles and "Even it out" move several people at once.
- Receipts (`features/expenses/receipts`, [ADR 21](adr/0021-receipt-scanning-and-attachments.md)): only `ocr.ts` imports `tesseract.js`, lazily; a scan only fills the form (the merchant becomes the description, so the category suggestion follows it). Full rules in [receipts](receipts.md).
- Plan pages add guests from `/a/$code` (guest links, signed out) to `members` with `guest: true`.
- Quick polls (`features/quick-polls`, [ADR 22](adr/0022-quick-polls-without-accounts.md)): `/poll` and `/p/$code`, signed in or out. The poll page renders from the preview's `status` plus one local mode (`viewing` or `editing`); the browser keeps `{ token, name }` per code with `pollMemory` (`src/lib/link-memory.ts`, the same store as guest links, which survives blocked storage), and the preview's `isCreator` decides the creator's controls. Answers feed the plan heatmap and `BestTimes` as people keyed by seat (`results.ts`, core `rankSlots`), with "Anonymous {seat}" when the poll takes no names. The page polls every 15 seconds instead of Realtime. Shared with the guest page: `PublicFrame`, `DeadEnd` and `Pitch` (`features/shell/public-page.tsx`), `SentCard` and `WindowFacts` (`features/availability`), `WindowFields` (`features/plans/window-fields.tsx`, also the plan form) and `shareLink` (`features/invites/share.ts`). The rate limit on making polls counts every local call as one client: e2e empties `private.quick_poll_creates` on the local database first (`clearQuickPollCreates` in `e2e/support/api.ts`).
- Savings goals (`features/savings`, [ADR 24](adr/0024-savings-goals-as-a-tracker.md)): `useGroupSavings` is the one query, for the plan page and the group's Plans tab (polling every 30 seconds for organizers when a goal hides both people and total). A null number means hidden, not zero: show nothing for it. `GoalSheet` sends a `newRequestId` on create so retries never make a second goal. Anywhere a number is entered says who sees it (`whoSees`), and the save sends that back.
- Money: `fx_rate` arrives as decimal text; pass it to `convert()` unchanged. An expense can have several payers and be a refund ([ADR 12](adr/0012-several-payers-refunds-and-stored-items.md)): read who paid with `payersOf()` and feed core with `toBalanceExpense()` (`features/expenses/expense-math.ts`), never `paid_by` alone. What an expense means for the viewer (`viewerLine`) comes from core `expenseEffect` in the group currency, so a row can never disagree with the balance.
- Repeating expenses (`features/recurring/`, [ADR 14](adr/0014-editable-recurring-templates.md)): a template opens in the expense form (`ExpenseForm mode="recurring"`, route `/recurring/$recurringId`) through `templateAsExpense()`, so payers, adjustments and items work as for an expense. Skip, pause and stop live in `useTemplateActions`; the expense page shows `RepeatCard`.
- Language: `src/lib/language.ts` starts the app in the remembered (or browser) language before the first render; the root keys its outlet by language, so a switch redraws every screen. The profile's `locale` wins once it loads (`features/account/use-profile-language.ts`). Amounts and dates follow it: give components that take a `locale` `intlLocale()`, never `DEFAULT_LOCALE` (landing only).
- Two-step sign in: signed-in routes check `needsSecondFactor(session)` (`src/lib/auth.ts`) and send the person to `/two-factor`; the database refuses that session anyway ([ADR 13](adr/0013-two-step-sign-in-enforced-in-the-database.md)). Sign in and security sections live in `src/features/account/`, mounted on Me with one line each.
- Friends (`src/features/friends`): a friend page row shows what the expense left between the two people (core `expenseBetween`), not the viewer's whole lead; the standing per group comes from `friend_balances`. "Add expense" is off with a reason when the viewer blocked the friend (`my_blocks`) or `can_split_with` says no. The menu exports the one-friend spreadsheet (`useAccountExports().friend`, the same file as on Me).
- Naming groups: a one-on-one tab (`is_direct`) is stored as "Direct"; name any group on screen or in a file with `groupTitle` (`features/expenses/format.ts`, core `groupDisplayName`), and inside a notification sentence with `notificationGroupName`. Balance rows that put a name before "is owed" / "owes" use `netLabel` (`features/balances/net-label.ts`) so the viewer reads "You are owed", never "You is owed".
- Payments live in `src/features/settle`: the settle form (`PaymentForm`, also used to edit at `/payments/$paymentId/edit`), the payment page `/payments/$paymentId` (restore, comments through `CommentThread` from `features/expenses/comments.tsx`), pay links, reminders and "Settle everything". Cross-group settle is on the Friends page. Pay links never move money ([ADR 15](adr/0015-payment-links-and-cross-group-settle.md)).
