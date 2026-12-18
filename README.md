# Mail Automation

A local-first AI email assistant for Gmail. Describe the email you want, and the
assistant writes it, checks it against your allowlist and daily limits, then
sends — or holds it as a draft for your approval.

The full design lives in
[`.claude/plans/gmail-ai-automation.plan.md`](.claude/plans/gmail-ai-automation.plan.md).

## Status

**All six phases are built. The app runs; a real send still needs your own OAuth credentials and API key.**

| Phase | Scope | State |
|-------|-------|-------|
| 0 | Scaffold, SQLite, OAuth, `MailProvider` | built; real-send check waits on OAuth credentials |
| 1 | Policy engine, send path, audit log, AI composer | built |
| 2 | Drafts and approval UI, push to Gmail Drafts | built |
| 3 | Inbox watcher and auto-reply | built |
| 4 | Document ingestion and bulk send | built |
| 5 | Campaigns, drip, scheduler, digest | built |
| 6 | Rate limiting, logging, coverage thresholds | built |

The policy tests and coverage evidence live in
[`docs/tdd/phase-1-policy.tdd.md`](docs/tdd/phase-1-policy.tdd.md). The composer,
document upload and browser-suite evidence live in
[`docs/tdd/composer-documents-e2e.tdd.md`](docs/tdd/composer-documents-e2e.tdd.md).
Recipient choice, on-screen rewriting and attachments are covered in
[`docs/tdd/document-dispatch-controls.tdd.md`](docs/tdd/document-dispatch-controls.tdd.md).

### What each part does

- **Composer** (`/compose`) — describe the email, get three drafts back, edit
  one, send it. Drafts stream in as they are written.
- **Review queue** (`/drafts`) — anything the policy engine held back. Approve
  it to send, push it to your Gmail drafts, or discard it.
- **Bulk send** (`/documents`) — upload a PDF, Word document or text file. The
  assistant reads it, works out who it is for, and drafts one email per
  person. Untick anyone you do not want to write to, rewrite the body on the
  spot, attach the files every copy should carry, and confirm the list before
  anything is sent.
- **Campaigns** (`/campaigns`) — drip sequences. Enrol people, and the
  scheduler sends each step when its delay has passed.
- **Settings** (`/settings`) — connect Gmail, turn the watcher on and off,
  adjust the confidence floor, flip the kill switch.
- **Logs** (`/logs`) — every draft that was written, what it cost, what it
  flagged.

### How the safety rails work

Every outbound message goes through `evaluateSend`, a pure function that
returns one of three decisions:

- **send** — allowed.
- **draft** — held for your approval, with the reason recorded.
- **block** — refused outright.

The checks are independent, and the strictest one wins: an unknown recipient,
a breached daily cap, an unlisted domain, a suspicious phrase, a repeat
message, or the kill switch. Bulk sends always require an explicit
confirmation, and an auto-reply needs three things at once — an allowlisted
sender, enough confidence, and a thread that has not already had its quota.

## Setup

### 1. Install

```bash
npm install
```

### 2. Create the env file

```bash
cp .env.example .env.local
```

Generate a token-encryption key and paste it into `MAIL_TOKEN_KEY`:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

### 3. Create Google OAuth credentials

