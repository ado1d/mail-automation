"use client";

import { useCallback, useEffect, useState } from "react";
import type { MailStatus } from "@/lib/mail/status";

interface DraftMessage {
  id: string;
  to: string[];
  subject: string;
  body: string;
  status: string;
  source: string;
  reason: string | null;
  gmailDraftId: string | null;
  createdAt: string;
}

/** Policy codes as plain language. Unknown codes fall back to the raw code. */
const REASON_TEXT: Record<string, string> = {
  bulk_send_requires_approval: "This is a bulk send, so it needs a person to say yes.",
  large_send_requires_approval: "This goes to a lot of people, so it needs a person to say yes.",
  document_attachment_requires_approval: "The body mentions an attachment, so it needs a person to say yes.",
  recipient_not_allowlisted: "One of the recipients is not on the allowlist.",
  domain_not_allowlisted: "The recipient domain is not on the allowlist.",
  duplicate_message: "This was already sent, so it is not going out twice.",
  daily_send_cap_reached: "The daily send cap has been reached.",
  per_campaign_run_cap_reached: "This campaign has hit its cap for this run.",
  unsubmitted_confirmation: "The sender asked for confirmation before sending.",
  body_contains_urgent_language: "The body uses urgent language, so it needs a person to say yes.",
  gmail_reconnect_required:
    "Gmail rejected the stored credentials. Reconnect Gmail in Settings, then try again.",
  gmail_api_disabled:
    "The Gmail API is disabled for your Google Cloud project. Enable it in Google Cloud Console, wait a minute, then try again.",
  send_failed: "The send failed. The message stays in the queue for a retry.",
};

function describeReason(reason: string | null): string | null {
  if (!reason) return null;

  const parts = reason
    .split(",")
    .map((code) => code.trim())
    .filter(Boolean);

  if (parts.length === 0) return null;

  return parts.map((code) => REASON_TEXT[code] ?? code).join(" ");
}

/** True when the only thing standing between this draft and a send is the allowlist. */
function isAllowlistBlocked(draft: DraftMessage): boolean {
  return (draft.reason ?? "")
    .split(",")
    .map((code) => code.trim())
    .some(
      (code) => code === "recipient_not_allowlisted" || code === "domain_not_allowlisted",
    );
}

