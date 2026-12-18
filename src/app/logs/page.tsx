import { Suspense } from "react";
import Link from "next/link";
import { connection } from "next/server";
import { getContainer } from "@/lib/container";
import { formatCost, formatTotalCost } from "@/lib/ai/cost";

export const metadata = {
  title: "Logs — Mail Automation",
};

/**
 * The audit trail.
 *
 * Every generation is recorded with the prompt that caused it, the model that
 * wrote it and what it cost, so a sent email can be traced back to the
 * instruction behind it. The body is deliberately not here: it belongs to the
 * message row, and this log is not the place for recipient content.
 */
export default function LogsPage() {
  return (
    <main className="mx-auto w-full max-w-5xl px-6 py-10">
      <Link href="/" className="text-sm text-neutral-500 hover:underline">
        ← Back
      </Link>

      <h1 className="mt-4 text-2xl font-semibold tracking-tight">Logs</h1>
      <p className="mt-1 max-w-2xl text-sm text-neutral-600 dark:text-neutral-400">
        Every draft that was written, what it cost, and whether it was flagged.
      </p>

      <Suspense fallback={<LogsSkeleton />}>
        <Logs />
      </Suspense>
    </main>
  );
}

async function Logs() {
  await connection();
  const { audit } = getContainer();
  const records = await audit.recent(200);

  const totalCost = records.reduce((sum, record) => {
    const cost = record.detail.costMicros;
    return sum + (typeof cost === "number" ? cost : 0);
  }, 0);

  const generations = records.filter((record) =>
    record.action.startsWith("draft."),
  ).length;

  return (
    <div className="mt-8 space-y-6">
      <div className="flex flex-wrap gap-3 text-sm">
        <span className="rounded-full border border-neutral-200 px-3 py-1 text-neutral-600 dark:border-neutral-800 dark:text-neutral-400">
          {records.length} entries
        </span>
        <span className="rounded-full border border-neutral-200 px-3 py-1 text-neutral-600 dark:border-neutral-800 dark:text-neutral-400">
          {generations} generations
        </span>
        <span className="rounded-full border border-neutral-200 px-3 py-1 text-neutral-600 dark:border-neutral-800 dark:text-neutral-400">
          {formatTotalCost(totalCost)} spent
        </span>
      </div>

      {records.length === 0 ? (
        <p className="rounded-xl border border-neutral-200 p-5 text-sm text-neutral-500 dark:border-neutral-800">
          Nothing has happened yet. Generate a draft and it will show up here.
        </p>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-neutral-200 dark:border-neutral-800">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-neutral-200 text-xs uppercase tracking-wide text-neutral-500 dark:border-neutral-800">
              <tr>
                <th className="px-4 py-3 font-medium">When</th>
                <th className="px-4 py-3 font-medium">Action</th>
                <th className="px-4 py-3 font-medium">Prompt</th>
                <th className="px-4 py-3 font-medium">Model</th>
                <th className="px-4 py-3 font-medium">Cost</th>
              </tr>
            </thead>
            <tbody>
              {records.map((record) => (
                <tr
                  key={record.id}
                  className="border-b border-neutral-100 last:border-0 dark:border-neutral-900"
                >
                  <td className="whitespace-nowrap px-4 py-3 text-xs text-neutral-500">
                    {formatDate(record.createdAt)}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3">
                    <span className="font-mono text-xs">{record.action}</span>
                  </td>
                  <td className="max-w-md px-4 py-3 text-xs text-neutral-600 dark:text-neutral-400">
                    {describePrompt(record.detail)}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-xs text-neutral-500">
                    {typeof record.detail.model === "string"
                      ? record.detail.model
                      : "—"}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-xs text-neutral-500">
                    {typeof record.detail.costMicros === "number"
                      ? formatCost(record.detail.costMicros)
                      : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function describePrompt(detail: Record<string, unknown>): string {
  const prompt = detail.prompt;
  if (typeof prompt !== "string" || !prompt.trim()) return "—";

  const warnings = Array.isArray(detail.warnings)
    ? detail.warnings.filter((item): item is string => typeof item === "string")
    : [];

  const suffix = warnings.length > 0 ? ` (${warnings.join(", ")})` : "";
  return `${prompt}${suffix}`;
}

function formatDate(value: Date): string {
  return value.toISOString().replace("T", " ").slice(0, 19);
}

function LogsSkeleton() {
  return (
    <div className="mt-8 space-y-3">
      <div className="h-12 w-full animate-pulse rounded-xl bg-neutral-100 dark:bg-neutral-900" />
      <div className="h-64 w-full animate-pulse rounded-xl bg-neutral-100 dark:bg-neutral-900" />
    </div>
  );
}
