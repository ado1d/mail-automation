import { Suspense } from "react";
import Link from "next/link";
import { connection } from "next/server";
import { getContainer } from "@/lib/container";
import { Allowlist } from "./allowlist";
import { AutoReply } from "./autoreply";

const ERROR_MESSAGES: Record<string, string> = {
  state_mismatch: "The sign-in attempt expired or came from another tab. Try again.",
  missing_code: "Google did not return an authorisation code.",
  access_denied: "You declined the Gmail permissions.",
  connect_failed:
    "Could not finish connecting Gmail. Check the terminal for the exact reason.",
  google_not_configured:
    "Google OAuth credentials are missing. Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to .env.local, then restart the server.",
};

type SearchParams = Promise<{ connected?: string; error?: string }>;

export default function SettingsPage({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  return (
    <main className="mx-auto w-full max-w-3xl px-6 py-12">
      <Link href="/" className="text-sm text-neutral-500 hover:underline">
        ← Back
      </Link>

      <h1 className="mt-4 text-2xl font-semibold tracking-tight">Settings</h1>
      <p className="mt-1 text-sm text-neutral-500">
        Connect the Gmail account this assistant sends from.
      </p>

      <Suspense fallback={null}>
        <Banners searchParams={searchParams} />
      </Suspense>

      <Suspense fallback={<AccountsSkeleton />}>
        <Accounts />
      </Suspense>

      <Allowlist />

      <Suspense fallback={null}>
        <AutoReply />
      </Suspense>
    </main>
  );
}

async function Banners({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;

  if (params.connected) {
    return (
      <p className="mt-6 rounded-lg border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">
        Gmail connected. Nothing can send until you add recipients to the
        allowlist.
      </p>
    );
  }

  if (params.error) {
    return (
      <p className="mt-6 rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-900 dark:border-red-900 dark:bg-red-950 dark:text-red-200">
        {ERROR_MESSAGES[params.error] ?? "Something went wrong connecting Gmail."}
      </p>
    );
  }

  return null;
}

function AccountsSkeleton() {
  return (
    <div className="mt-8 h-28 animate-pulse rounded-xl border border-neutral-200 bg-neutral-100 dark:border-neutral-800 dark:bg-neutral-900" />
  );
}

/**
 * Reads SQLite through a synchronous driver, so `connection()` must run first —
 * otherwise Next would bake the build-time account list into the page.
 */
async function Accounts() {
  await connection();
  const { accounts, config } = getContainer();
  const connected = await accounts.list();

  if (!config.google.configured) {
    return (
      <section className="mt-8 rounded-xl border border-amber-300 bg-amber-50 p-6 dark:border-amber-800 dark:bg-amber-950">
        <h2 className="font-medium text-amber-900 dark:text-amber-100">
          Google credentials not configured
        </h2>
        <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm text-amber-900 dark:text-amber-200">
          <li>
            Open{" "}
            <a
              href="https://console.cloud.google.com/apis/credentials"
              className="underline"
              target="_blank"
              rel="noreferrer"
            >
              Google Cloud Console → Credentials
            </a>
            .
          </li>
          <li>
            Create an OAuth client of type <strong>Web application</strong> with
            redirect URI{" "}
            <code className="rounded bg-amber-100 px-1 py-0.5 dark:bg-amber-900">
              {config.google.redirectUri}
            </code>
            .
          </li>
          <li>
            Paste <code>GOOGLE_CLIENT_ID</code> and <code>GOOGLE_CLIENT_SECRET</code>{" "}
            into <code>.env.local</code> and restart the dev server.
          </li>
        </ol>
      </section>
    );
  }

  if (connected.length === 0) {
    return (
      <section className="mt-8 rounded-xl border border-neutral-200 p-6 dark:border-neutral-800">
        <h2 className="font-medium">No account connected</h2>
        <p className="mt-1 text-sm text-neutral-500">
          You will be asked to grant send, read and modify access to Gmail.
        </p>
        <a
          href="/api/auth/google"
          className="mt-4 inline-flex rounded-lg bg-neutral-900 px-4 py-2 text-sm font-medium text-white hover:bg-neutral-700 dark:bg-white dark:text-neutral-900 dark:hover:bg-neutral-200"
        >
          Connect Gmail
        </a>
      </section>
    );
  }

  return (
    <section className="mt-8 space-y-3">
      {connected.map((account) => (
        <div
          key={account.id}
          className="flex items-center justify-between rounded-xl border border-neutral-200 p-4 dark:border-neutral-800"
        >
          <div>
            <p className="font-medium">{account.email}</p>
            <p className="text-xs text-neutral-500">
              {account.scopes.length} scopes · {account.status}
            </p>
          </div>
          <span
            className={
              account.status === "connected"
                ? "rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-medium text-emerald-800 dark:bg-emerald-900 dark:text-emerald-200"
                : "rounded-full bg-neutral-200 px-2.5 py-1 text-xs font-medium dark:bg-neutral-800"
            }
          >
            {account.status}
          </span>
        </div>
      ))}

      <a
        href="/api/auth/google"
        className="inline-flex rounded-lg border border-neutral-300 px-4 py-2 text-sm font-medium hover:bg-neutral-50 dark:border-neutral-700 dark:hover:bg-neutral-900"
      >
        Reconnect or add another account
      </a>
    </section>
  );
}
