"use client";

import { useState } from "react";
import { formatCost } from "@/lib/ai/cost";

type Tone = "neutral" | "warm" | "formal" | "direct" | "apologetic";
type Length = "short" | "medium" | "detailed";

interface Warning {
  code: string;
  message: string;
}

interface DraftView {
  subject: string;
  body: string;
  questions: string[];
  warnings: Warning[];
}

interface Template {
  id: string;
  name: string;
  promptText: string;
  defaults: { tone?: Tone; length?: Length; signOff?: string; language?: string };
}

interface Contact {
  id: string;
  email: string;
  name: string | null;
  allowlisted: boolean;
  notes: string | null;
}

interface ThreadSummary {
  id: string;
  subject: string;
  snippet: string;
  messageCount: number;
  lastDate: string;
}

interface ThreadMessage {
  from: string;
  body: string;
}

interface Grounding {
  contact?: { name?: string; email?: string };
  thread?: { subject?: string; messages: ThreadMessage[] };
  facts?: string;
}

interface SendResult {
  messageId: string;
  decision: "send" | "draft" | "block";
  reasons: Array<{ code: string; message: string }>;
  gmailMessageId: string | null;
}

const TONES: Array<{ value: Tone; label: string }> = [
  { value: "neutral", label: "Neutral" },
  { value: "warm", label: "Warm" },
  { value: "formal", label: "Formal" },
  { value: "direct", label: "Direct" },
  { value: "apologetic", label: "Apologetic" },
];

const LENGTHS: Array<{ value: Length; label: string }> = [
  { value: "short", label: "Short" },
  { value: "medium", label: "Medium" },
  { value: "detailed", label: "Detailed" },
];

/** A failed request that still carries the detail the form needs to show. */
class ApiFailure extends Error {
  constructor(
    message: string,
    readonly fields: Record<string, string> = {},
    readonly issues: string[] = [],
  ) {
    super(message);
    this.name = "ApiFailure";
  }
}

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

  const data = (await response.json().catch(() => null)) as
    | (Record<string, unknown> & { error?: string; fields?: Record<string, string>; issues?: string[] })
    | null;

  if (!response.ok) {
    throw new ApiFailure(
      data?.error ?? `The request failed (${response.status}).`,
      data?.fields ?? {},
      data?.issues ?? [],
    );
  }

  return data as T;
}

/**
 * Reads the compose stream and assembles the drafts.
 *
 * The server sends `delta` frames as the model writes and a final `done` frame
 * with the parsed drafts. If the stream breaks halfway, the error frame (or a
 * transport error) becomes an `ApiFailure` so the form shows it.
 */
async function streamCompose(
  body: Record<string, unknown>,
  options: { onDelta?: (chunk: string) => void },
): Promise<{ drafts: DraftView[]; model: string; totalCostMicros: number }> {
  const response = await fetch("/api/compose/stream", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

  if (!response.ok || !response.body) {
    const data = (await response.json().catch(() => null)) as
      | { error?: string }
      | null;
    throw new ApiFailure(data?.error ?? `The request failed (${response.status}).`);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let result: { drafts: DraftView[]; model: string; totalCostMicros: number } | null =
    null;

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });

    let newline = buffer.indexOf("\n");
    while (newline !== -1) {
      const line = buffer.slice(0, newline).replace(/\r$/, "");
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf("\n");

      if (!line.startsWith("data:")) continue;

      const payload = line.slice(5).trim();
      if (!payload) continue;

      let event: {
        type: string;
        text?: string;
        error?: string;
        drafts?: DraftView[];
        model?: string;
        totalCostMicros?: number;
      };
      try {
        event = JSON.parse(payload);
      } catch {
        continue;
      }

      if (event.type === "delta" && event.text) {
        options.onDelta?.(event.text);
      } else if (event.type === "done") {
        result = {
          drafts: event.drafts ?? [],
          model: event.model ?? "unknown",
          totalCostMicros: event.totalCostMicros ?? 0,
        };
      } else if (event.type === "error") {
        throw new ApiFailure(event.error ?? "The draft could not be written.");
      }
    }
  }

  if (!result) {
    throw new ApiFailure("The stream ended before the draft was finished.");
  }

  return result;
}

/** Splits a recipients box on commas, semicolons and newlines. */
function splitAddresses(raw: string): string[] {
  return raw
    .split(/[,;\n]/)
    .map((part) => part.trim())
    .filter(Boolean);
}

