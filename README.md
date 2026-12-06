# Project Inbox

A lightweight, open source email client for multiple Resend accounts, with a task calendar for the work you do around them. It runs on a Cloudflare Worker with a D1 database and Google sign-in, so nothing has to run on your computer. One browser app reads, writes and replies to mail across your projects, and agents reach the same inbox through an MCP server.

This is an early release being tested with real project email.

## Run it on Cloudflare

```sh
npm install && npx wrangler login
cp cloudflare/wrangler.example.jsonc cloudflare/wrangler.jsonc
npx wrangler d1 create project-inbox   # put the printed id in cloudflare/wrangler.jsonc
npm run cf:migrate && npm run cf:deploy
```

Then add the Google client and the secrets. Full steps, GitHub deploys and the settings table are in [cloudflare/README.md](cloudflare/README.md). Your own `cloudflare/wrangler.jsonc` and secrets stay out of git. Only the sample files are in the repository.

Sign in with a Google address listed in `ALLOWED_EMAILS`, add a project name, mailbox address and **full-access Resend API key** in Settings, and repeat for your other projects.

## Task calendar

The **Task calendar** in the sidebar shows what was done each day: posts, outreach emails, listings and profiles, each with a status (planned, in progress, drafted, sent, published, backlink verified, withdrawn, failed), the destination, a result link and notes. Every task keeps a timestamped history. Use **Import post-log.csv** to backfill from a CSV with the columns `date, game, destination, status, result_url, account, notes`; importing the same file again updates entries instead of duplicating them.

Agents record work as it happens with the MCP tools `log_task` and `update_task`. Scheduled tasks (Claude scheduled tasks, Codex automations) are saved with `sync_schedules`, which stores only a name, a schedule and an on/off state, never the task's instructions. A scheduled day shows whether a run was logged for it. The calendar offers a prompt to copy into Claude or Codex to do this once.

## Agents

There are two ways to connect an agent, and both give the same tools: mail (list accounts, sync, list, read, draft, send, reply with attachments) and the task calendar.

- **Remote MCP.** Add `https://<your-worker-url>/mcp` as a connector in Claude. You approve it with your Google sign-in, and access can be cut off at any time.
- **Token MCP.** The [project-inbox-mcp](packages/mcp/README.md) package runs over stdio for Claude Code, Codex and Claude Desktop, with `PROJECT_INBOX_URL` and `PROJECT_INBOX_TOKEN`.

Tokens come from **Agent access** in the sidebar. Each token has scopes (`mail:read`, `mail:write`, `tasks:read`, `tasks:write`), so a token can be limited to what an agent needs. Only a hash of a token is stored, and it is shown once. Tokens cannot manage tokens, accounts or feedback.

## What it does

- Unified inbox with separate project views, Inbox, Sent, and Archive.
- Syncs received and sent email through Resend's APIs. Imports history in bounded pages and resumes interrupted imports.
- Compose and reply from the selected project's address, with attachments.
- Font family, font size, bold, italic, underline, lists, and links. Sends plain text plus sanitized HTML.
- Read and unread state (read mail is greyed, the Inbox count shows unread), archive, Trash, Restore, search, and incoming attachment downloads.
- Permanent deletion removes cached content. A small deletion marker prevents re-import. Resend's copy is unaffected.
- Save feedback, export it, or open a prefilled public GitHub issue for review and submission.
- Encrypted storage for Resend API keys.

![Project Inbox with sample messages](docs/images/inbox.png)

## Resend setup

Your sender domain must be verified in Resend. To receive mail here, enable receiving for your domain and configure the **exact MX record shown by Resend** with your DNS provider. A forwarding-only route to Gmail will not populate this inbox.

Use one project entry per mailbox address. Entries can use different Resend accounts. If several addresses share one Resend account, use separate project IDs and the appropriate account's key. The client filters messages by the configured address.

Resend supplies the mail transport and its own quotas and retention apply. Project Inbox is a client, not an SMTP/IMAP server. It does not connect to personal Gmail or other mail providers.

[Resend receiving guide](https://resend.com/docs/dashboard/receiving/custom-domains) · [Receiving API](https://resend.com/docs/api-reference/emails/list-received-emails)

## Where data lives

Messages, drafts, tasks, schedules, tokens and your Resend accounts are in your Cloudflare D1 database. Resend API keys are encrypted with AES-GCM using the `CREDENTIALS_KEY` secret and are never returned to the browser or to agents. Cached email content is not encrypted by the app beyond what Cloudflare provides. Keep a backup of `CREDENTIALS_KEY`, because changing it makes saved keys unreadable.

Only Google addresses in `ALLOWED_EMAILS` can sign in, and the list is checked on every request. Mail HTML opens in an isolated frame with scripts, forms, and remote content blocked. No analytics or third-party UI assets are loaded.

## Development

```sh
npm ci
npm test
npm run check
```

Modules separate HTTP routing (`src/app.js`), provider access and credential handling (`src/core.js`), incremental sync (`src/sync.js`), sending (`src/send.js`), HTML sanitization (`src/format.js`), tasks and schedules (`src/tasks.js`, `src/schedules.js`), sign-in and tokens (`src/auth.js`, `src/scopes.js`), and the remote MCP endpoint (`src/remote-mcp.js`, `src/oauth.js`). The tests run the Worker against SQLite through a small D1 stand-in in `scripts/d1-sqlite.js`. The browser client has no frontend framework or build step.

GitHub Actions checks Windows, macOS, and Linux. A merge to main deploys the Worker once `CLOUDFLARE_DEPLOY` is set, and the MCP package is published by its own workflow. See [release instructions](docs/releasing.md).

## History

Version 0.3.0 and earlier also shipped a local `npx project-inbox` app that stored everything in SQLite on your computer. That app was removed in 0.4.0. If you ran it, [cloudflare/README.md](cloudflare/README.md) explains how to bring its tasks over, and the old versions remain on npm.

MIT licensed. Issues and small, focused contributions are welcome.
