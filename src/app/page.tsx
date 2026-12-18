import { Suspense } from "react";
import Link from "next/link";
import { connection } from "next/server";
import { getContainer } from "@/lib/container";

export default function Home() {
  return (
    <main className="mx-auto w-full max-w-3xl px-6 py-16">
      <p className="text-xs font-medium uppercase tracking-widest text-neutral-500">
        Mail Automation
      </p>
      <h1 className="mt-2 text-4xl font-semibold tracking-tight">
        Your inbox, on autopilot
      </h1>
      <p className="mt-3 max-w-xl text-neutral-600 dark:text-neutral-400">
        Describe the email you want. The assistant writes it, checks it against
        your allowlist and daily limits, then sends — or waits for your approval.
      </p>

      <Suspense fallback={<StatusSkeleton />}>
        <Status />
      </Suspense>

      <div className="mt-10 grid gap-3 sm:grid-cols-2">
        <Link
          href="/settings"
          className="rounded-xl border border-neutral-200 p-5 transition-colors hover:bg-neutral-50 dark:border-neutral-800 dark:hover:bg-neutral-900"
        >
          <h2 className="font-medium">Settings</h2>
          <p className="mt-1 text-sm text-neutral-500">
            Connect Gmail, review limits, flip the kill switch.
          </p>
        </Link>
        <Link
          href="/compose"
          className="rounded-xl border border-neutral-200 p-5 transition-colors hover:bg-neutral-50 dark:border-neutral-800 dark:hover:bg-neutral-900"
        >
          <h2 className="font-medium">Composer</h2>
          <p className="mt-1 text-sm text-neutral-500">
            Describe the email, pick a version, edit it, send it.
          </p>
        </Link>
        <Link
          href="/drafts"
          className="rounded-xl border border-neutral-200 p-5 transition-colors hover:bg-neutral-50 dark:border-neutral-800 dark:hover:bg-neutral-900"
        >
          <h2 className="font-medium">Review queue</h2>
          <p className="mt-1 text-sm text-neutral-500">
            Messages held by a policy rule, waiting for your approval.
          </p>
        </Link>
        <Link
          href="/logs"
          className="rounded-xl border border-neutral-200 p-5 transition-colors hover:bg-neutral-50 dark:border-neutral-800 dark:hover:bg-neutral-900"
        >
          <h2 className="font-medium">Logs</h2>
          <p className="mt-1 text-sm text-neutral-500">
            Every draft that was written, what it cost, what it flagged.
          </p>
        </Link>
        <Link
          href="/documents"
          className="rounded-xl border border-neutral-200 p-5 transition-colors hover:bg-neutral-50 dark:border-neutral-800 dark:hover:bg-neutral-900"
        >
          <h2 className="font-medium">Bulk send</h2>
          <p className="mt-1 text-sm text-neutral-500">
            Turn a PDF or a spreadsheet into one email per person.
          </p>
        </Link>
        <Link
          href="/campaigns"
          className="rounded-xl border border-neutral-200 p-5 transition-colors hover:bg-neutral-50 dark:border-neutral-800 dark:hover:bg-neutral-900"
        >
          <h2 className="font-medium">Campaigns</h2>
          <p className="mt-1 text-sm text-neutral-500">
            Drip sequences: enrol people and let the scheduler send each step.
          </p>
        </Link>
      </div>
    </main>
  );
}

function StatusSkeleton() {
  return <div className="mt-8 h-16 w-full max-w-md animate-pulse rounded-xl bg-neutral-100 dark:bg-neutral-900" />;
}

async function Status() {
  await connection();
  const { accounts, config } = getContainer();
  const connected = await accounts.list();
  const active = connected.filter((account) => account.status === "connected");

  return (
    <div className="mt-8 flex flex-wrap items-center gap-3 text-sm">
      <span
        className={
          active.length > 0
            ? "rounded-full bg-emerald-100 px-3 py-1 font-medium text-emerald-900 dark:bg-emerald-900 dark:text-emerald-100"
            : "rounded-full bg-amber-100 px-3 py-1 font-medium text-amber-900 dark:bg-amber-900 dark:text-amber-100"
        }
      >
        {active.length > 0 ? `Gmail: ${active[0].email}` : "Gmail not connected"}
      </span>
      <span className="rounded-full border border-neutral-200 px-3 py-1 text-neutral-600 dark:border-neutral-800 dark:text-neutral-400">
        {config.killSwitch ? "Kill switch ON" : `Cap ${config.limits.dailyEmails}/day`}
      </span>
    </div>
  );
}
