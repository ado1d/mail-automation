# Phase 1/4 — Composer, document upload and the E2E suite: TDD evidence

Source plan:
[`.claude/plans/gmail-ai-automation.plan.md`](../../.claude/plans/gmail-ai-automation.plan.md)
§5 (composer), §6 (documents), §8 Phase 4.

Scope of this report: the composer and document-ingestion cycle. That includes
the reported defect — *"I cannot upload a document, I see an error"* — the
end-to-end suite that proves the app works against the running server, and the
small server changes they forced.

## User journeys

1. As the owner, I want to describe an email in a sentence and get three drafts
   back, so I can pick a voice instead of writing from scratch.
2. As the owner, I want to edit a draft, refine it with one instruction, and
   send it only after I have read it, so the assistant never sends words I have
   not seen.
3. As the owner, I want to reuse a prompt I liked, so I do not retype it.
4. As the owner, I want to upload the PDF or Word invoice I already have and
   have it read, so I do not copy addresses out by hand.
5. As the owner, I want to see the recipient list and edit the body before a
   document-driven send leaves the machine, so a misread file cannot mail
   strangers.
6. As the developer, I want the browser suite to assert against the
   configuration the server actually reports, so a machine with keys set does
   not need a blank `.env.local` to go green.
7. As the developer, I want a failing upload answered with the status that
   names the fault, so the UI can tell the operator what to fix.

## The defect, and the RED evidence

Three separate faults were behind the one symptom. Each had a runtime
reproduction before any code changed, which is the RED step for a bug fix:

| Symptom | Reproduction | Cause |
|---------|--------------|-------|
| PDF upload answered 500 | `POST /api/documents/upload` with a one-page PDF → 500, log showed `pdf.worker.mjs` not found | Next bundled `pdf-parse` → `pdfjs-dist`, whose worker file is resolved at runtime from a path inside the bundle |
| DOCX written by Windows tooling rejected | ZIP with `word\document.xml` entries → 422 "not supported" | detection only looked for the forward-slash entry name |
| Non-multipart body answered 500 | `POST` with a JSON body → 500 | `request.formData()` throws; that is a bad request, not a server fault |

Fixes: `serverExternalPackages: ["pdf-parse", "pdfjs-dist", "mammoth"]` in
`next.config.ts`; `isDocx` accepts both separator spellings; the upload route
maps a non-multipart body to `400`.

## Task report

| Task | What was done | Validation actually run | Result |
|------|---------------|-------------------------|--------|
| Upload route contract | 400 for a non-multipart body and for a missing file, 413 over the size cap, 422 for an unreadable type, 429 over the allowance | `npx vitest run src/app/api/documents/upload/route.test.ts` | 7 tests pass |
| Health payload | `GET /api/health` reports `aiConfigured` next to `googleConfigured` | `npx vitest run src/app/api/health/route.test.ts`; `curl -s localhost:3100/api/health` | 1 test passes; live body `{"ok":true,"accounts":1,"googleConfigured":true,"aiConfigured":true,"killSwitch":false}` |
| Document parsing | PDF and DOCX readers tested through one shared fixture factory | `npx vitest run src/lib/documents/parse.test.ts` | 15 tests pass (7 detection, 8 parsing) |
| E2E state awareness | Specs branch on `googleConfigured` / `accounts` / `aiConfigured` instead of assuming a blank install | `npx playwright test` | 141 passed, 15 skipped, 0 failed |
| E2E hydration | Page objects wait for React to attach handlers before typing or choosing a file | see the failing run below | 12 failures → 0 |
| Live paths | Real model calls and sends stay opt-in behind `E2E_LIVE_AI` / `E2E_ALLOW_SEND` | `E2E_LIVE_AI=1 npx playwright test --project=chromium --grep "…"` | 4 passed |
| Whole project | typecheck + lint + unit tests | `npx tsc --noEmit`, `npm run lint`, `npm test` | clean; 0 lint problems; 43 files, 498 tests pass |

### Why the E2E run needed a hydration fix

The first full run failed 12 of 156 tests, all in the document flow and the
composer, and all with the same shape: the control was visible, the action was
performed, and nothing happened. A one-off probe showed the file input holding
`note.txt` with no `POST /api/documents/upload` on the wire at all. The page had
been switched from `networkidle` to `domcontentloaded` to stop a Firefox
timeout on a cold dev server — and `domcontentloaded` fires before React
hydrates. A file chosen in that window fires its `change` event into a listener
that does not exist yet.

