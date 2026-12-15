# Gmail AI Email Automation — Implementation Plan

**Status:** Draft for review
**Stack:** TypeScript / Node.js (Next.js 15 + SQLite)
**Deployment:** Local machine first
**Date:** 2026-12-15

---

## 1. Goal

A local-first system that connects to your Gmail account, lets you instruct an AI
assistant in plain language (or by uploading a PDF/DOCX/TXT), and sends email
automatically — with an allowlist, daily limits, and a human confirmation step
for bulk or document-driven sends.

You keep full control: every send is logged, reversible-in-spirit (draft mode),
and gated by a policy engine you can tune.

---

## 2. What You Asked For

| # | Capability | Trigger | Autonomy |
|---|------------|---------|----------|
| 1 | **AI Email Composer** — describe the email you want, AI writes subject + body, you refine and send | You type a prompt | Auto-send if allowlisted, else draft |
| 2 | **Incoming auto-reply** — read new mail, classify, reply | New Gmail message | Auto-send if allowlisted sender + confidence high, else draft |
| 3 | **Scheduled campaigns** — sequences, drip, follow-ups | Cron schedule | Auto-send within caps |
| 4 | **Scheduled digest** — inbox summary to you/team | Cron schedule | Auto-send (self only) |
| 5 | **Document → bulk send** — upload PDF/DOCX/TXT containing addresses + instructions, AI extracts and sends to many recipients | Manual upload | **Always requires explicit confirmation + editable content** |

---

## 3. Architecture

```mermaid
flowchart TB
  subgraph UI["Local Web UI (Next.js)"]
    C[Compose / Prompt]
    D[Drafts & Approvals]
    P[Policy & Allowlist]
    L[Audit Log]
  end

  subgraph Core["Core Services"]
    O[Gmail OAuth Client]
    A[AI Provider Layer]
    E[Email Builder + Validator]
    POL[Policy Engine]
    Q[Job Queue]
  end

  subgraph External
    G[Gmail API]
    LLM[OpenAI / Anthropic]
  end

  C --> E
  E --> A
  A --> LLM
  E --> POL
  POL -->|allow| O
  POL -->|block| D
  O --> G
  G -->|new mail| W[Inbox Watcher]
  W --> A
  Q --> POL
  POL --> L
```

### Layering rule

```
app/          Next.js routes + UI        (thin — no business logic)
  ↓
lib/services/ business logic             (pure, unit-testable)
  ↓
lib/repos/    data access                (SQLite, parameterized)
  ↓
lib/clients/  Gmail, LLM, filesystem     (swappable adapters)
```

No service imports `googleapis` directly — it goes through a `MailProvider`
interface so tests can use a fake.

---

## 4. Data Model (SQLite via Drizzle ORM)

| Table | Purpose | Key columns |
|-------|---------|-------------|
| `accounts` | Gmail OAuth credentials | `email`, `refresh_token` (encrypted), `scopes`, `status` |
| `contacts` | Known recipients | `email`, `name`, `allowlisted`, `notes`, `last_contacted_at` |
| `allowlist_rules` | Domain / address allow rules | `pattern`, `mode` (exact/domain), `active` |
| `messages` | Every outbound email | `account_id`, `to`, `subject`, `body`, `status`, `source`, `ai_model`, `cost_micros`, `gmail_message_id`, `idempotency_key` |
| `drafts` | Awaiting approval | `message_id`, `reason_blocked`, `review_token` |
| `saved_prompts` | Reusable composer prompts | `name`, `prompt_text`, `defaults_json` |
| `campaigns` | Scheduled sequences | `name`, `status`, `schedule_cron` |
| `campaign_steps` | Individual emails in a sequence | `campaign_id`, `step_no`, `delay_hours`, `template` |
| `enrollments` | Contact ↔ campaign | `campaign_id`, `contact_id`, `next_run_at`, `state` |
| `jobs` | Durable queue | `kind`, `payload`, `run_at`, `attempts`, `status` |
| `audit_log` | Append-only record | `actor`, `action`, `subject_id`, `detail_json`, `created_at` |
| `settings` | Runtime config | `key`, `value_json` |

