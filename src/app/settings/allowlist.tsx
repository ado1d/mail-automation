"use client";

import { useCallback, useEffect, useState } from "react";

interface AllowRule {
  id: number;
  pattern: string;
  mode: "exact" | "domain";
  active: boolean;
}

/**
 * The allowlist is the one gate that decides which addresses may ever receive
 * mail. It is deliberately boring: one address, or one whole domain, added on
 * purpose. Nothing here is inferred from a document or a model suggestion.
 */
export function Allowlist() {
  const [rules, setRules] = useState<AllowRule[]>([]);
  const [pattern, setPattern] = useState("");
  const [mode, setMode] = useState<"exact" | "domain">("exact");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/allowlist");
      if (!response.ok) throw new Error("Could not load the allowlist.");
      const data = (await response.json()) as { rules: AllowRule[] };
      setRules(data.rules);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not load the allowlist.");
    }
  }, []);

  useEffect(() => {
    void Promise.resolve().then(load);
  }, [load]);

  async function add(event: React.FormEvent) {
    event.preventDefault();
    if (!pattern.trim()) return;

    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch("/api/allowlist", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ pattern: pattern.trim(), mode }),
      });
      const data = (await response.json().catch(() => null)) as
        | { error?: string }
        | null;

      if (!response.ok) {
        throw new Error(data?.error ?? "Could not add the rule.");
      }

      setPattern("");
      setNotice("Added. Approving that message will send it now.");
      await load();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not add the rule.");
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: number) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(`/api/allowlist?id=${id}`, { method: "DELETE" });
      if (!response.ok) throw new Error("Could not remove the rule.");
      setNotice("Removed. That address can no longer receive mail.");
      await load();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not remove the rule.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mt-8 rounded-xl border border-neutral-200 p-6 dark:border-neutral-800">
      <h2 className="font-medium">Allowlist</h2>
      <p className="mt-1 text-sm text-neutral-500">
        Only these addresses can receive mail. Approving a draft does not bypass
        this list — add the recipient here first.
      </p>

      <form onSubmit={add} className="mt-4 flex flex-wrap items-end gap-2">
        <div className="min-w-56 flex-1">
          <label
            htmlFor="allow-pattern"
            className="text-xs font-medium text-neutral-600 dark:text-neutral-400"
          >
            Address or domain
          </label>
          <input
            id="allow-pattern"
            value={pattern}
            onChange={(event) => setPattern(event.target.value)}
            placeholder={mode === "exact" ? "client@acme.com" : "acme.com"}
            className="mt-1 w-full rounded-lg border border-neutral-300 bg-transparent px-3 py-2 text-sm dark:border-neutral-700"
          />
        </div>

        <div>
          <label
            htmlFor="allow-mode"
            className="text-xs font-medium text-neutral-600 dark:text-neutral-400"
          >
            Covers
          </label>
          <select
            id="allow-mode"
            value={mode}
            onChange={(event) => setMode(event.target.value as "exact" | "domain")}
            className="mt-1 rounded-lg border border-neutral-300 bg-transparent px-3 py-2 text-sm dark:border-neutral-700"
          >
            <option value="exact">One address</option>
            <option value="domain">Whole domain</option>
          </select>
        </div>

        <button
          type="submit"
          disabled={busy || !pattern.trim()}
          className="rounded-lg bg-neutral-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50 dark:bg-white dark:text-neutral-900"
        >
          {busy ? "Adding…" : "Add"}
        </button>
      </form>

      {rules.length === 0 ? (
        <p className="mt-4 text-sm text-neutral-500">
          The allowlist is empty, so every send is blocked. Add the first
          address above.
        </p>
      ) : (
        <ul className="mt-4 divide-y divide-neutral-200 dark:divide-neutral-800">
          {rules.map((rule) => (
            <li key={rule.id} className="flex items-center justify-between gap-3 py-2">
              <span className="min-w-0">
                <span className="block truncate font-mono text-sm">{rule.pattern}</span>
                <span className="text-xs text-neutral-500">
                  {rule.mode === "domain" ? "whole domain" : "one address"}
                </span>
              </span>
              <button
                type="button"
                onClick={() => void remove(rule.id)}
                disabled={busy}
                className="rounded-lg px-3 py-1.5 text-sm text-red-700 hover:bg-red-50 disabled:opacity-50 dark:text-red-400 dark:hover:bg-red-950"
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}

      <div aria-live="polite" className="mt-3 space-y-2">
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
    </section>
  );
}