The fix is `tests/e2e/support/hydration.ts`: wait until the element carries the
`__reactProps$…` key React adds when it hydrates. The signal replaces a sleep
with the actual readiness condition.

## Test specification

| # | What is guaranteed | Test file | Type | Result |
|---|--------------------|-----------|------|--------|
| 1 | A text file is read and its text returned with the name and kind | `tests/e2e/documents-api.spec.ts` | E2E | PASS |
| 2 | A PDF is parsed into text, not answered with a worker error | `tests/e2e/documents-api.spec.ts` | E2E | PASS |
| 3 | A Word document is parsed into text | `tests/e2e/documents-api.spec.ts` | E2E | PASS |
| 4 | A request with no file is a 400 that says to attach one | `src/app/api/documents/upload/route.test.ts` | unit | PASS |
| 5 | A non-multipart body is a 400, not a 500 | `src/app/api/documents/upload/route.test.ts` | unit | PASS |
| 6 | A file over the size cap is a 413 | `src/app/api/documents/upload/route.test.ts` | unit | PASS |
| 7 | A ZIP that is not a Word document is a 422 and names the support | `src/app/api/documents/upload/route.test.ts` | unit | PASS |
| 8 | The seventh read in a minute is a 429 with `Retry-After` | `src/app/api/documents/upload/route.test.ts` | unit | PASS |
| 9 | Uploading a `.txt` in the browser shows "Read …" and enables the extraction step | `tests/e2e/documents.spec.ts` | E2E | PASS |
| 10 | Uploading a PDF and a `.docx` in the browser succeeds | `tests/e2e/documents.spec.ts` | E2E | PASS |
| 11 | An unreadable file shows the reason and never offers a send | `tests/e2e/documents.spec.ts` | E2E | PASS |
| 12 | The recipient list appears before the send and the send stays disabled until confirmed | `tests/e2e/documents.spec.ts` (live) | E2E | PASS |
| 13 | Extraction names the recipient in the document and reports its cost | `tests/e2e/documents-api.spec.ts` (live) | E2E | PASS |
| 14 | The composer paints its prompt, tone, length, variation and sign-off controls | `tests/e2e/compose.spec.ts` | E2E | PASS |
| 15 | The composer reflects whether drafting is possible for this server | `tests/e2e/compose.spec.ts` | E2E | PASS |
| 16 | Nothing that can send is on screen before a draft exists | `tests/e2e/compose-flow.spec.ts` | E2E | PASS |
| 17 | A saved prompt appears in the picker and the test deletes it afterwards | `tests/e2e/compose-flow.spec.ts` | E2E | PASS |
| 18 | A live prompt returns drafts, a model name and a positive cost | `tests/e2e/compose-api.spec.ts` (live) | E2E | PASS |
| 19 | The send route rejects invalid input with 422 and blocks over the recipient cap without contacting Gmail | `tests/e2e/send-api.spec.ts` | E2E | PASS |
| 20 | `/api/health` reports booleans and an account count a client can branch on | `src/app/api/health/route.test.ts`, `tests/e2e/api-health.spec.ts` | unit + E2E | PASS |
| 21 | Every route in the app answers 200 | live check: `/`, `/compose`, `/documents`, `/drafts`, `/logs`, `/campaigns`, `/settings`, `/api/health` | smoke | PASS |

## Coverage and known gaps

- Unit suite: 43 files, 498 tests. `pdf-parse` and `mammoth` are exercised
  through real bytes built by `tests/fixtures/documents.ts`, so the parsers are
  covered without a checked-in binary.
- The E2E suite deliberately does not spend money or send mail by default. The
  five live paths per browser are skipped unless `E2E_LIVE_AI=1` (model calls)
  or `E2E_ALLOW_SEND=1` (a real send) is set; that is the 15 skips in the
  141/15/0 result. They were run once on Chromium to prove they work.
- The suite runs one worker. Several parallel first-loads on this Windows
  machine crashed the Turbopack CSS loader; serial is reliable and the whole
  three-browser run takes about four minutes.
- A real Gmail send is still unproven. It needs an operator in the browser to
  complete the OAuth consent, so the Phase 0 acceptance check stays open in the
  README.

## Merge evidence

The feature landed in `feat: complete phases 1-6 — composer, drafts, watcher,
documents, campaigns, scheduler`. This repair — the upload route, the two
readers, the health field, the E2E rewrite and this report — is a separate
commit so the fix and its coverage can be reviewed together.
