# Phase 1 — Policy engine and send path: TDD evidence

Source plan: [`.claude/plans/gmail-ai-automation.plan.md`](../../.claude/plans/gmail-ai-automation.plan.md) §5, §8 Phase 1.
Scope of this report: the safety core and the send path. The AI composer is not
included yet.

## User journeys

1. As the owner, I want an email to someone I have allowlisted to go out, so I
   stop writing routine follow-ups by hand.
2. As the owner, I want anything to an unknown address held as a draft, so the
   assistant can never cold-email on my behalf.
3. As the owner, I want one kill switch that stops every send, so a runaway loop
   costs nothing.
4. As the owner, I want a placeholder or a pasted API key to stop a message
   before the recipient sees it.
5. As the owner, I want the same message to never be sent twice in a day, so a
   retried job cannot double-send.
6. As the owner, I want a document-driven or bulk send to wait for my explicit
   confirmation, so a bad extraction cannot blast 40 strangers.

## Task report

| Task | What was done | Validation actually run | Result |
|------|---------------|-------------------------|--------|
| Policy engine | Pure `evaluateSend` returning `send` / `draft` / `block` with every applicable reason | `npx vitest run src/lib/policy` | RED first: 5 suites failed with missing modules. GREEN: 66 tests pass |
| Schema | `contacts`, `allowlist_rules`, `messages`, `saved_prompts`, `jobs` + migration `0001` | `npx drizzle-kit generate` | 8 tables, 1 foreign key |
| Repositories | messages, contacts, allowlist rules | `npx vitest run src/lib/repos` | 45 tests pass |
| Send service | `createSendService` — state assembly, verdict, persistence, send, audit | `npx vitest run src/lib/send` | 13 tests pass |
| Whole project | typecheck + lint + tests | `npm run verify` | 175 tests, 18 files, all pass |
| Coverage | v8 coverage across the suite | `npm run test:coverage` | 90.7% statements, 87.3% branches, 91.8% lines |

## Test specification

| # | What is guaranteed | Test file | Type | Result |
|---|--------------------|-----------|------|--------|
| 1 | An allowlisted single message is sent | `src/lib/policy/evaluate.test.ts` | unit | PASS |
| 2 | A non-allowlisted recipient is drafted, not sent | `src/lib/send/service.test.ts` | integration | PASS |
| 3 | The kill switch drafts everything, even allowlisted mail | `src/lib/send/service.test.ts` | integration | PASS |
| 4 | The daily cap drafts further mail once reached | `src/lib/send/service.test.ts` | integration | PASS |
| 5 | A recipient already emailed today is drafted | `src/lib/policy/evaluate.test.ts` | unit | PASS |
| 6 | The same message twice in a day is blocked and Gmail is called once | `src/lib/send/service.test.ts` | integration | PASS |
| 7 | Bulk sends wait for confirmation; confirmed bulk sends go out | `src/lib/send/service.test.ts` | integration | PASS |
| 8 | Document-driven sends always wait for confirmation | `src/lib/send/service.test.ts` | integration | PASS |
| 9 | An auto-reply stops after the per-thread cap | `src/lib/send/service.test.ts` | integration | PASS |
| 10 | An unresolved placeholder drafts the message | `src/lib/policy/content.test.ts` | unit | PASS |
| 11 | A pasted API key, JWT or private key drafts the message | `src/lib/policy/content.test.ts` | unit | PASS |
| 12 | An echoed injection phrase drafts the message, a topical discussion does not | `src/lib/policy/content.test.ts` | unit | PASS |
| 13 | A domain rule does not cover subdomains or lookalike domains | `src/lib/policy/allowlist.test.ts` | unit | PASS |
| 14 | A malformed address blocks without contacting Gmail | `src/lib/policy/recipients.test.ts` | unit | PASS |
| 15 | Duplicate, reordered or recased recipients produce the same idempotency key | `src/lib/policy/idempotency.test.ts` | unit | PASS |
| 16 | A failed send is marked failed, audited, and can be retried | `src/lib/send/service.test.ts` | integration | PASS |
| 17 | Per-recipient counts do not leak to a lookalike address | `src/lib/repos/messages.test.ts` | integration | PASS |
| 18 | The audit entry records recipients but never the body | `src/lib/send/service.test.ts` | integration | PASS |

## Coverage and known gaps

- Policy engine: 100% statements and lines, 97.8% branches.
- `container.ts` and `gmail-client.ts` are uncovered by unit tests; they are thin
  wiring around things that are tested separately. They are exercised by the
  production build and by the manual smoke test.
- No real Gmail send has been executed yet. That needs OAuth credentials, so the
  Phase 0 acceptance check is still open and is tracked in the README.

## Merge evidence

Three commits preserve the sequence: `feat: scaffold app, Gmail OAuth, and
MailProvider adapter`, `feat: policy engine with allowlist, caps and content
scan` (RED → GREEN for all five policy suites), and `feat: send service,
message/contact/allowlist repos and audit trail`. If these are squashed, this
file and the commit bodies carry the same evidence.
