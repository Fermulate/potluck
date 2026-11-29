# Deployment

Potluck runs on two free tiers: Cloudflare serves the static web app, and one Supabase project is the whole backend. GitHub Actions deploys both. The pipeline is drawn step by step in [sequences.md](sequences.md#deploy-pipeline).

## Environments

| Environment | Web                                                                          | Backend                                 | Deployed by                            |
| ----------- | ---------------------------------------------------------------------------- | --------------------------------------- | -------------------------------------- |
| Local       | http://localhost:5173 (`pnpm dev`)                                           | local Supabase in Docker                | you                                    |
| Preview     | `https://pr-<number>-potluck.potluck-web.workers.dev` (worker version alias) | **production** Supabase project         | `deploy.yml` on every pull request     |
| Production  | https://potluck.fermulate.com (also https://potluck.potluck-web.workers.dev) | Supabase project `mzotlkpghnrwbezcazld` | `deploy.yml` after CI passes on `main` |

Previews are web-only. They build with the same `VITE_*` variables as production, so a preview signs in against production data and runs whatever migrations production already has. A PR that needs a new migration cannot be fully tested on its preview: test it locally.

The workflow uses two GitHub environments, `preview` and `production`. GitHub creates them on the first run. The `migrate` job and the production web deploy use `production`, so adding required reviewers there gates every release.

## GitHub configuration

Set these under **Settings > Secrets and variables > Actions**. Variables are visible in logs, secrets are not.

### Variables

| Name                            | Example                                    | Used for                                                                            |
| ------------------------------- | ------------------------------------------ | ----------------------------------------------------------------------------------- |
| `VITE_SUPABASE_URL`             | `https://mzotlkpghnrwbezcazld.supabase.co` | baked into the web build                                                            |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | `sb_publishable_...`                       | baked into the web build. Public by design, RLS guards data                         |
| `VITE_APP_URL`                  | `https://potluck.fermulate.com`            | baked into the build, and the smoke test URL                                        |
| `VITE_VAPID_PUBLIC_KEY`         | base64url public key                       | web push subscription in the browser                                                |
| `VITE_DOCS_URL`                 | `https://docs.potluck.fermulate.com`       | user guide that in-app help links open. Optional: the app falls back to the example |
| `CLOUDFLARE_ACCOUNT_ID`         | 32 hex chars                               | `wrangler deploy` and `versions upload`                                             |
| `SUPABASE_PROJECT_REF`          | `mzotlkpghnrwbezcazld`                     | `supabase link`. The workflow falls back to this ref if unset                       |

### Secrets

| Name                                   | Used for                                                                                                       |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `CLOUDFLARE_API_TOKEN`                 | Wrangler. Needs the "Edit Cloudflare Workers" template permissions on the account                              |
| `SUPABASE_ACCESS_TOKEN`                | Supabase CLI (personal access token from the dashboard)                                                        |
| `SUPABASE_DB_PASSWORD`                 | Optional. The pinned CLI signs in with a temporary role made from the access token                             |
| `SUPABASE_URL`                         | `keepalive.yml` daily ping                                                                                     |
| `SUPABASE_PUBLISHABLE_KEY`             | `keepalive.yml` daily ping                                                                                     |
| `SUPABASE_AUTH_EXTERNAL_GOOGLE_SECRET` | `supabase config push` for Google sign in, which is on (`production` environment secret)                       |
| `SUPABASE_AUTH_EXTERNAL_APPLE_SECRET`  | `supabase config push`, once Apple sign in is enabled (`production` environment secret)                        |
| `SUPABASE_AUTH_SMTP_PASSWORD`          | `supabase config push`: the Resend API key auth email is sent with (`production` environment secret). Required |

Missing credentials do not fail the workflow. Without `CLOUDFLARE_API_TOKEN` the web job builds and skips the upload. Without `SUPABASE_ACCESS_TOKEN` the `migrate` job logs a notice and skips. That keeps forks green. The one exception: once `SUPABASE_ACCESS_TOKEN` is there, `migrate` fails before touching production if `SUPABASE_AUTH_SMTP_PASSWORD` is empty. `config.toml` turns custom SMTP on for production, and the CLI never sends an unset `env()` secret, so without the guard a first push would point auth email at Resend with no password.

## What a production deploy does

A push to `main` runs `ci.yml` first. When that run finishes, `deploy.yml` starts (`workflow_run`) and its production jobs run only if CI succeeded, checking out the exact commit CI tested. A red CI run never reaches production. `workflow_dispatch` redeploys `main` by hand. Pull request previews do not wait for CI.

1. **migrate** (environment `production`):
   ```sh
   supabase link --project-ref $SUPABASE_PROJECT_REF
   supabase db push --remote --yes      # new migrations only
   supabase config push --yes           # auth, storage and pooler settings
   supabase functions deploy --use-api  # every function in supabase/functions
   ```
2. **web**, only if `migrate` succeeded or was skipped: `pnpm turbo run build --filter=@potluck/web`, then `wrangler deploy` from `apps/web`. `wrangler.jsonc` lists `potluck.fermulate.com` as a custom domain route, so a deploy keeps it attached, and sets `workers_dev` and `preview_urls` so the workers.dev URL and PR previews stay up.
3. **smoke test**: `GET $VITE_APP_URL/groups` up to six times, 10 seconds apart. Anything other than a 200 fails the run. `/groups` is a client route, so a 200 proves the SPA fallback works too.

Migrations go first so the database is never behind the client. Because migrations are additive ([ADR 8](adr/0008-additive-migrations-and-versioned-rpcs.md)), the old client keeps working in the minutes before the new one is live.

### Supabase config push

`supabase/config.toml` holds local settings at the top and production overrides under `[remotes.production]`. `supabase config push` applies the overrides when the linked project's ref matches `remotes.production.project_id`. Production differs from local in:

- `auth.site_url` is the custom domain. `additional_redirect_urls`: the custom domain, the old workers.dev URL, every `*-potluck.potluck-web.workers.dev` preview, and localhost.
- `minimum_password_length = 8`, email confirmations on (seats and email-bound invites rely on it, see [security](security.md#sign-in)), one email per 60 s per address.
- Auth email goes out through Resend (`[remotes.production.auth.email.smtp]`: `smtp.resend.com:465`, user `resend`, password from `SUPABASE_AUTH_SMTP_PASSWORD`, sent as `Potluck <no-reply@fermulate.com>`).
- At most 30 auth emails an hour across the project (`[remotes.production.auth.rate_limit] email_sent`). Resend's free plan allows 100 a day and 3,000 a month; 30 lets a group sign up together while one busy hour stays under a third of the daily allowance.
- Google sign in on (`[remotes.production.auth.external.google]`, client secret from `SUPABASE_AUTH_EXTERNAL_GOOGLE_SECRET`).
- TOTP MFA enroll and verify on.
- Pooler sizes, and the vector bucket feature off.

Shared by both, and so pushed to production too: the branded auth email templates in `supabase/templates/` (sign up confirmation, sign in link, password reset, email change, the reauthentication code) and the security notices (password, email, two-step sign in, and a newly linked sign in method), each with a Potluck subject (`[auth.email.template.*]`, `[auth.email.notification.*]`). `content_path` is relative to the repo root. Every action link (confirmation, sign in link, reset, email change) is `{{ .ConfirmationURL }}`, which `apps/web/e2e/support/mail.ts` reads; the reauthentication code and the notices link to the app (`{{ .SiteURL }}`). The local stack picks up template changes on its next `supabase start`, not on `db reset`.

`verify_jwt` per function (`[functions.*]`) is applied by `supabase functions deploy`.

## Edge function secrets

Set once per project, outside CI:

```sh
npx supabase secrets set --project-ref <ref> \
  VAPID_PUBLIC_KEY=... \
  VAPID_PRIVATE_KEY=... \
  VAPID_SUBJECT=mailto:you@example.com \
  EDGE_SECRET=$(openssl rand -base64 48 | tr -d '\n') \
  APP_URL=https://potluck.fermulate.com
```

| Secret                          | Read by                                                   | Notes                                                                                                                                                                  |
| ------------------------------- | --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `VAPID_PUBLIC_KEY`              | `notify`                                                  | same value as the `VITE_VAPID_PUBLIC_KEY` variable                                                                                                                     |
| `VAPID_PRIVATE_KEY`             | `notify`                                                  | without the key pair `notify` answers `{ skipped: 'vapid_not_configured' }`                                                                                            |
| `VAPID_SUBJECT`                 | `notify`                                                  | a `mailto:` or https URL for push services to contact. Defaults to `APP_URL`                                                                                           |
| `EDGE_SECRET`                   | `notify`, `fx-sync`, `receipts-sweep`, `calendar-sync`    | shared with the database. Must equal the Vault `edge_secret`                                                                                                           |
| `APP_URL`                       | `notify`, `ics-feed`, `calendar-connect`, `calendar-sync` | base for links in push messages and calendar events, and the OAuth redirect `APP_URL/me/calendar`. Defaults to https://potluck.fermulate.com                           |
| `GOOGLE_CALENDAR_CLIENT_ID`     | `calendar-connect`, `calendar-sync`, `delete-account`     | Google Calendar sync. Without it and the secret, connecting answers `calendar_not_configured` and nothing is pushed. See [Google Calendar sync](#google-calendar-sync) |
| `GOOGLE_CALENDAR_CLIENT_SECRET` | same                                                      | same                                                                                                                                                                   |

`SUPABASE_URL`, `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` are provided by the platform. Generate VAPID keys with `npx web-push generate-vapid-keys`.

## Google Calendar sync

Off until a person does all of this ([ADR 23](adr/0023-calendar-sync-to-google-and-feeds.md)). The `.ics` feed needs none of it.

1. In the Google Cloud project that already holds Google sign in, enable the **Google Calendar API** (APIs and services, Library).
2. On the OAuth consent screen (Google Auth Platform, Data access), add the scopes `openid`, `.../auth/userinfo.email` and `https://www.googleapis.com/auth/calendar.app.created`. The console labels each scope as non-sensitive, sensitive or restricted. If `calendar.app.created` shows as sensitive, submit the app for sensitive scope verification (no security assessment; Google asks for a demo video, the privacy policy and why the scope is needed). Until it is verified, add the people who test it as test users (at most 100), and they see an unverified app warning.
3. Under Clients, create an OAuth client of type **Web application** (or add to the existing web client) with the authorized redirect URI `https://potluck.fermulate.com/me/calendar` (`APP_URL` plus `/me/calendar`; add `http://localhost:5173/me/calendar` on a separate test client for local work). PR previews cannot connect: their origins are not registered.
4. Set the edge function secrets: `npx supabase secrets set --project-ref <ref> GOOGLE_CALENDAR_CLIENT_ID=... GOOGLE_CALENDAR_CLIENT_SECRET=...`. They never go in the repository or in GitHub.
5. Check that the Vault entries `project_url` and `edge_secret` exist ([below](#vault-entries)): the `calendar-sync` cron reaches the function through them.
6. Check that the user guide ([Fermulate/potluck-docs](https://github.com/Fermulate/potluck-docs)) has published the `## Google Calendar` section of its account page. The Help link on the Google Calendar row opens `/account/#google-calendar` (`apps/web/src/features/help/topics.ts`), and that row only shows once the flag is on.
7. Turn it on in a migration: `update public.app_config set value = 'true' where key = 'google_calendar_sync';`, and keep it `false` in `supabase/seed.sql` so local stacks without a client keep the button hidden. Setting it back to `false` hides Connect and stops the cron; existing connections wait.

Quotas: each sync run costs one token refresh, one calendar read and one call per changed plan. That stays inside the Calendar API's free quota and Supabase's free function invocations.

## Vault entries

The database calls edge functions through `private.invoke_edge_function`, which reads two Vault secrets. Create them once per project in the SQL editor:

```sql
select vault.create_secret('https://<ref>.supabase.co', 'project_url');
select vault.create_secret('<same value as EDGE_SECRET>', 'edge_secret');
```

Until both exist, the push hook and the daily FX job do nothing, silently. If push or FX rates stop working, check these first. To rotate the shared secret, update both sides together:

```sql
select vault.update_secret(
  (select id from vault.secrets where name = 'edge_secret'),
  '<new value>'
);
```

```sh
npx supabase secrets set --project-ref <ref> EDGE_SECRET=<new value>
```

After setting up a new project, backfill FX rates once so multi-currency expenses work right away:

```sh
curl -X POST "https://<ref>.supabase.co/functions/v1/fx-sync?from=2026-01-01" \
  -H "x-potluck-secret: <EDGE_SECRET>"
```

## Rollback

| What           | How                                                                                                                                                                                   |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web            | `cd apps/web && npx wrangler rollback` returns to the previous version. `npx wrangler versions list` shows older ones, and `npx wrangler versions deploy <version-id>@100%` picks one |
| Edge functions | check out the last good commit and run `npx supabase functions deploy <name> --project-ref <ref>`                                                                                     |
| Database       | roll forward. Write a new migration that undoes the change and merge it. There are no down migrations, and `db push` never rewinds                                                    |
| Auth config    | revert the `config.toml` change and let the next deploy push it, or run `supabase config push` from the reverted commit                                                               |

Rolling back the web app alone is always safe, because the schema only ever gains things. Reverting a merge commit on `main` redeploys the web app but leaves the database as it is.

Recovering lost data depends on the backups your Supabase plan includes. Check what you have in the dashboard before you need it, and take a `npx supabase db dump --data-only` before risky migrations.

## Self-hosting

You can run your own Potluck on your own Supabase project and Cloudflare account. The AGPL requires you to offer your users the source of your version, changes included.

1. **Fork** the repository.
2. **Create a Supabase project.** Note its ref, database password and URL. Create a personal access token.
3. **Edit `supabase/config.toml`.** Set `[remotes.production] project_id` to your ref, and replace `potluck.fermulate.com` and the `potluck-web.workers.dev` URLs in the auth URLs with your own. If the ref does not match, `config push` applies the local settings (localhost redirects, no email confirmation, 6 character passwords) to your project.
4. **Edit `apps/web/wrangler.jsonc`**: change or remove the `potluck.fermulate.com` custom domain route (the deploy fails on a zone your account does not own), and the worker name if you want. The workers.dev URL is `https://<name>.<your-subdomain>.workers.dev`.
5. **Add the GitHub variables and secrets** listed above, with your values. `SUPABASE_PROJECT_REF` is required, otherwise the workflow links the upstream project and fails.
6. **Set edge function secrets and Vault entries** as above, with your URLs.
7. **Push to `main`.** Once CI is green, the deploy workflow applies migrations, pushes auth config, deploys functions and the web app, and smoke tests it.
8. **Backfill FX rates** with the `fx-sync?from=` call.
9. **Auth email.** Production sends through Resend from `fermulate.com`. Point `[remotes.production.auth.email.smtp]` at your own SMTP server and sender, and set `SUPABASE_AUTH_SMTP_PASSWORD` (the deploy stops without it). Supabase's built-in sender only reaches your Supabase team and refuses custom templates, so it cannot replace this.

`SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` secrets keep a free project from pausing; skip them on a paid plan.

To deploy by hand instead of through Actions:

```sh
npx supabase link --project-ref <ref>
npx supabase db push
npx supabase config push
npx supabase functions deploy
VITE_SUPABASE_URL=... VITE_SUPABASE_PUBLISHABLE_KEY=... VITE_APP_URL=... \
  pnpm turbo run build --filter=@potluck/web
cd apps/web && npx wrangler deploy
```
