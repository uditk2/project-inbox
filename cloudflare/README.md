# Run Project Inbox on Cloudflare

Project Inbox runs on a Cloudflare Worker with a D1 database. People sign in with Google. Agents use API tokens or the remote MCP connector. Everything specific to Cloudflare lives in this folder, plus `src/auth.js`.

## Set up

```sh
npm install
npx wrangler login
cp cloudflare/wrangler.example.jsonc cloudflare/wrangler.jsonc   # your own copy, ignored by git
npx wrangler d1 create project-inbox
```

`d1 create` prints a `database_id`. Paste it into `cloudflare/wrangler.jsonc` in place of `REPLACE_WITH_YOUR_DATABASE_ID`. If you lose it, run `npx wrangler d1 list`, or open the Cloudflare dashboard, Storage & Databases, D1, and pick the database. The id is not a secret, but your copy of the config stays out of git so the sample in the repo remains a clean template.

Then apply the tables and set the secrets. `ALLOWED_EMAILS` is the Google addresses allowed in (comma separated). It lives in Cloudflare, not in the repo:

```sh
npm run cf:migrate                        # creates the tables in D1
npx wrangler secret put ALLOWED_EMAILS -c cloudflare/wrangler.jsonc   # you@example.com
npx wrangler secret put SESSION_SECRET -c cloudflare/wrangler.jsonc   # openssl rand -base64 48
npx wrangler secret put CREDENTIALS_KEY -c cloudflare/wrangler.jsonc  # a different openssl rand -base64 48
npm run cf:deploy                         # prints https://project-inbox.<you>.workers.dev
```

Keep `CREDENTIALS_KEY`. It encrypts the Resend keys stored in D1, and changing it makes them unreadable.

## Deploy from GitHub

`.github/workflows/deploy-cloudflare.yml` tests the code, applies the D1 migrations and deploys the Worker. Worker secrets such as `SESSION_SECRET` stay in Cloudflare and are not touched. Set these once in the repository (Settings, Secrets and variables, Actions):

| Where | Name | Value |
| --- | --- | --- |
| Secret | `CLOUDFLARE_API_TOKEN` | A Cloudflare API token that can edit Workers and D1 |
| Secret | `CLOUDFLARE_ACCOUNT_ID` | Your Cloudflare account id |
| Variable | `CF_D1_DATABASE_ID` | The `database_id` of your D1 database (not secret) |
| Variable | `CLOUDFLARE_DEPLOY` | `true` to deploy on every push to main |

Until `CLOUDFLARE_DEPLOY` is `true`, pushes to main do not deploy, and you can still run the workflow by hand from the Actions tab. Turn it on only when main holds everything your live Worker runs, because a deploy replaces the whole Worker. The Worker name comes from `cloudflare/wrangler.example.jsonc`.

## Settings and secrets

`cloudflare/.dev.vars.example` lists every setting. For local development, copy it to `cloudflare/.dev.vars` (git ignores it). In production each secret is set once with `wrangler secret put`, and nothing sensitive goes in a file.

| Name | What it is | Where to get it |
| --- | --- | --- |
| `AUTH_MODE` | Set to `google` to turn on login. Already in the sample config. | Leave as is |
| `ALLOWED_EMAILS` | Google addresses allowed in, comma separated. Empty means nobody. | Your own address |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | The Google OAuth client | Google Cloud Console, see Google login below |
| `SESSION_SECRET` | Signs login cookies | `openssl rand -base64 48` |
| `CREDENTIALS_KEY` | Encrypts the Resend keys in the database | A different `openssl rand -base64 48`. Keep a backup |

## Google login

1. Google Cloud Console, **APIs & Services > Credentials > Create credentials > OAuth client ID**, type **Web application**.
2. Add the authorized redirect URI `https://<your-worker-url>/auth/callback`.
3. Save the client, then:

```sh
npx wrangler secret put GOOGLE_CLIENT_ID -c cloudflare/wrangler.jsonc
npx wrangler secret put GOOGLE_CLIENT_SECRET -c cloudflare/wrangler.jsonc
```

Open the Worker URL, sign in, and add your Resend accounts in Settings. Only addresses in `ALLOWED_EMAILS` get in. If it is empty or a secret is missing, nobody does.

## Point agents at it

**Remote connector.** In Claude, add `https://<your-worker-url>/mcp` as a connector and approve it with your Google sign-in. It offers the mail tools and the task calendar tools, and has no tool that deletes or archives mail.

**Token.** Open **Agent access** in the sidebar and create a token. Choose its scopes: `mail:read` (list, read, sync), `mail:write` (draft, send, reply, change read state), `tasks:read` and `tasks:write` (the task calendar and schedules). A token that is only for logging work needs just `tasks:write`. The token is shown once and only its hash is stored. Tokens made before scopes existed keep full access until you replace them. Anything a token has no scope for, and everything that manages tokens, accounts or feedback or permanently deletes a message, answers 403.

```sh
claude mcp add project-inbox -e PROJECT_INBOX_URL=https://<your-worker-url> -e PROJECT_INBOX_TOKEN=pi_... -- npx --yes project-inbox-mcp
```

For Claude Desktop or Codex, add the same two values as `env` for the `project-inbox-mcp` server. Other programs, such as a form filler, call `/api/*` with `Authorization: Bearer pi_...`. Keep tokens in an environment variable or an untracked config file, never in a repository, and revoke a token on the Agent access page if it is ever pasted somewhere it should not be.

## Bring over task history from the old local app

Versions up to 0.3.0 had a local app that kept tasks in SQLite. To move that history here, export its `tasks`, `task_events` and `schedules` tables as JSON (`{"tasks":[...],"task_events":[...],"schedules":[...]}`), then:

```sh
node cloudflare/import-tasks.mjs tasks-export.json > tasks-import.sql    # prints the counts it prepared
npx wrangler d1 execute project-inbox --remote -c cloudflare/wrangler.jsonc --file tasks-import.sql
node cloudflare/import-tasks.mjs --verify > tasks-verify.sql
npx wrangler d1 execute project-inbox --remote -c cloudflare/wrangler.jsonc --file tasks-verify.sql
```

The import keeps every id and timestamp and skips rows that are already there, so running it twice changes nothing. Compare the counts from the verify step with your export and look at the newest rows before you delete the old data. To keep Resend accounts without retyping their keys, give the Worker the old `credentials.key` as `CREDENTIALS_KEY` and copy the encrypted `mail_accounts` rows, or add the accounts again in Settings.

## Develop locally

```sh
cp cloudflare/.dev.vars.example cloudflare/.dev.vars   # fill in values, see Settings and secrets
npx wrangler d1 migrations apply project-inbox --local -c cloudflare/wrangler.jsonc
npm run cf:dev                            # serves on http://127.0.0.1:8787
```

## Notes

- Agents save scheduled tasks with `sync_schedules`. The Worker cannot read a computer's Codex folder, so there is no import button.
- Mail cache, drafts and tasks live in D1.
- Sessions last 7 days. Removing an address from `ALLOWED_EMAILS` ends its sessions immediately.