`messages.status` values: `queued` → `policy_check` → `sending` → `sent` → `failed` / `blocked` / `draft`.

**Idempotency:** every send carries a deterministic `idempotency_key`
(`hash(account + recipients + subject + campaign_step + day)`). The unique
constraint prevents double-sends when a job retries.

---

## 5. Policy Engine (the safety core)

Every outbound email — no exceptions — passes through `evaluateSend()`:

```mermaid
flowchart LR
  M[Message] --> K{Kill switch on?}
  K -->|yes| BLOCK[Block]
  K -->|no| AL{Recipient allowlisted?}
  AL -->|no| DRAFT[Route to draft]
  AL -->|yes| CAP{Daily cap reached?}
  CAP -->|yes| DRAFT
  CAP -->|no| DUP{Duplicate key?}
  DUP -->|yes| BLOCK
  DUP -->|no| SCAN{Content safety scan?}
  SCAN -->|fail| DRAFT
  SCAN -->|pass| SEND[Send]
```

### Default limits (configurable in Settings)

| Limit | Default | Rationale |
|-------|---------|-----------|
| Emails per day (all) | 50 | Well under Gmail's 500/day free limit |
| Emails per recipient per day | 1 | Prevents accidental loops |
| Emails per campaign run | 25 | Blast-radius control |
| Auto-reply per thread | 2 | Stops infinite reply loops |
| Max recipients per message | 20 | Gmail allows 100; keep it conservative |
| Bulk (>1 recipient) auto-send | **Never** | Always requires confirmation |

### Content safety scan

Rejects or drafts a message if it contains:
- Anything matching credential patterns (API keys, private keys, passwords)
- Unresolved template placeholders (`{{...}}`, `[NAME]`)
- Empty subject or empty body
- A recipient domain that differs from the allowlist in bulk mode
- Prompt-injection markers echoed from inbound mail (e.g. "ignore previous instructions")

**Kill switch:** one toggle in Settings + `ECC_MAIL_KILL_SWITCH=1` env var. When on,
everything routes to drafts. Tested by an automated test.

---

## 6. AI Email Composer (Prompt → Email)

The compose screen is **prompt-first, not blank-page-first**. You describe the email
in your own words; the assistant writes it; you refine and send.

```mermaid
flowchart LR
  P[Your prompt] --> C[Composer]
  X[Attached context<br/>thread / contact / file] --> C
  T[Tone + length controls] --> C
  C --> AI[LLM]
  AI --> D[Subject + body]
  D --> R{Refine?}
  R -->|regenerate| AI
  R -->|edit| U[You edit inline]
  R -->|done| POL[Policy engine]
  U --> POL
```

### Inputs

- **Free-form prompt** — e.g. *"Write a polite follow-up to Sarah about the delayed
  shipment — apologetic but firm, ask for a new ETA by Friday."*
- **Optional context** — attach an email thread, a contact, or an uploaded file so
  the draft is grounded in real facts.
- **Controls** — tone (neutral / warm / formal / direct / apologetic), length
  (short / medium / detailed), language, and sign-off identity.

### Output

- Subject + body, streamed into the editor as it generates
- **Three variations** on request, side by side, pick one
- **Refine box** — follow-up instructions applied to the current draft:
  *"shorter"*, *"less formal"*, *"add a deadline"*, *"drop the apology"*, *"add a P.S."*
- **Inline editing** — what you see is exactly what sends. The AI is a starting
  point, never a locked output.

### Grounding rules

- When a thread, contact, or file is attached, it is passed as context and the
  model must not invent facts beyond it. Missing details are surfaced as questions,
  not fabricated.
- Unresolved placeholders (`{{name}}`, `[COMPANY]`) block sending — the policy
  engine catches them before they leave.
- Every generation stores **prompt + model + token cost** in the audit log, so any
  sent email can be traced back to the instruction that produced it.

