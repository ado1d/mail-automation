import { Suspense } from "react";
import Link from "next/link";
import { connection } from "next/server";
import { getContainer } from "@/lib/container";
import { Documents } from "./documents";

export const metadata = {
  title: "Documents — Mail Automation",
};

export default function DocumentsPage() {
  return (
    <main className="mx-auto w-full max-w-6xl px-6 py-10">
      <Link href="/" className="text-sm text-neutral-500 hover:underline">
        ← Back
      </Link>

      <h1 className="mt-4 text-2xl font-semibold tracking-tight">
        Document → bulk send
      </h1>
      <p className="mt-1 max-w-2xl text-sm text-neutral-600 dark:text-neutral-400">
        Upload a PDF, a Word document or a text file. The assistant reads it,
        works out who it is for, and drafts one email per person. You confirm
        the list before anything is sent.
      </p>

      <Suspense fallback={<DocumentsSkeleton />}>
        <DocumentsData />
      </Suspense>
    </main>
  );
}

async function DocumentsData() {
  await connection();
  const accounts = await getContainer().accounts.list();
  const connected = accounts.some(
    (account) => account.status === "connected",
  );

  return <Documents connected={connected} />;
}

function DocumentsSkeleton() {
  return (
    <div className="mt-8 space-y-3">
      <div className="h-64 w-full animate-pulse rounded-xl bg-neutral-100 dark:bg-neutral-900" />
    </div>
  );
}
