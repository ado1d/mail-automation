import { Suspense } from "react";
import Link from "next/link";
import { connection } from "next/server";
import { getContainer, getMailProvider } from "@/lib/container";
import { Composer } from "./composer";

export const metadata = {
  title: "Composer — Mail Automation",
};

export default function ComposePage() {
  return (
    <main className="mx-auto w-full max-w-5xl px-6 py-10">
      <Link href="/" className="text-sm text-neutral-500 hover:underline">
        ← Back
      </Link>

      <h1 className="mt-4 text-2xl font-semibold tracking-tight">Composer</h1>
      <p className="mt-1 max-w-2xl text-sm text-neutral-600 dark:text-neutral-400">
        Describe what you want to say. The assistant writes up to three versions,
        you edit the one you like, then send. Limits and the allowlist are checked
        at send time, and anything that needs approval is held as a draft.
      </p>

      <Suspense fallback={<ComposerSkeleton />}>
        <ComposerData />
      </Suspense>
    </main>
  );
}

async function ComposerData() {
  await connection();
  const { config, savedPrompts, contacts } = getContainer();

  // Threads come from Gmail, so a missing connection must not break the page.
  let threads: Array<{
    id: string;
    subject: string;
    snippet: string;
    messageCount: number;
    lastDate: string;
  }> = [];

  try {
    const provider = await getMailProvider(getContainer());
    const messages = await provider.listMessages({ maxResults: 40 });

    const byThread = new Map<
      string,
      {
        id: string;
        subject: string;
        snippet: string;
        messageCount: number;
        lastDate: string;
      }
    >();

    for (const message of messages) {
      if (!message.threadId) continue;
      const existing = byThread.get(message.threadId);
      if (!existing) {
        byThread.set(message.threadId, {
          id: message.threadId,
          subject: message.subject,
          snippet: message.snippet,
          messageCount: 1,
          lastDate: message.date,
        });
        continue;
      }
      existing.messageCount += 1;
      if (message.date > existing.lastDate) {
        existing.lastDate = message.date;
        existing.snippet = message.snippet;
      }
    }

    threads = [...byThread.values()].sort((a, b) =>
      b.lastDate.localeCompare(a.lastDate),
    );
  } catch {
    threads = [];
  }

  return (
    <Composer
      aiConfigured={config.ai.configured}
      maxVariations={3}
      templates={(await savedPrompts.list()).map((prompt) => ({
        id: prompt.id,
        name: prompt.name,
        promptText: prompt.promptText,
        defaults: prompt.defaults,
      }))}
      contacts={(await contacts.list()).map((contact) => ({
        id: contact.id,
        email: contact.email,
        name: contact.name,
        allowlisted: contact.allowlisted,
        notes: contact.notes,
      }))}
      threads={threads}
    />
  );
}

function ComposerSkeleton() {
  return (
    <div className="mt-8 space-y-3">
      <div className="h-32 w-full animate-pulse rounded-xl bg-neutral-100 dark:bg-neutral-900" />
      <div className="h-24 w-full animate-pulse rounded-xl bg-neutral-100 dark:bg-neutral-900" />
    </div>
  );
}