### Regenerate vs. refine

| Action | Behavior | Cost |
|--------|----------|------|
| **Regenerate** | Fresh attempt from the same prompt | Full generation |
| **Refine** | Edits the current draft, preserving what you liked | Cheaper, context-cached |

### Reusable prompts

Saved prompts become templates: *"Follow-up on unpaid invoice"*,
*"Meeting reschedule"*, *"Intro to a new contact"*. One click loads the prompt with
the contact's details pre-filled.

---

## 7. Document → Bulk Send Flow

```mermaid
sequenceDiagram
  participant U as You
  participant W as Web UI
  participant X as Extractor
  participant AI as LLM
  participant P as Policy

  U->>W: Upload PDF/DOCX/TXT
  W->>X: Parse to text
  X->>AI: Extract recipients + intent (JSON schema)
  AI-->>X: {recipients[], subject, body, per_recipient_notes}
  X->>W: Preview: N recipients, editable body
  W->>U: "Confirm send to N addresses?"
  U->>W: Edits body, clicks Confirm
  W->>P: Batch (still capped at 25/run)
  P-->>U: Per-recipient results
```

Extraction is schema-validated with Zod — the LLM cannot invent a free-form shape.
Invalid addresses are surfaced for manual fix, never silently dropped.

**Bulk sends never auto-send**, even with the kill switch off and everything
allowlisted. This is a hard rule in the policy engine, covered by a test.

---

## 8. Phases

### Phase 0 — Foundation & Gmail Connection (½ day)

- [ ] Scaffold Next.js 15 + TypeScript + Tailwind, strict mode
- [ ] Drizzle + SQLite, migration for `accounts`, `settings`, `audit_log`
- [ ] Google Cloud project, OAuth client (Desktop), scopes:
      `gmail.send`, `gmail.readonly`, `gmail.modify`, `userinfo.email`
- [ ] OAuth callback route, token exchange, encrypted refresh-token storage
- [ ] `MailProvider` interface + `GmailProvider` implementation
- [ ] **Acceptance:** "Connect Gmail" works end-to-end; a hardcoded test email
      arrives in your inbox from the UI

### Phase 1 — AI Composer & Send with Policy (1.5 days)

- [ ] `messages`, `contacts`, `allowlist_rules`, `saved_prompts`, `jobs` tables
- [ ] `EmailBuilder` (subject/body/recipients) with Zod validation
- [ ] `evaluateSend()` policy engine + full unit test suite
- [ ] **Composer**: prompt → streamed subject + body; tone/length controls
- [ ] **Refine loop**: apply follow-up instructions to the current draft without a full regeneration
- [ ] **Variations**: generate 3 options, pick one into the editor
- [ ] **Grounding**: attach thread / contact / file as context
- [ ] Saved prompts (templates) with contact detail pre-fill
- [ ] Audit log writer + Logs page (stores prompt + model + cost per generation)
- [ ] **Acceptance:** "write a follow-up to X about Y" produces a sendable draft;
      refine shortens it without losing facts; a variation can be promoted; an
      unresolved `{{placeholder}}` blocks the send; allowlisted send succeeds;
      non-allowlisted routes to draft; kill switch blocks everything

### Phase 2 — Drafts & Approval UI (1 day)

- [ ] Draft list with inline edit, approve, discard
- [ ] Push drafts into Gmail's Drafts folder (so you can send from mobile)
- [ ] Approval → re-run policy → send
- [ ] **Acceptance:** a blocked message can be edited and approved from the UI

### Phase 3 — Inbox Watcher & Auto-Reply (1–2 days)

- [ ] Gmail `users.watch` + Pub/Sub **or** polling every 2 min (start with polling)
- [ ] Thread-aware classification (needs reply / FYI / spam / invoice / meeting)
- [ ] Reply generation grounded in thread history
- [ ] Auto-send only when: allowlisted sender + confidence ≥ 0.8 + thread reply count < 2
- [ ] **Acceptance:** a test email to yourself gets a correct auto-reply;
      a third reply in the same thread is suppressed

