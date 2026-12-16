# Document dispatch controls — recipient choice, on-screen rewriting, attachments

Source plan:
[`.claude/plans/gmail-ai-automation.plan.md`](../../.claude/plans/gmail-ai-automation.plan.md)
§6 (documents) and §7 (attachments and autonomy).

Scope: the three things an operator could not do on the document preview —
choose *which* of the found addresses receive the mail, rewrite the body with
the assistant without leaving the page, and attach the files a document-driven
send should carry.

## User journeys

1. As the owner, I want to untick the addresses I do not want to write to, so a
   list the model over-reads does not become a send.
2. As the owner, I want to tell the assistant "make it shorter" on the preview
   screen and see the body change, so I do not have to go back to the composer.
3. As the owner, I want to attach my resume to every copy of an application
   email, so each recipient receives the same complete message.
4. As the owner, I want the send button to count only the people I kept, so the
   number I confirm is the number that leaves.

## Task report

| Task | What was done | Validation actually run | Result |
|------|---------------|-------------------------|--------|
| Multipart mail | `buildMimeMessage` gains `attachments`; one boundary, text part first, one base64 part per file, CRLF throughout | `npx vitest run src/lib/mail/mime.test.ts` | RED: 7 new tests failed. GREEN: 21 pass |
| Filename and type hygiene | Quotes and control characters stripped from `filename`; anything that is not `type/subtype` becomes `application/octet-stream` | same file (`strips CRLF…`, `falls back to a safe type…`) | PASS |
| Wire decoding | New `src/lib/mail/attachments.ts`: `decodeAttachments` turns `{filename, mimeType, contentBase64}` into bytes, caps 3 files / 10 MB, rejects empty or non-base64 payloads, and refuses an oversized string before expanding it | `npx vitest run src/lib/mail/attachments.test.ts` | RED: 3 tests failed on the error message, then 1 on the pre-decode guard. GREEN: 9 pass |
| Transport | `OutboundEmail.attachments`, carried through `gmail.ts` `encode()` into the MIME builder | `npx tsc --noEmit` | clean |
| Send route | `sendRequestSchema` accepts `attachments`; the route decodes them and hands them to `buildOutboundEmail` | `npx vitest run src/app/api/messages` | pass |
| Batch route | `batchSchema` accepts `attachments`; `BatchRequest.attachments` is attached to every personalised copy | `npx vitest run src/lib/documents/batch.test.ts` | 12 pass |
| Preview UI | Per-row checkbox plus header tick, `Select all` / `Select none`, "N of M selected", send disabled at zero, payload contains only ticked recipients | `E2E_LIVE_AI=1 npx playwright test tests/e2e/documents.spec.ts --project=chromium` | 9 pass |
| Assistant rewrite | Instruction box and `Rewrite with the assistant` call `POST /api/compose/refine` and replace subject and body; the cost of the call is shown | same run (`should rewrite the body with the assistant`) | PASS |
| Attachment UI | Multi-file input, per-file size, remove button, cap of 3 files / 10 MB enforced before upload | same run (`should attach a file…`) | PASS |
| Whole project | typecheck + lint + unit suite | `npm run verify` | clean; 44 files, 518 tests pass |

### The default instruction now covers both document shapes

The first live read of the operator's real PDF (a directory of 85 companies)
returned **one** recipient: the name the directory was prepared for. The
default instruction asked "who this document is addressed to", and for a
directory that is literally the person it names. The default now tells the
model to treat a letter/invoice as addressed to its named party and a
directory/list as addressed to every organisation it lists, and the upload
screen says the same thing under the input. A unit test asserts that default
carries both shapes so a later prompt edit cannot quietly drop one.

### The RED step

Both new units were written before the code and run against it:

```
 FAIL  src/lib/mail/mime.test.ts > buildMimeMessage with attachments > …
   × switches to multipart/mixed and names a boundary
   × keeps the text part and adds the file as a second part
   × carries the file bytes unchanged
   × carries the body text unchanged
   × supports more than one attachment
   × strips CRLF and quotes from an attachment filename
   × falls back to a safe type for a malformed MIME type
 Test Files  1 failed (1)
```

After the implementation the same file reported `21 passed (21)`.

`decodeAttachments` then failed for a useful reason — the tests asserted on the
specific sentence an operator would read, and the code only threw the generic
prefix:

```
AssertionError: expected [Function] to throw error matching /not valid base64/
  but got 'the attachments are not sendable'
```

The thrown message now carries the joined issues, so the API's `issues` array
and the message say the same thing.

### Why the multipart body is built this way

A boundary that the client picks can be guessed, and a file whose bytes happen
to contain the delimiter would split into a forged extra part. `crypto.randomBytes`
per message removes that possibility. Each part is base64 with its own
`Content-Type` and `Content-Disposition`, so a client that ignores the text part
still saves the file under the name the operator saw.