1. Open [Google Cloud Console → Credentials](https://console.cloud.google.com/apis/credentials).
2. Create a project (or pick one), then **Create credentials → OAuth client ID**.
3. Application type: **Web application**.
4. Add an authorised redirect URI, exactly:
   `http://localhost:3100/api/auth/google/callback`
5. Enable the **Gmail API** for the project.
6. Copy the client ID and secret into `.env.local`.

> **Publishing status matters.** If the OAuth consent screen stays in *Testing*,
> Google expires refresh tokens after 7 days and the app breaks weekly. Set the
> status to *In production* (unverified apps work with a warning, up to 100
> users), or use an *Internal* app on Google Workspace.

### 4. Run

```bash
npm run dev
```

Open http://localhost:3100 and click **Connect Gmail**.

Port 3100 is the default because 3000 is frequently occupied on a dev machine.
If you change it, update `GOOGLE_REDIRECT_URI` and the Google client together.

## Commands

| Command | Purpose |
|---------|---------|
| `npm run dev` | Dev server on port 3100 |
| `npm run build` | Production build |
| `npm start` | Production server on port 3100 |
| `npm test` | Unit tests (Vitest) |
| `npm run test:coverage` | Tests with coverage |
| `npm run test:e2e` | Browser tests (Playwright, needs the dev server on 3100) |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run lint` | ESLint |
| `npm run verify` | typecheck + lint + tests |
| `PG_TEST_URL=... npm test` | Also run the PostgreSQL repository integration tests (needs a disposable DB with the baseline schema) |
| `npm run db:generate` | Generate a Drizzle migration from the schema |

The browser suite reads `/api/health` first, so it asserts against whatever your
`.env.local` reports instead of expecting a blank install. Paths that cost money
or touch Gmail are opt-in: `E2E_LIVE_AI=1` allows real model calls,
`E2E_ALLOW_SEND=1` allows a real send. Without them those tests are skipped.

## Layout

```
src/
  app/
    page.tsx                  home, the nav cards
    compose/                  the composer
    drafts/                   the review queue
    documents/                document → bulk send
    campaigns/                drip sequences
    logs/                     the audit log
    settings/                 connect, watcher, limits
    api/
      auth/google/            OAuth start + callback
      compose/                draft, refine, stream
      messages/               list, approve, discard, push, send
      threads/                inbound threads
      documents/              upload, extract, batch
      campaigns/              list, create, enrol, run
      scheduler/tick/         queue state, run one pass
      autoreply/watch/        run one watcher pass
      contacts/ prompts/ settings/ health/
  lib/
    ai/                       provider, writer, prompts, cost, schema
    api/                      rate limiting, error responses
    auth/google.ts            OAuth URLs, code exchange, profile lookup
    autoreply/                classifier, watcher service
    campaigns/                campaign service
    compose/                  request parsing, email builder
    config.ts                 Zod-validated environment
    container.ts              composition root
    db/
      client.ts               SQLite client + pragmas (migration source)
      schema.ts               SQLite schema (migration source)
      schema.pg.ts            PostgreSQL runtime schema
      migration/              SQLite → PostgreSQL tooling
    documents/                parse, extract, batch send
    drafts/                   the review-queue service
    logging/                  structured logger
    mail/
      mime.ts                 MIME builder (header-injection safe)
      gmail.ts                MailProvider implementation
      types.ts                provider contract
    policy/                   evaluate, allowlist, content, idempotency
    repos/                    accounts, allowlist, audit, campaigns,
                              contacts, drafts, jobs, messages,
                              prompts, settings
    scheduler/                the job queue runner
    security/crypto.ts        AES-256-GCM sealing for refresh tokens
    send/service.ts           the send path
    settings/                 the operator-adjustable settings
drizzle-pg/                   PostgreSQL baseline migrations
drizzle-sqlite/               SQLite source migrations
drizzle-stale-all-uuid/       quarantined pre-migration PG baseline (not used)
```

## Database

Runtime target: Neon PostgreSQL, and the runtime is PostgreSQL-only: the
container requires `DATABASE_URL` and fails fast when it is unset. The runtime
schema is `src/lib/db/schema.pg.ts` and the baseline is in `drizzle-pg/`.
SQLite (`data/mail.db`) is the one-time migration source and is kept as a
recovery point for a retention window; the runtime no longer falls back to it.
`scripts/migrate-sqlite-to-pg.ts` validates, batches, verifies, and can dry-run
with a rollback; see `docs/neon-postgres.md`.

PR2a added the `pg`/Pool + node-postgres client and kept the runtime on
SQLite. PR2b converted the repositories and services to async behind a
`RepoContext` (`sqliteContext`/`postgresContext`), so each repository runs
against the active dialect. PR2c wires the PostgreSQL runtime: when
`DATABASE_URL` is set, the container opens Neon and builds every repository on
`postgresContext`. PR4 cut over to Neon — the dry run and the live migration
(349 rows across all 12 tables) passed verification, and `npm run verify:data`
still passes. PR5 made the runtime PostgreSQL-only: the container now requires
`DATABASE_URL` and fails fast instead of falling back to SQLite. The SQLite
source (`data/mail.db`) and the pre-cutover backup in `data/backups/` are
retained as the recovery point for a retention window; prune backups older
than that window once you are confident. The runtime URL in use is the
direct/unpooled Neon URL because no pooled URL was configured; production
should point `DATABASE_URL` at the pooled URL. Rollback: deploy the previous
release or restore the backup (the current release has no SQLite fallback).

The repository suite runs against an in-memory SQLite database. Eleven
PostgreSQL integration tests in `src/lib/repos/pg.integration.test.ts` run only
when `PG_TEST_URL` points at a database with the baseline schema; they are
prefix-isolated and clean up after themselves, so a disposable empty database
is recommended for CI but a populated one works:

```sh
PG_TEST_URL='postgresql://user:password@host.../neondb?sslmode=require' npm test
```

PR3 made the queue and send path safe against retries and crashes: job
transitions carry the claim attempt, a second send with an in-flight
idempotency key is blocked (or the stuck row is held for review), and a
campaign enrolment writes its audit entry in the same transaction. PR5 added
a 10-minute recovery lease to the job queue (`recoverStale` only re-queues
jobs whose lease expired), so an actively running job is not stolen.

### The layering rule

`app/` (thin routes) → `lib/` services → `lib/repos` → `lib/clients`. No module
reaches for `process.env` on its own: everything asks `container.ts`, which is
the only place the environment is read. That is what makes the whole app
testable against an in-memory database and a fake provider.

## Security notes

- Gmail refresh tokens are sealed with AES-256-GCM (`MAIL_TOKEN_KEY`) before they
  touch SQLite. Losing the key means reconnecting; leaking it means re-issuing
  credentials.
- `.env.local` and `./data` are gitignored.
- Every outbound message goes through the policy engine. Nothing reaches an
  inbox without passing it.
- Bulk and document-driven sends always require explicit confirmation, and
  each recipient gets their own copy rather than a shared one.
- An auto-reply needs three things at once: an allowlisted sender, a
  confidence above the floor, and a thread under its reply cap. Miss any one
  and it becomes a draft instead.
- Unsubscribing is permanent. A later step cannot put a contact back into a
  drip sequence.
- The kill switch routes everything to drafts regardless of policy, so you can
  stop the app sending without disconnecting Gmail.
- Every send, hold and block is written to the audit log, with what it cost.
