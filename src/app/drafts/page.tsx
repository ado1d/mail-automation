import { Suspense } from "react";
import Link from "next/link";
import { connection } from "next/server";
import { getContainer } from "@/lib/container";
import { Drafts } from "./drafts";

export const metadata = {
  title: "Review — Mail Automation",
};

export default function DraftsPage() {
  return (
    <main className="mx-auto w-full max-w-6xl px-6 py-10">
      <Link href="/" className="text-sm text-neutral-500 hover:underline">
        ← Back
      </Link>

      <h1 className="mt-4 text-2xl font-semibold tracking-tight">Review queue</h1>
      <p className="mt-1 max-w-2xl text-sm text-neutral-600 dark:text-neutral-400">
        Messages a policy rule held back. Edit one, approve it to send, push it
        to your Gmail drafts to send from your phone, or throw it away.
      </p>

      <Suspense fallback={<DraftsSkeleton />}>
        <DraftsData />
      </Suspense>
    </main>
  );
}

async function DraftsData() {
  await connection();
  const { accounts } = getContainer();
  const connected = accounts
    .list()
    .some((account) => account.status === "connected");

  return <Drafts connected={connected} />;
}

function DraftsSkeleton() {
  return (
    <div className="mt-8 space-y-3">
      <div className="h-64 w-full animate-pulse rounded-xl bg-neutral-100 dark:bg-neutral-900" />
    </div>
  );
}