## Test specification

| # | What is guaranteed | Test file / command | Type | Result |
|---|--------------------|---------------------|------|--------|
| 1 | A message with no attachments stays a single `text/plain` part | `src/lib/mail/mime.test.ts:stays single-part when the list is empty` | unit | PASS |
| 2 | A message with one file becomes `multipart/mixed` with a named boundary | `src/lib/mail/mime.test.ts:switches to multipart/mixed…` | unit | PASS |
| 3 | The body text survives the multipart switch byte-for-byte | `src/lib/mail/mime.test.ts:carries the body text unchanged` | unit | PASS |
| 4 | The attachment decodes back to the original bytes | `src/lib/mail/mime.test.ts:carries the file bytes unchanged` | unit | PASS |
| 5 | Two files produce two named parts | `src/lib/mail/mime.test.ts:supports more than one attachment` | unit | PASS |
| 6 | A filename carrying CRLF cannot inject a `Bcc:` header | `src/lib/mail/mime.test.ts:strips CRLF and quotes…` | unit | PASS |
| 7 | A malformed MIME type cannot inject a header and falls back to binary | `src/lib/mail/mime.test.ts:falls back to a safe type…` | unit | PASS |
| 8 | Base64 on the wire becomes bytes, with name and type kept | `src/lib/mail/attachments.test.ts:decodes the bytes…` | unit | PASS |
| 9 | Wrapped base64 (newlines) is accepted | `src/lib/mail/attachments.test.ts:tolerates base64 broken across lines` | unit | PASS |
| 10 | More than three files is refused with a readable reason | `src/lib/mail/attachments.test.ts:refuses more files than the cap` | unit | PASS |
| 11 | Non-base64, unnamed and oversized payloads are refused | `src/lib/mail/attachments.test.ts` (four tests) | unit | PASS |
| 12 | Every personalised copy carries the same attachments | `src/lib/documents/batch.test.ts:carries the attachments on every copy` | unit | PASS |
| 13 | A batch with no files sends `attachments: undefined` | `src/lib/documents/batch.test.ts:omits attachments when there are none` | unit | PASS |
| 14 | Two found recipients start ticked, and the count reads "2 of 2 selected" | `tests/e2e/documents.spec.ts` (live) `untick a recipient` | E2E | PASS |
| 15 | Unticking one changes the count and the button to "Send 1 email" | same test | E2E | PASS |
| 16 | Zero selected disables the send even when confirmed | same test | E2E | PASS |
| 17 | `Select all` restores both recipients and re-enables the send | same test | E2E | PASS |
| 18 | A chosen file is listed and can be removed before sending | `tests/e2e/documents.spec.ts` (live) `attach a file` | E2E | PASS |
| 19 | `Rewrite with the assistant` replaces the body and reports the cost | `tests/e2e/documents.spec.ts` (live) `rewrite the body` | E2E | PASS |
| 20 | The default instruction treats a directory as a list to write to, not a letter to one person | `src/lib/documents/extract.test.ts:asks for the listed organisations…` | unit | PASS |

### Real document check

`E:\DOWNLOAD\Software_Internship_Directory_Ayman_Chowdhury.pdf` through
`POST /api/documents/upload` and `POST /api/documents/extract` with no
instruction:

```json
{"status":200,"recipients":85,"invalid":0,
 "subject":"Application for Software Engineering Internship - Ayman Chowdhury (SUST)",
 "bodyChars":991,"placeholders":true,"questions":4,
 "model":"gpt-6-luna","costMicros":2035,
 "first":{"email":"support@pathao.com","name":"Pathao",
          "note":"Ride-hailing, delivery and payments super-app"}}
```

The same upload had already read 18,760 characters of text from the PDF. The
85 rows render in the preview table with a tick each, so the operator can keep
the ones they want and attach the resume the extraction asked for. No message
was sent.

## Coverage and known gaps

- The unit suite is 44 files / 518 tests; typecheck and lint are clean.
- The live E2E paths still skip unless `E2E_LIVE_AI=1`; the run above was made
  with it set, on Chromium, and spent tokens on extraction and one rewrite.
  No mail was sent: the send button was never pressed.
- A message that actually carries a file is proven at the MIME layer, not
  against Gmail. Proving the last hop needs a real send, which still waits on
  the operator completing the OAuth consent.
- The attachment cap (3 files, 10 MB total) is duplicated in the browser and on
  the server on purpose: the browser gives instant feedback, the server is the
  one that decides.
- Idempotency is unchanged. It keys on account, recipients, subject and day, so
  attachments do not make a second same-day send to the same person possible.

## Merge evidence

RED and GREEN for this round are visible in the two transcripts above; the
E2E evidence is the 9-test live run of `tests/e2e/documents.spec.ts` on
Chromium. Commit message: `feat: choose recipients, rewrite the body and attach
files from the document preview`.