export function Drafts({ status }: { status: MailStatus }) {
  const [drafts, setDrafts] = useState<DraftMessage[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/messages?status=draft&limit=100");
      if (!response.ok) throw new Error("Could not load the review queue.");
      const data = (await response.json()) as { messages: DraftMessage[] };
      setDrafts(data.messages);
      setSelectedId((current) => {
        if (current && data.messages.some((item) => item.id === current)) return current;
        return data.messages[0]?.id ?? null;
      });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not load the review queue.");
    }
  }, []);

  useEffect(() => {
    // The load is asynchronous, so the state it sets is not set during the
    // effect body. That keeps the first render cheap.
    void Promise.resolve().then(load);
  }, [load]);

  const selected = drafts.find((item) => item.id === selectedId) ?? null;

  // Adjusting the editable fields when a different draft is picked is a
  // render-time concern, not an effect: React's own guidance is to compare
  // the previous value and reset during render.
  const [loadedForId, setLoadedForId] = useState<string | null>(null);
  if (selected && selected.id !== loadedForId) {
    setLoadedForId(selected.id);
    setSubject(selected.subject);
    setBody(selected.body);
  }

  async function call<T>(url: string, init?: RequestInit): Promise<T> {
    const response = await fetch(url, {
      ...init,
      headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
    });

    const data = (await response.json().catch(() => null)) as
      | (Record<string, unknown> & { error?: string })
      | null;

    if (!response.ok) {
      throw new Error(data?.error ?? `The request failed (${response.status}).`);
    }

    return data as T;
  }

  async function save() {
    if (!selected) return;
    setBusy("save");
    setError(null);
    setNotice(null);
    try {
      await call(`/api/messages/${selected.id}`, {
        method: "PATCH",
        body: JSON.stringify({ subject, body }),
      });
      setNotice("Saved.");
      await load();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Saving failed.");
    } finally {
      setBusy(null);
    }
  }

  async function approve() {
    if (!selected) return;
    setBusy("approve");
    setError(null);
    setNotice(null);
    try {
      const result = await call<{
        decision: string;
        reasons: Array<{ code: string; message: string }>;
      }>(`/api/messages/${selected.id}/approve`, { method: "POST" });

      if (result.decision === "send") {
        setNotice("Sent.");
        await load();
      } else {
        setError(
          result.reasons.length > 0
            ? result.reasons.map((reason) => reason.message).join(" ")
            : "Still held. The policy rules did not clear.",
        );
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Approving failed.");
    } finally {
      setBusy(null);
    }
  }

  async function discard() {
    if (!selected) return;
    setBusy("discard");
    setError(null);
    setNotice(null);
    try {
      await call(`/api/messages/${selected.id}/discard`, { method: "POST" });
      setNotice("Discarded.");
      await load();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Discarding failed.");
    } finally {
      setBusy(null);
    }
  }

  async function push() {
    if (!selected) return;
    setBusy("push");
    setError(null);
    setNotice(null);
    try {
      await call(`/api/messages/${selected.id}/push`, { method: "POST" });
      setNotice("Copied to your Gmail drafts. Open Gmail to send it from your phone.");
      await load();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Pushing to Gmail failed.");
    } finally {
      setBusy(null);
    }
  }

  /**
   * Adds the given recipients to the allowlist as exact addresses, then reloads
   * the queue. Approving still re-runs the policy, so this only removes the one
   * reason that was blocking; every other rule keeps applying.
   */
  async function allow(addresses: string[]) {
    const unique = [
      ...new Set(
        addresses.map((address) => address.trim().toLowerCase()).filter(Boolean),
      ),
    ];
    if (unique.length === 0) return;

    setBusy("allow");
    setError(null);
    setNotice(null);
    try {
      await call("/api/allowlist", {
        method: "POST",
        body: JSON.stringify({ patterns: unique, mode: "exact" }),
      });
      setNotice(
        unique.length === 1
          ? `Allowed ${unique[0]}. Approve again to send it.`
          : `Allowed ${unique.length} recipients. Approve a message again to send it.`,
      );
      await load();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Allowing the recipients failed.");
    } finally {
      setBusy(null);
    }
  }

  const blockedRecipients = [
    ...new Set(drafts.filter(isAllowlistBlocked).flatMap((draft) => draft.to)),
  ];

  const busyNow = busy !== null;

  return (
    <div className="mt-8 space-y-6">
      {!status.connected && (
        <p className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-100">
          {status.needsReconnect
            ? "Gmail needs a fresh connection. Reconnect it in Settings before you approve and send."
            : (status.error ??
                "Gmail is not connected. Connect it in Settings before you approve and send.")}
        </p>
      )}

      <div className="grid gap-6 lg:grid-cols-[320px_1fr]">
        <section className="rounded-xl border border-neutral-200 p-5 dark:border-neutral-800">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-medium">Waiting for you</h2>
            <button
              type="button"
              onClick={() => void load()}
              className="text-xs text-neutral-500 hover:underline"
            >
              Refresh
            </button>
          </div>

          {blockedRecipients.length > 0 && (
            <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-100">
              <p>
                {blockedRecipients.length} recipient
                {blockedRecipients.length === 1 ? " is" : "s are"} not on the
                allowlist, so approving them cannot send.
              </p>
              <button
                type="button"
                onClick={() => void allow(blockedRecipients)}
                disabled={busyNow}
                className="mt-2 rounded-lg bg-amber-900 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50 dark:bg-amber-200 dark:text-amber-950"
              >
                {busy === "allow"
                  ? "Allowing…"
                  : `Allow all ${blockedRecipients.length} recipients`}
              </button>
            </div>
          )}

          {drafts.length === 0 ? (
            <p className="mt-3 text-sm text-neutral-500">
              Nothing is waiting. Messages that a policy rule holds land here.
            </p>
          ) : (
            <ul className="mt-3 space-y-2">
              {drafts.map((draft) => (
                <li key={draft.id}>
                  <button
                    type="button"
                    onClick={() => setSelectedId(draft.id)}
                    className={
                      draft.id === selectedId
                        ? "w-full rounded-lg border border-neutral-900 bg-neutral-50 p-3 text-left text-sm dark:border-neutral-400 dark:bg-neutral-900"
                        : "w-full rounded-lg border border-neutral-200 p-3 text-left text-sm hover:bg-neutral-50 dark:border-neutral-800 dark:hover:bg-neutral-900"
                    }
                  >
                    <span className="block truncate font-medium">
                      {draft.subject || "(no subject)"}
                    </span>
                    <span className="mt-0.5 block truncate text-xs text-neutral-500">
                      {draft.to.join(", ") || "no recipient"}
                    </span>
                    {describeReason(draft.reason) && (
                      <span className="mt-1 block text-xs text-amber-700 dark:text-amber-300">
                        {describeReason(draft.reason)}
                      </span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="rounded-xl border border-neutral-200 p-5 dark:border-neutral-800">
          {!selected ? (
            <p className="text-sm text-neutral-500">
              Pick a message on the left to read it.
            </p>
          ) : (
            <div className="space-y-3">
              <div>
                <p className="text-xs font-medium text-neutral-600 dark:text-neutral-400">
                  To
                </p>
                <p className="mt-1 text-sm">{selected.to.join(", ")}</p>
                {isAllowlistBlocked(selected) && (
                  <div className="mt-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-100">
                    <p>
                      This recipient is not on the allowlist. Add them here, then
                      approve again.
                    </p>
                    <button
                      type="button"
                      onClick={() => void allow(selected.to)}
                      disabled={busyNow}
                      className="mt-2 rounded-lg bg-amber-900 px-3 py-1.5 font-medium text-white disabled:opacity-50 dark:bg-amber-200 dark:text-amber-950"
                    >
                      {busy === "allow" ? "Allowing…" : "Allow these recipients"}
                    </button>
                  </div>
                )}
              </div>

              <div>
                <label
                  htmlFor="draft-subject"
                  className="text-xs font-medium text-neutral-600 dark:text-neutral-400"
                >
                  Subject
                </label>
                <input
                  id="draft-subject"
                  value={subject}
                  onChange={(event) => setSubject(event.target.value)}
                  className="mt-1 w-full rounded-lg border border-neutral-300 bg-transparent px-3 py-2 text-sm dark:border-neutral-700"
                />
              </div>

              <div>
                <label
                  htmlFor="draft-body"
                  className="text-xs font-medium text-neutral-600 dark:text-neutral-400"
                >
                  Body
                </label>
                <textarea
                  id="draft-body"
                  value={body}
                  onChange={(event) => setBody(event.target.value)}
                  rows={16}
                  className="mt-1 w-full resize-y rounded-lg border border-neutral-300 bg-transparent px-3 py-2 font-mono text-sm leading-relaxed dark:border-neutral-700"
                />
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={save}
                  disabled={busyNow}
                  className="rounded-lg border border-neutral-300 px-3 py-2 text-sm disabled:opacity-50 dark:border-neutral-700"
                >
                  {busy === "save" ? "Saving…" : "Save"}
                </button>
                <button
                  type="button"
                  onClick={approve}
                  disabled={busyNow}
                  className="rounded-lg bg-neutral-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50 dark:bg-white dark:text-neutral-900"
                >
                  {busy === "approve" ? "Approving…" : "Approve and send"}
                </button>
                <button
                  type="button"
                  onClick={push}
                  disabled={busyNow || !status.connected}
                  className="rounded-lg border border-neutral-300 px-3 py-2 text-sm disabled:opacity-50 dark:border-neutral-700"
                >
                  {busy === "push" ? "Pushing…" : "Push to Gmail"}
                </button>
                <button
                  type="button"
                  onClick={discard}
                  disabled={busyNow}
                  className="rounded-lg px-3 py-2 text-sm text-red-700 hover:bg-red-50 disabled:opacity-50 dark:text-red-400 dark:hover:bg-red-950"
                >
                  {busy === "discard" ? "Discarding…" : "Discard"}
                </button>
              </div>

              <p className="text-xs text-neutral-500">
                Approving re-runs the policy checks with confirmation granted. If a
                rule still says no, the message stays here with the reason.
              </p>
            </div>
          )}
        </section>
      </div>

      <div aria-live="polite" className="space-y-2">
        {error && (
          <p className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-900 dark:border-red-900 dark:bg-red-950 dark:text-red-100">
            {error}
          </p>
        )}
        {notice && !error && (
          <p className="rounded-lg border border-neutral-200 p-3 text-sm text-neutral-700 dark:border-neutral-800 dark:text-neutral-300">
            {notice}
          </p>
        )}
      </div>
    </div>
  );
}
