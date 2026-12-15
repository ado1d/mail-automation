# Mail Automation

A local-first AI email assistant for Gmail. Describe the email you want, and the
assistant writes it, checks it against your allowlist and daily limits, then
sends — or holds it as a draft for your approval.

The full design lives in
[`.claude/plans/gmail-ai-automation.plan.md`](.claude/plans/gmail-ai-automation.plan.md).

## Status

**Phase 1 in progress — the safety core and send path are done, the AI composer is next.**

| Phase | Scope | State |
|-------|-------|-------|
| 0 | Scaffold, SQLite, OAuth, `MailProvider` | built; real-send check waits on OAuth credentials |
| 1 | Policy engine, send path, audit log | built · composer pending |
| 2 | Drafts and approval UI | planned |
| 3 | Inbox watcher and auto-reply | planned |
| 4 | Document ingestion and bulk send | planned |
| 5 | Campaigns, drip, digest | planned |
| 6 | Hardening and coverage | planned |

The policy tests and coverage evidence live in
[`docs/tdd/phase-1-policy.tdd.md`](docs/tdd/phase-1-policy.tdd.md).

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
| `npm run typecheck` | `tsc --noEmit` |
| `npm run lint` | ESLint |
| `npm run verify` | typecheck + lint + tests |
| `npm run db:generate` | Generate a Drizzle migration from the schema |

## Layout

```
src/
  app/
    api/auth/google/          OAuth start + callback
    api/health/               liveness probe
    settings/                 connect + status UI
  lib/
    auth/google.ts            OAuth URLs, code exchange, profile lookup
    config.ts                 Zod-validated environment
    container.ts              composition root
    db/
      client.ts               SQLite + pragmas + migrations
      schema.ts               Drizzle schema
    mail/
      mime.ts                 MIME builder (header-injection safe)
      gmail.ts                MailProvider implementation
      types.ts                provider contract
    repos/                    accounts, settings, audit
    security/crypto.ts        AES-256-GCM sealing for refresh tokens
drizzle/                      generated SQL migrations
```

## Security notes

- Gmail refresh tokens are sealed with AES-256-GCM (`MAIL_TOKEN_KEY`) before they
  touch SQLite. Losing the key means reconnecting; leaking it means re-issuing
  credentials.
- `.env.local` and `./data` are gitignored.
- Every outbound message goes through the policy engine in Phase 1. Bulk and
  document-driven sends will always require explicit confirmation.
