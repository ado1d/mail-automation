"use client";

import { useState } from "react";

interface Recipient {
  email: string;
  name: string;
  note: string;
}

interface Extraction {
  subject: string;
  body: string;
  recipients: Recipient[];
  invalid: Array<{ email: string; reason: string }>;
  questions: string[];
}

interface BatchRecipientResult {
  email: string;
  outcome: "sent" | "held" | "blocked" | "failed";
  messageId?: string;
  reason?: string;
}

interface BatchResult {
  sent: number;
  held: number;
  blocked: number;
  failed: number;
  skipped: number;
  results: BatchRecipientResult[];
}

type Stage = "upload" | "preview" | "sent";

/**
 * The document → bulk send flow.
 *
 * Three steps, and the send is the last one on purpose: the operator sees
 * exactly who will get what, edits the body, and only then confirms. There
 * is no path from upload straight to an inbox.
 */
export function Documents({ connected }: { connected: boolean }) {
  const [stage, setStage] = useState<Stage>("upload");
  const [filename, setFilename] = useState("");
  const [documentText, setDocumentText] = useState("");
  const [extraction, setExtraction] = useState<Extraction | null>(null);
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [instruction, setInstruction] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [result, setResult] = useState<BatchResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function upload(file: File) {
    setBusy(true);
    setError(null);
    setNotice(null);

    try {
      const form = new FormData();
      form.append("file", file);

      const response = await fetch("/api/documents/upload", {
        method: "POST",
        body: form,
      });

      const data = (await response.json()) as {
        filename?: string;
        kind?: string;
        text?: string;
        error?: string;
      };

      if (!response.ok) throw new Error(data.error ?? "Could not read the file.");
      setFilename(data.filename ?? file.name);
      setDocumentText(data.text ?? "");
      setNotice(`Read ${data.filename}. Now work out who it is for.`);
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "Could not read the file.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function extract() {
    setBusy(true);
    setError(null);
    setNotice(null);

    try {
      const response = await fetch("/api/documents/extract", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: documentText,
          filename,
          instruction: instruction || undefined,
        }),
      });

      const data = (await response.json()) as {
        extraction?: Extraction;
        error?: string;
      };

      if (!response.ok || !data.extraction) {
        throw new Error(data.error ?? "Could not read the document.");
      }

      setExtraction(data.extraction);
      setSubject(data.extraction.subject);
      setBody(data.extraction.body);
      setStage("preview");
      setNotice(
        `Found ${data.extraction.recipients.length} recipient${
          data.extraction.recipients.length === 1 ? "" : "s"
        }.`,
      );
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "Could not read the document.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function send() {
    if (!extraction) return;

    setBusy(true);
    setError(null);
    setNotice(null);

    try {
      const response = await fetch("/api/documents/batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          subject,
          body,
          recipients: extraction.recipients,
          confirmed,
        }),
      });

      const data = (await response.json()) as {
        result?: BatchResult;
        error?: string;
      };

      if (!response.ok || !data.result) {
        throw new Error(data.error ?? "Could not send the batch.");
      }

      setResult(data.result);
      setStage("sent");
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "Could not send the batch.",
      );
    } finally {
      setBusy(false);
    }
  }

  if (stage === "sent" && result) {
    return (
      <section className="mt-8 space-y-4">
        <div className="rounded-xl border border-neutral-200 p-6 dark:border-neutral-800">
          <h2 className="font-medium">Batch finished</h2>
          <p className="mt-1 text-sm text-neutral-500">
            Sent {result.sent}. Held {result.held}. Blocked {result.blocked}.
            Failed {result.failed}.
            {result.skipped > 0 && ` ${result.skipped} left for the next run.`}
          </p>
        </div>

        <div className="overflow-x-auto rounded-xl border border-neutral-200 dark:border-neutral-800">
          <table className="w-full text-sm">
            <thead className="bg-neutral-50 text-left dark:bg-neutral-900">
              <tr>
                <th className="px-4 py-2 font-medium">Recipient</th>
                <th className="px-4 py-2 font-medium">Outcome</th>
                <th className="px-4 py-2 font-medium">Detail</th>
              </tr>
            </thead>
            <tbody>
              {result.results.map((item) => (
                <tr
                  key={item.email}
                  className="border-t border-neutral-200 dark:border-neutral-800"
                >
                  <td className="px-4 py-2 font-mono text-xs">{item.email}</td>
                  <td className="px-4 py-2">{item.outcome}</td>
                  <td className="px-4 py-2 text-neutral-500">
                    {item.reason ?? "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <button
          type="button"
          onClick={() => {
            setStage("upload");
            setExtraction(null);
            setResult(null);
            setConfirmed(false);
            setDocumentText("");
            setFilename("");
          }}
          className="rounded-lg border border-neutral-300 px-4 py-2 text-sm font-medium hover:bg-neutral-50 dark:border-neutral-700 dark:hover:bg-neutral-900"
        >
          Start another
        </button>
      </section>
    );
  }

  if (stage === "preview" && extraction) {
    return (
      <section className="mt-8 space-y-6">
        <div className="rounded-xl border border-neutral-200 p-6 dark:border-neutral-800">
          <h2 className="font-medium">
            Confirm before sending to {extraction.recipients.length} recipient
            {extraction.recipients.length === 1 ? "" : "s"}
          </h2>
          <p className="mt-1 text-sm text-neutral-500">
            Each person gets their own copy. Edit the text before you send it.
          </p>

          {extraction.questions.length > 0 && (
            <div className="mt-4 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">
              <p className="font-medium">The model asked for these:</p>
              <ul className="mt-1 list-disc pl-5">
                {extraction.questions.map((question) => (
                  <li key={question}>{question}</li>
                ))}
              </ul>
            </div>
          )}

          {extraction.invalid.length > 0 && (
            <div className="mt-4 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-900 dark:border-red-900 dark:bg-red-950 dark:text-red-200">
              <p className="font-medium">
                These addresses were in the document but cannot be used:
              </p>
              <ul className="mt-1 list-disc pl-5">
                {extraction.invalid.map((item) => (
                  <li key={item.email}>
                    <span className="font-mono text-xs">{item.email}</span> —{" "}
                    {item.reason}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        <div className="space-y-4">
          <label className="block">
            <span className="text-sm font-medium">Subject</span>
            <input
              value={subject}
              onChange={(event) => setSubject(event.target.value)}
              className="mt-1 w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-900"
            />
          </label>

          <label className="block">
            <span className="text-sm font-medium">Body</span>
            <textarea
              value={body}
              onChange={(event) => setBody(event.target.value)}
              rows={14}
              className="mt-1 w-full rounded-lg border border-neutral-300 px-3 py-2 font-mono text-sm dark:border-neutral-700 dark:bg-neutral-900"
            />
          </label>
          <p className="-mt-2 text-xs text-neutral-500">
            {"{{name}}"} is replaced with each person&rsquo;s own name.
          </p>
        </div>

        <div className="overflow-x-auto rounded-xl border border-neutral-200 dark:border-neutral-800">
          <table className="w-full text-sm">
            <thead className="bg-neutral-50 text-left dark:bg-neutral-900">
              <tr>
                <th className="px-4 py-2 font-medium">Recipient</th>
                <th className="px-4 py-2 font-medium">Name</th>
                <th className="px-4 py-2 font-medium">Preview</th>
              </tr>
            </thead>
            <tbody>
              {extraction.recipients.map((recipient) => (
                <tr
                  key={recipient.email}
                  className="border-t border-neutral-200 dark:border-neutral-800"
                >
                  <td className="px-4 py-2 font-mono text-xs">{recipient.email}</td>
                  <td className="px-4 py-2">{recipient.name || "—"}</td>
                  <td className="max-w-md px-4 py-2 text-xs whitespace-pre-wrap text-neutral-500">
                    {preview(body, recipient)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <label className="flex items-start gap-2 rounded-xl border border-neutral-200 p-4 text-sm dark:border-neutral-800">
          <input
            type="checkbox"
            checked={confirmed}
            onChange={(event) => setConfirmed(event.target.checked)}
            className="mt-1"
          />
          <span>
            I have read the list and want to send this to{" "}
            <strong>{extraction.recipients.length}</strong> address
            {extraction.recipients.length === 1 ? "" : "es"}.
          </span>
        </label>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={send}
            disabled={busy || !confirmed}
            className="rounded-lg bg-neutral-900 px-4 py-2 text-sm font-medium text-white hover:bg-neutral-700 disabled:opacity-50 dark:bg-white dark:text-neutral-900 dark:hover:bg-neutral-200"
          >
            Send {extraction.recipients.length} email
            {extraction.recipients.length === 1 ? "" : "s"}
          </button>
          <button
            type="button"
            onClick={() => setStage("upload")}
            disabled={busy}
            className="rounded-lg border border-neutral-300 px-4 py-2 text-sm font-medium hover:bg-neutral-50 disabled:opacity-50 dark:border-neutral-700 dark:hover:bg-neutral-900"
          >
            Start over
          </button>
          {!connected && (
            <span className="text-xs text-neutral-500">
              Connect Gmail before sending.
            </span>
          )}
        </div>

        {error && <ErrorNote message={error} />}
        {notice && <NoticeNote message={notice} />}
      </section>
    );
  }

  return (
    <section className="mt-8 space-y-4">
      <div className="rounded-xl border border-neutral-200 p-6 dark:border-neutral-800">
        <h2 className="font-medium">Upload a document</h2>
        <p className="mt-1 text-sm text-neutral-500">
          A PDF, a Word document or a plain-text file. The assistant reads it,
          works out who it is for, and writes one email per person. Nothing is
          sent until you confirm the list.
        </p>

        <input
          type="file"
          accept=".pdf,.docx,.txt,text/plain,application/pdf"
          disabled={busy}
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void upload(file);
          }}
          className="mt-4 block w-full text-sm file:mr-3 file:rounded-lg file:border-0 file:bg-neutral-900 file:px-4 file:py-2 file:font-medium file:text-white hover:file:bg-neutral-700 dark:file:bg-white dark:file:text-neutral-900"
        />

        {filename && (
          <p className="mt-3 text-sm text-neutral-500">
            Read <span className="font-medium">{filename}</span> (
            {documentText.length} characters).
          </p>
        )}
      </div>

      {documentText && (
        <div className="rounded-xl border border-neutral-200 p-6 dark:border-neutral-800">
          <label className="block">
            <span className="text-sm font-medium">
              What should the email say? (optional)
            </span>
            <input
              value={instruction}
              onChange={(event) => setInstruction(event.target.value)}
              placeholder="e.g. tell them the invoice is due on Friday"
              className="mt-1 w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-900"
            />
          </label>

          <button
            type="button"
            onClick={extract}
            disabled={busy}
            className="mt-4 rounded-lg bg-neutral-900 px-4 py-2 text-sm font-medium text-white hover:bg-neutral-700 disabled:opacity-50 dark:bg-white dark:text-neutral-900 dark:hover:bg-neutral-200"
          >
            Work out the recipients
          </button>
        </div>
      )}

      {error && <ErrorNote message={error} />}
      {notice && <NoticeNote message={notice} />}
    </section>
  );
}

function preview(body: string, recipient: Recipient): string {
  const text = body
    .replace(/\{\{\s*name\s*\}\}/gi, recipient.name || recipient.email)
    .replace(/\{\{\s*email\s*\}\}/gi, recipient.email)
    .replace(/\{\{\s*note\s*\}\}/gi, recipient.note);

  return text.length > 400 ? `${text.slice(0, 400)}…` : text;
}

function ErrorNote({ message }: { message: string }) {
  return (
    <p className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-900 dark:border-red-900 dark:bg-red-950 dark:text-red-200">
      {message}
    </p>
  );
}

function NoticeNote({ message }: { message: string }) {
  return (
    <p className="rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">
      {message}
    </p>
  );
}