### Phase 4 — Document Ingestion & Bulk Send (1–2 days)

- [ ] Upload endpoint (size limit, content-type sniffing, re-encode)
- [ ] Parsers: `pdf-parse`, `mammoth` (docx), plain text
- [ ] LLM extraction with strict Zod schema + per-recipient personalization
- [ ] Confirmation screen: recipient table, editable body, per-recipient preview
- [ ] Batched send with 25/run cap, progress, per-recipient error reporting
- [ ] **Acceptance:** a 3-address PDF produces 3 personalized emails after
      explicit confirmation; unconfirmed batches cannot send

### Phase 5 — Campaigns & Digest (1–2 days)

- [ ] `campaigns`, `campaign_steps`, `enrollments`
- [ ] Scheduler: in-process `node-cron` ticking every minute, pulling due jobs
- [ ] Drip/follow-up execution with delay steps and unsubscribe handling
- [ ] Daily digest job (inbox summary → your own address)
- [ ] **Acceptance:** a 2-step sequence with a 1-minute delay fires both steps;
      restarting the process resumes without duplicates

### Phase 6 — Hardening (1 day)

- [ ] Rate limiting on all API routes
- [ ] Encrypt tokens at rest (AES-256-GCM, key from OS keychain or `.env`)
- [ ] Structured logging with recipient redaction
- [ ] Test suite ≥ 80% coverage (policy engine ≥ 95%)
- [ ] `npm run verify`: typecheck + lint + test
- [ ] **Acceptance:** full verification passes; a chaos test (kill mid-batch)
      leaves no duplicate sends

**Total estimate: 7–10 focused days.**

---

## 9. Risks & Mitigations

| Risk | Impact | Mitigation |
|------|--------|------------|
| **Google OAuth "Testing" mode expires refresh tokens every 7 days** | App stops working weekly | Set publishing status to **In production** (unverified apps still work with a warning, 100-user cap) or use an **Internal** app on Google Workspace. Documented in setup guide. |
| Restricted scopes need verification for public release | Can't ship to strangers | This is a personal tool — internal/unverified is fine. Revisit only if distributing. |
| Gmail daily send limits (500 free / 2000 Workspace) | Sends rejected | Policy caps at 50/day by default, far below the limit |
| AI hallucinates a recipient or fact | Wrong email sent | Extraction schema-validated; bulk always confirmed; auto-reply grounded in thread; confidence threshold |
| Infinite auto-reply loop | Spam to a contact | Thread reply cap of 2 + per-recipient daily cap of 1 |
| Prompt injection from inbound email | AI does something unintended | Inbound content treated as untrusted data; injection markers detected; tools never exposed to the reply generator |
| Token theft | Full mailbox access | Encrypted at rest, `.env` gitignored, local-only server bound to `127.0.0.1` |
| Duplicate sends on retry | Embarrassment | Idempotency key + unique constraint |

---

## 10. Explicitly Out of Scope (v1)

- Multi-user / multi-tenant
- Sending from domains other than your Gmail (no ESP integration)
- Marketing-grade analytics (opens, clicks)
- Mobile app
- Outlook / IMAP providers (the `MailProvider` interface leaves room)

---

## 11. Decisions I Need From You

1. **AI provider** — OpenAI, Anthropic, or both with a switch? (I default to OpenAI `gpt-4o-mini` for drafting, `gpt-4o` for document extraction.)
2. **Google account type** — personal `@gmail.com` or Google Workspace? (Workspace lets us use an *Internal* app: no 7-day token expiry, no verification.)
3. **Auto-reply tone** — match your writing style from past sent mail, or a neutral professional voice?
4. **Anything you want in the digest?** — unread count, action items, deadlines, or a full summary?

---

## 12. First Commit After Approval

```
feat: scaffold app, Gmail OAuth, and MailProvider adapter
```

Then Phase 1 begins with tests written first for the policy engine.