export function Composer({
  aiConfigured,
  maxVariations,
  templates: initialTemplates,
  contacts,
  threads,
}: {
  aiConfigured: boolean;
  maxVariations: number;
  templates: Template[];
  contacts: Contact[];
  threads: ThreadSummary[];
}) {
  const [prompt, setPrompt] = useState("");
  const [tone, setTone] = useState<Tone | "">("neutral");
  const [length, setLength] = useState<Length | "">("medium");
  const [variations, setVariations] = useState(1);
  const [signOff, setSignOff] = useState("");
  const [to, setTo] = useState("");
  const [cc, setCc] = useState("");

  const [drafts, setDrafts] = useState<DraftView[]>([]);
  const [selected, setSelected] = useState(0);
  const [model, setModel] = useState<string | null>(null);
  const [costMicros, setCostMicros] = useState(0);

  const [refineInstruction, setRefineInstruction] = useState("");

  const [templates, setTemplates] = useState<Template[]>(initialTemplates);
  const [templateName, setTemplateName] = useState("");

  const [groundingContactId, setGroundingContactId] = useState("");
  const [groundingThreadId, setGroundingThreadId] = useState("");
  const [facts, setFacts] = useState("");
  const [threadBody, setThreadBody] = useState<ThreadMessage[]>([]);
  const [threadSubject, setThreadSubject] = useState("");
  const [loadingThread, setLoadingThread] = useState(false);

  const [busy, setBusy] = useState<"idle" | "generating" | "refining" | "sending">(
    "idle",
  );
  const [error, setError] = useState<string | null>(null);
  const [issueList, setIssueList] = useState<string[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [sendResult, setSendResult] = useState<SendResult | null>(null);
  const [streamingText, setStreamingText] = useState("");

  const current = drafts[selected];
  const busyNow = busy !== "idle";

  function clearMessages() {
    setError(null);
    setIssueList([]);
    setNotice(null);
  }

  function handleFailure(caught: unknown) {
    if (caught instanceof ApiFailure) {
      setError(caught.message);
      setIssueList(caught.issues.length > 0 ? caught.issues : Object.values(caught.fields));
      return;
    }
    setError(caught instanceof Error ? caught.message : "Something went wrong.");
    setIssueList([]);
  }

  /**
   * Assembles the grounding the model is allowed to treat as true.
   *
   * Only what the operator actually picked is included: an empty contact or a
   * thread that failed to load must not turn into an invented fact.
   */
  function buildGrounding(): Grounding | undefined {
    const grounding: Grounding = {};

    const contact = contacts.find((item) => item.id === groundingContactId);
    if (contact) {
      grounding.contact = {
        name: contact.name ?? undefined,
        email: contact.email,
      };
    }

    if (groundingThreadId && threadBody.length > 0) {
      grounding.thread = {
        subject: threadSubject || undefined,
        messages: threadBody,
      };
    }

    if (facts.trim()) grounding.facts = facts.trim();

    return Object.keys(grounding).length > 0 ? grounding : undefined;
  }

  /** Loads a thread's messages so they can be attached as context. */
  async function loadThread(threadId: string) {
    setGroundingThreadId(threadId);
    setThreadBody([]);
    setThreadSubject("");

    if (!threadId) return;

    setLoadingThread(true);
    try {
      const response = await fetch(`/api/threads/${encodeURIComponent(threadId)}`);
      const data = (await response.json().catch(() => null)) as
        | { thread?: { subject?: string; messages?: Array<{ from: string; body: string }> } }
        | null;

      if (!response.ok || !data?.thread) {
        throw new Error("Could not read that thread.");
      }

      setThreadSubject(data.thread.subject ?? "");
      setThreadBody(data.thread.messages ?? []);
    } catch (caught) {
      setGroundingThreadId("");
      setError(
        caught instanceof Error ? caught.message : "Could not read that thread.",
      );
    } finally {
      setLoadingThread(false);
    }
  }

  async function generate() {
    clearMessages();
    setSendResult(null);

    if (!prompt.trim()) {
      setError("Describe what the email should say first.");
      return;
    }

    setBusy("generating");
    setStreamingText("");
    try {
      const result = await streamCompose(
        {
          prompt,
          tone: tone || undefined,
          length: length || undefined,
          signOff: signOff || undefined,
          variations,
          grounding: buildGrounding(),
        },
        {
          onDelta: (chunk: string) =>
            setStreamingText((previous) => previous + chunk),
        },
      );

      setDrafts(result.drafts);
      setSelected(0);
      setModel(result.model);
      setCostMicros(result.totalCostMicros);
      setNotice(
        result.drafts.length > 1
          ? `${result.drafts.length} versions ready. Pick one, edit it, then send.`
          : "Draft ready. Edit it, then send.",
      );
    } catch (caught) {
      handleFailure(caught);
    } finally {
      setBusy("idle");
      setStreamingText("");
    }
  }

  async function refine() {
    clearMessages();
    if (!current) return;

    if (!refineInstruction.trim()) {
      setError("Say what to change — for example “make it shorter”.");
      return;
    }

    setBusy("refining");
    try {
      const result = await postJson<DraftView & { costMicros: number; model: string }>(
        "/api/compose/refine",
        {
          draft: { subject: current.subject, body: current.body },
          instruction: refineInstruction,
          grounding: buildGrounding(),
        },
      );

      setDrafts((previous) =>
        previous.map((draft, index) =>
          index === selected ? result : draft,
        ),
      );
      setCostMicros((previous) => previous + result.costMicros);
      setModel(result.model);
      setRefineInstruction("");
      setNotice("Draft updated.");
    } catch (caught) {
      handleFailure(caught);
    } finally {
      setBusy("idle");
    }
  }

  async function send() {
    clearMessages();
    if (!current) return;

    setBusy("sending");
    try {
      const result = await postJson<SendResult>("/api/messages/send", {
        to: splitAddresses(to),
        cc: splitAddresses(cc),
        subject: current.subject,
        body: current.body,
        confirmed: true,
        source: "composer",
        prompt,
        aiModel: model ?? undefined,
        costMicros,
      });

      setSendResult(result);
      setNotice(
        result.decision === "send"
          ? "Sent."
          : result.decision === "draft"
            ? "Held for review — this one needs your approval before it leaves."
            : "Blocked by policy. Fix the problem and try again.",
      );
    } catch (caught) {
      handleFailure(caught);
    } finally {
      setBusy("idle");
    }
  }

  async function saveTemplate() {
    clearMessages();
    try {
      const result = await postJson<{ prompt: Template }>("/api/prompts", {
        name: templateName,
        promptText: prompt,
        defaults: {
          tone: tone || undefined,
          length: length || undefined,
          signOff: signOff || undefined,
        },
      });

      setTemplates((previous) => {
        const others = previous.filter((item) => item.id !== result.prompt.id);
        return [...others, result.prompt];
      });
      setTemplateName("");
      setNotice("Template saved.");
    } catch (caught) {
      handleFailure(caught);
    }
  }

  async function removeTemplate(id: string) {
    clearMessages();
    try {
      const response = await fetch(`/api/prompts/${id}`, { method: "DELETE" });
      if (!response.ok && response.status !== 404) {
        throw new ApiFailure("Could not delete that template.");
      }
      setTemplates((previous) => previous.filter((item) => item.id !== id));
    } catch (caught) {
      handleFailure(caught);
    }
  }

  function applyTemplate(template: Template) {
    setPrompt(template.promptText);
    setTone(template.defaults.tone ?? "neutral");
    setLength(template.defaults.length ?? "medium");
    setSignOff(template.defaults.signOff ?? "");

    // A template that names a saved contact also brings that contact's details
    // with it, so the draft addresses them by name without a second lookup.
    const named = contacts.find((contact) =>
      template.promptText.toLowerCase().includes(contact.email.toLowerCase()),
    );

    if (named) {
      setGroundingContactId(named.id);
      setTo((previous) => (previous ? previous : named.email));
      setFacts((previous) => {
        if (previous) return previous;
        const details = [named.name, named.notes].filter(Boolean).join(" — ");
        return details ? details : previous;
      });
    }

    clearMessages();
  }

  function updateCurrent(patch: Partial<DraftView>) {
    setDrafts((previous) =>
      previous.map((draft, index) =>
        index === selected ? { ...draft, ...patch } : draft,
      ),
    );
  }

  return (
    <div className="mt-8 space-y-6">
      {!aiConfigured && (
        <p className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-100">
          OPENAI_API_KEY is not set. Add it to <code>.env.local</code> and restart
          the server to generate drafts.
        </p>
      )}

      <section className="rounded-xl border border-neutral-200 p-5 dark:border-neutral-800">
        <label htmlFor="prompt" className="text-sm font-medium">
          What should the email say?
        </label>
        <textarea
          id="prompt"
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
          rows={4}
          placeholder="Follow up with Sam about invoice 42, which is due Friday. Keep it friendly and short."
          className="mt-2 w-full resize-y rounded-lg border border-neutral-300 bg-transparent px-3 py-2 text-sm outline-none focus:border-neutral-500 dark:border-neutral-700"
        />

        <div className="mt-4 grid gap-3 sm:grid-cols-4">
          <Field label="Tone" htmlFor="tone">
            <select
              id="tone"
              value={tone}
              onChange={(event) => setTone(event.target.value as Tone | "")}
              className="w-full rounded-lg border border-neutral-300 bg-transparent px-2 py-1.5 text-sm dark:border-neutral-700"
            >
              <option value="">Let the model choose</option>
              {TONES.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </select>
          </Field>

          <Field label="Length" htmlFor="length">
            <select
              id="length"
              value={length}
              onChange={(event) => setLength(event.target.value as Length | "")}
              className="w-full rounded-lg border border-neutral-300 bg-transparent px-2 py-1.5 text-sm dark:border-neutral-700"
            >
              <option value="">Let the model choose</option>
              {LENGTHS.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </select>
          </Field>

          <Field label="Versions" htmlFor="variations">
            <select
              id="variations"
              value={variations}
              onChange={(event) => setVariations(Number(event.target.value))}
              className="w-full rounded-lg border border-neutral-300 bg-transparent px-2 py-1.5 text-sm dark:border-neutral-700"
            >
              {Array.from({ length: maxVariations }, (_, index) => index + 1).map(
                (count) => (
                  <option key={count} value={count}>
                    {count}
                  </option>
                ),
              )}
            </select>
          </Field>

          <Field label="Sign-off" htmlFor="signOff">
            <input
              id="signOff"
              value={signOff}
              onChange={(event) => setSignOff(event.target.value)}
              placeholder="— Sam"
              className="w-full rounded-lg border border-neutral-300 bg-transparent px-2 py-1.5 text-sm dark:border-neutral-700"
            />
          </Field>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={generate}
            disabled={busyNow || !aiConfigured}
            className="rounded-lg bg-neutral-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50 dark:bg-white dark:text-neutral-900"
          >
            {busy === "generating" ? "Writing…" : "Generate"}
          </button>
          <span className="text-xs text-neutral-500">
            {costMicros > 0 ? `Spent so far: ${formatCost(costMicros)}` : ""}
          </span>
        </div>

        {busy === "generating" && (
          <p aria-live="polite" className="mt-3 text-xs text-neutral-500">
            Writing… {streamingText.length > 0 ? `${streamingText.length} characters so far` : "starting"}
          </p>
        )}
      </section>

      <section className="rounded-xl border border-neutral-200 p-5 dark:border-neutral-800">
        <h2 className="text-sm font-medium">Context</h2>
        <p className="mt-1 text-xs text-neutral-500">
          Attach what is already known. The assistant treats these as facts and
          asks for anything missing rather than inventing it.
        </p>

        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <Field label="Contact" htmlFor="groundingContact">
            <select
              id="groundingContact"
              value={groundingContactId}
              onChange={(event) => setGroundingContactId(event.target.value)}
              className="w-full rounded-lg border border-neutral-300 bg-transparent px-2 py-1.5 text-sm dark:border-neutral-700"
            >
              <option value="">No contact</option>
              {contacts.map((contact) => (
                <option key={contact.id} value={contact.id}>
                  {contact.name ? `${contact.name} — ${contact.email}` : contact.email}
                </option>
              ))}
            </select>
          </Field>

          <Field label="Thread" htmlFor="groundingThread">
            <select
              id="groundingThread"
              value={groundingThreadId}
              disabled={loadingThread || threads.length === 0}
              onChange={(event) => void loadThread(event.target.value)}
              className="w-full rounded-lg border border-neutral-300 bg-transparent px-2 py-1.5 text-sm disabled:opacity-50 dark:border-neutral-700"
            >
              <option value="">
                {loadingThread ? "Loading…" : threads.length === 0 ? "No threads found" : "No thread"}
              </option>
              {threads.map((thread) => (
                <option key={thread.id} value={thread.id}>
                  {thread.subject || "(no subject)"} — {thread.messageCount} message
                  {thread.messageCount === 1 ? "" : "s"}
                </option>
              ))}
            </select>
          </Field>
        </div>

        <div className="mt-3">
          <label
            htmlFor="groundingFacts"
            className="text-xs font-medium text-neutral-600 dark:text-neutral-400"
          >
            Known facts
          </label>
          <textarea
            id="groundingFacts"
            value={facts}
            onChange={(event) => setFacts(event.target.value)}
            rows={3}
            placeholder="Invoice 42 is due on Friday. Sam prefers email over phone."
            className="mt-1 w-full resize-y rounded-lg border border-neutral-300 bg-transparent px-3 py-2 text-sm dark:border-neutral-700"
          />
        </div>

        {threadBody.length > 0 && (
          <p className="mt-2 text-xs text-neutral-500">
            {threadBody.length} message{threadBody.length === 1 ? "" : "s"} from the
            thread will be attached.
          </p>
        )}
      </section>

      <section className="rounded-xl border border-neutral-200 p-5 dark:border-neutral-800">
        <h2 className="text-sm font-medium">Saved prompts</h2>
        {templates.length === 0 ? (
          <p className="mt-1 text-sm text-neutral-500">
            No templates yet. Write a prompt above and save it for reuse.
          </p>
        ) : (
          <ul className="mt-3 flex flex-wrap gap-2">
            {templates.map((template) => (
              <li key={template.id} className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => applyTemplate(template)}
                  className="rounded-full border border-neutral-300 px-3 py-1 text-xs hover:bg-neutral-100 dark:border-neutral-700 dark:hover:bg-neutral-900"
                >
                  {template.name}
                </button>
                <button
                  type="button"
                  onClick={() => removeTemplate(template.id)}
                  aria-label={`Delete ${template.name}`}
                  className="rounded-full px-1 text-xs text-neutral-400 hover:text-red-600"
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        )}

        <div className="mt-3 flex flex-wrap gap-2">
          <label htmlFor="templateName" className="sr-only">
            Template name
          </label>
          <input
            id="templateName"
            value={templateName}
            onChange={(event) => setTemplateName(event.target.value)}
            placeholder="Template name"
            className="w-48 rounded-lg border border-neutral-300 bg-transparent px-2 py-1.5 text-sm dark:border-neutral-700"
          />
          <button
            type="button"
            onClick={saveTemplate}
            disabled={!templateName.trim() || !prompt.trim()}
            className="rounded-lg border border-neutral-300 px-3 py-1.5 text-sm disabled:opacity-40 dark:border-neutral-700"
          >
            Save current prompt
          </button>
        </div>
      </section>

      <div aria-live="polite" className="space-y-2">
        {error && (
          <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-900 dark:border-red-900 dark:bg-red-950 dark:text-red-100">
            <p>{error}</p>
            {issueList.length > 0 && (
              <ul className="mt-1 list-disc pl-5 text-xs">
                {issueList.map((issue) => (
                  <li key={issue}>{issue}</li>
                ))}
              </ul>
            )}
          </div>
        )}
        {notice && !error && (
          <p className="rounded-lg border border-neutral-200 p-3 text-sm text-neutral-700 dark:border-neutral-800 dark:text-neutral-300">
            {notice}
          </p>
        )}
      </div>

      {drafts.length > 0 && (
        <section className="rounded-xl border border-neutral-200 p-5 dark:border-neutral-800">
          {drafts.length > 1 && (
            <div role="tablist" aria-label="Draft versions" className="mb-4 flex gap-2">
              {drafts.map((draft, index) => (
                <button
                  key={index}
                  role="tab"
                  aria-selected={index === selected}
                  type="button"
                  onClick={() => setSelected(index)}
                  className={
                    index === selected
                      ? "rounded-lg bg-neutral-900 px-3 py-1 text-xs font-medium text-white dark:bg-white dark:text-neutral-900"
                      : "rounded-lg border border-neutral-300 px-3 py-1 text-xs dark:border-neutral-700"
                  }
                >
                  Version {index + 1}
                </button>
              ))}
            </div>
          )}

          {current && (
            <div className="space-y-3">
              {current.questions.length > 0 && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-100">
                  <p className="font-medium">The assistant needs to know:</p>
                  <ul className="mt-1 list-disc pl-5 text-xs">
                    {current.questions.map((question) => (
                      <li key={question}>{question}</li>
                    ))}
                  </ul>
                </div>
              )}

              {current.warnings.length > 0 && (
                <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-900 dark:border-red-900 dark:bg-red-950 dark:text-red-100">
                  <p className="font-medium">This will not send as written:</p>
                  <ul className="mt-1 list-disc pl-5 text-xs">
                    {current.warnings.map((warning) => (
                      <li key={warning.code}>{warning.message}</li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="To" htmlFor="to">
                  <input
                    id="to"
                    value={to}
                    onChange={(event) => setTo(event.target.value)}
                    placeholder="client@acme.com, second@acme.com"
                    className="w-full rounded-lg border border-neutral-300 bg-transparent px-3 py-2 text-sm dark:border-neutral-700"
                  />
                </Field>
                <Field label="Cc" htmlFor="cc">
                  <input
                    id="cc"
                    value={cc}
                    onChange={(event) => setCc(event.target.value)}
                    placeholder="Optional"
                    className="w-full rounded-lg border border-neutral-300 bg-transparent px-3 py-2 text-sm dark:border-neutral-700"
                  />
                </Field>
              </div>

              <Field label="Subject" htmlFor="subject">
                <input
                  id="subject"
                  value={current.subject}
                  onChange={(event) => updateCurrent({ subject: event.target.value })}
                  className="w-full rounded-lg border border-neutral-300 bg-transparent px-3 py-2 text-sm dark:border-neutral-700"
                />
              </Field>

              <Field label="Body" htmlFor="body">
                <textarea
                  id="body"
                  value={current.body}
                  onChange={(event) => updateCurrent({ body: event.target.value })}
                  rows={14}
                  className="w-full resize-y rounded-lg border border-neutral-300 bg-transparent px-3 py-2 font-mono text-sm leading-relaxed dark:border-neutral-700"
                />
              </Field>

              <div className="flex flex-wrap items-center gap-2">
                <label htmlFor="refine" className="sr-only">
                  Refinement instruction
                </label>
                <input
                  id="refine"
                  value={refineInstruction}
                  onChange={(event) => setRefineInstruction(event.target.value)}
                  placeholder="Make it shorter, or add the payment link…"
                  className="min-w-64 flex-1 rounded-lg border border-neutral-300 bg-transparent px-3 py-2 text-sm dark:border-neutral-700"
                />
                <button
                  type="button"
                  onClick={refine}
                  disabled={busyNow || !aiConfigured}
                  className="rounded-lg border border-neutral-300 px-3 py-2 text-sm disabled:opacity-50 dark:border-neutral-700"
                >
                  {busy === "refining" ? "Revising…" : "Revise"}
                </button>
                <button
                  type="button"
                  onClick={send}
                  disabled={busyNow}
                  className="rounded-lg bg-neutral-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50 dark:bg-white dark:text-neutral-900"
                >
                  {busy === "sending" ? "Sending…" : "Send"}
                </button>
              </div>

              <p className="text-xs text-neutral-500">
                Sending checks the allowlist, the daily cap and duplicate keys. If
                a rule says no, the message is held as a draft instead of sent.
              </p>
            </div>
          )}
        </section>
      )}

      {sendResult && (
        <section className="rounded-xl border border-neutral-200 p-5 text-sm dark:border-neutral-800">
          <h2 className="font-medium">
            {sendResult.decision === "send"
              ? "Sent"
              : sendResult.decision === "draft"
                ? "Held as a draft"
                : "Blocked"}
          </h2>
          <p className="mt-1 text-neutral-600 dark:text-neutral-400">
            Message {sendResult.messageId.slice(0, 8)}
            {sendResult.gmailMessageId ? " · Gmail accepted it" : ""}
          </p>
          {sendResult.reasons.length > 0 && (
            <ul className="mt-2 list-disc pl-5 text-xs text-neutral-600 dark:text-neutral-400">
              {sendResult.reasons.map((reason) => (
                <li key={reason.code}>
                  <span className="font-mono">{reason.code}</span> — {reason.message}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}

function Field({
  label,
  htmlFor,
  children,
}: {
  label: string;
  htmlFor: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <label htmlFor={htmlFor} className="text-xs font-medium text-neutral-600 dark:text-neutral-400">
        {label}
      </label>
      <div className="mt-1">{children}</div>
    </div>
  );
}
