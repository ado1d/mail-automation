import { Suspense } from "react";
import Link from "next/link";
import { connection } from "next/server";
import { getContainer } from "@/lib/container";
import { Campaigns } from "./campaigns";

export const metadata = {
  title: "Campaigns — Mail Automation",
};

export default function CampaignsPage() {
  return (
    <main className="mx-auto w-full max-w-6xl px-6 py-10">
      <Link href="/" className="text-sm text-neutral-500 hover:underline">
        ← Back
      </Link>

      <h1 className="mt-4 text-2xl font-semibold tracking-tight">Campaigns</h1>
      <p className="mt-1 max-w-2xl text-sm text-neutral-600 dark:text-neutral-400">
        Drip sequences. Each contact is enrolled, gets the first step, and is
        moved on to the next one when its delay has passed. The scheduler sends
        what is due; you can also push a step out by hand.
      </p>

      <Suspense fallback={<CampaignsSkeleton />}>
        <CampaignsData />
      </Suspense>
    </main>
  );
}

async function CampaignsData() {
  await connection();
  const container = getContainer();
  const accounts = await container.accounts.list();
  const connected = accounts.some((account) => account.status === "connected");

  const campaigns = await container.campaigns.list();
  const detail = await Promise.all(
    campaigns.map(async (campaign) => ({
      ...campaign,
      steps: await container.campaigns.steps(campaign.id),
      enrollments: await container.campaigns.enrollments(campaign.id),
    })),
  );

  return <Campaigns campaigns={detail} connected={connected} />;
}

function CampaignsSkeleton() {
  return (
    <div className="mt-8 space-y-3">
      <div className="h-64 w-full animate-pulse rounded-xl bg-neutral-100 dark:bg-neutral-900" />
    </div>
  );
}
