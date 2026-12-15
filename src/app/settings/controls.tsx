"use client";

import { useState } from "react";

export interface WatchOutcomeView {
  scanned: number;
  autoSent: number;
  held: number;
  skipped: Array<{ threadId: string; reason: string }>;
}

/**
 * The auto-reply controls.
 *
 * Turning the switch on is not by itself a way to send mail to strangers:
 * a reply still needs an allowlisted sender, a confident classification and
 * a thread that has not already had its two automatic replies.
 */
export function AutoReplyControls({
  enabled,
  minConfidence,
  connected,
}: {
  enabled: boolean;
  minConfidence: number;
  connected: boolean;
}) {
  const [on, setOn] = useState(enabled);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<WatchOutcomeView | null>(null);

  async function toggle() {
    setBusy(true);
    setError(null);
    setNotice(null);

    try {
      const next = !on;
      const response = await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ autoReplyEnabled: next }),
      });

      if (!response.ok) throw new Error("Could not save the setting.");
      const data = (await response.json()) as {
        settings: { autoReplyEnabled: boolean };
      };
      setOn(data.settings.autoReplyEnabled);
      setNotice(
        data.settings.autoReplyEnabled
          ? "Auto-reply is on. Replies still need an allowlisted sender."
          : "Auto-reply is off.",
      );
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "Could not save the setting.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function runPass() {
    setBusy(true);
    setError(null);
    setNotice(null);

    try {
      const response = await fetch("/api/autoreply/watch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ maxResults: 25 }),
      });

      if (!response.ok) throw new Error("Could not run the watcher.");
      const data = (await response.json()) as WatchOutcomeView;
      setOutcome(data);
      setNotice(
        `Scanned ${data.scanned}. Sent ${data.autoSent}. Held ${data.held}.`,
      );
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "Could not run the watcher.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mt-8 rounded-xl border border-neutral-200 p-6 dark:border-neutral-800">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="font-medium">Auto-reply</h2>
          <p className="mt-1 text-sm text-neutral-500">
            Answers simple questions from people on your allowlist. Anything
            uncertain is held for you to review.
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-label="Auto-reply"
          disabled={busy}
          onClick={toggle}
          className={
            on
              ? "relative h-6 w-11 shrink-0 rounded-full bg-emerald-500 transition-colors disabled:opacity-50"
              : "relative h-6 w-11 shrink-0 rounded-full bg-neutral-300 transition-colors disabled:opacity-50 dark:bg-neutral-700"
          }
        >
          <span
            className={
              on
                ? "absolute top-0.5 left-5 h-5 w-5 rounded-full bg-white transition-all"
                : "absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-white transition-all"
            }
          />
        </button>
      </div>

      <dl className="mt-4 grid gap-2 text-sm sm:grid-cols-2">
        <div className="flex justify-between gap-4 border-t border-neutral-200 pt-2 dark:border-neutral-800">
          <dt className="text-neutral-500">Confidence needed</dt>
          <dd className="font-medium">{minConfidence.toFixed(2)}</dd>
        </div>
        <div className="flex justify-between gap-4 border-t border-neutral-200 pt-2 dark:border-neutral-800">
          <dt className="text-neutral-500">Replies per thread</dt>
          <dd className="font-medium">2</dd>
        </div>
      </dl>

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={runPass}
          disabled={busy || !connected}
          className="inline-flex rounded-lg border border-neutral-300 px-4 py-2 text-sm font-medium hover:bg-neutral-50 disabled:opacity-50 dark:border-neutral-700 dark:hover:bg-neutral-900"
        >
          Run one pass now
        </button>
        {!connected && (
          <span className="text-xs text-neutral-500">Connect Gmail first.</span>
        )}
      </div>

      {notice && (
        <p className="mt-3 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">
          {notice}
        </p>
      )}

      {error && (
        <p className="mt-3 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-900 dark:border-red-900 dark:bg-red-950 dark:text-red-200">
          {error}
        </p>
      )}

      {outcome && outcome.skipped.length > 0 && (
        <details className="mt-3 text-sm">
          <summary className="cursor-pointer text-neutral-500">
            {outcome.skipped.length} thread
            {outcome.skipped.length === 1 ? "" : "s"} left alone
          </summary>
          <ul className="mt-2 space-y-1">
            {outcome.skipped.map((item) => (
              <li
                key={item.threadId || item.reason}
                className="text-neutral-600 dark:text-neutral-400"
              >
                <span className="font-mono text-xs">{item.threadId || "-"}</span>{" "}
                {item.reason}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
