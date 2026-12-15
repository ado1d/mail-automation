"use client";

import { useState } from "react";

interface CampaignStep {
  id: string;
  campaignId: string;
  stepNo: number;
  delayHours: number;
  template: string;
}

interface Enrollment {
  id: string;
  campaignId: string;
  contactId: string;
  /** A date, serialised across the server/client boundary. */
  nextRunAt: Date | string;
  state: "active" | "completed" | "unsubscribed";
}

interface Campaign {
  id: string;
  name: string;
  status: string;
  scheduleCron: string | null;
  steps: CampaignStep[];
  enrollments: Enrollment[];
}

interface DraftStep {
  template: string;
  delayHours: number;
}

/**
 * The campaigns screen.
 *
 * Campaigns are created here, contacts are enrolled in them, and a step can be
 * pushed out by hand. The scheduler does the same work on a timer; this is
 * the operator's view of it.
 */
export function Campaigns({
  campaigns,
  connected,
}: {
  campaigns: Campaign[];
  connected: boolean;
}) {
  const [name, setName] = useState("");
  const [steps, setSteps] = useState<DraftStep[]>([
    { template: "", delayHours: 0 },
  ]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function createCampaign() {
    const template = steps[0]?.template?.trim() ?? "";
    if (!name.trim() || !template) {
      setError("A campaign needs a name and at least one step.");
      return;
    }

    setBusy(true);
    setError(null);
    setNotice(null);

    try {
      const response = await fetch("/api/campaigns", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: crypto.randomUUID(),
          name: name.trim(),
          steps: steps
            .filter((step) => step.template.trim())
            .map((step, index) => ({
              id: crypto.randomUUID(),
              stepNo: index + 1,
              delayHours: step.delayHours,
              template: step.template.trim(),
            })),
        }),
      });

      const data = (await response.json()) as {
        campaignId?: string;
        error?: string;
      };

      if (!response.ok) {
        throw new Error(data.error ?? "Could not create the campaign.");
      }

      setName("");
      setSteps([{ template: "", delayHours: 0 }]);
      setNotice("Campaign created.");
      window.location.reload();
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "Could not create the campaign.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function enrol(campaignId: string, contactId: string) {
    if (!contactId.trim()) {
      setError("Who is this for? Give a contact id.");
      return;
    }

    setBusy(true);
    setError(null);
    setNotice(null);

    try {
      const response = await fetch("/api/campaigns/enroll", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: crypto.randomUUID(),
          campaignId,
          contactId: contactId.trim(),
        }),
      });

      const data = (await response.json()) as {
        enrollmentId?: string;
        error?: string;
      };

      if (!response.ok) {
        throw new Error(data.error ?? "Could not enrol the contact.");
      }

      setNotice("Contact enrolled.");
      window.location.reload();
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "Could not enrol the contact.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function runNow(campaignId: string, contactId: string) {
    setBusy(true);
    setError(null);
    setNotice(null);

    try {
      const response = await fetch("/api/campaigns/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ campaignId, contactId }),
      });

      const data = (await response.json()) as {
        outcome?: { sent: number; held: number; skipped: number; failed: number };
        error?: string;
      };

      if (!response.ok || !data.outcome) {
        throw new Error(data.error ?? "Could not send the step.");
      }

      const { sent, held, skipped } = data.outcome;
      setNotice(
        `Step finished. Sent ${sent}, held ${held}, skipped ${skipped}.`,
      );
      window.location.reload();
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "Could not send the step.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mt-8 space-y-8">
      <div className="rounded-xl border border-neutral-200 p-6 dark:border-neutral-800">
        <h2 className="font-medium">New campaign</h2>
        <p className="mt-1 text-sm text-neutral-500">
          Each step is one email. The delay is how long to wait before the next
          one, in hours.
        </p>

        <label className="mt-4 block">
          <span className="text-sm font-medium">Name</span>
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="e.g. October newsletter"
            className="mt-1 w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-900"
          />
        </label>

        <div className="mt-4 space-y-3">
          {steps.map((step, index) => (
            <div
              key={index}
              className="rounded-lg border border-neutral-200 p-4 dark:border-neutral-800"
            >
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium">Step {index + 1}</span>
                <label className="flex items-center gap-2 text-xs text-neutral-500">
                  Wait
                  <input
                    type="number"
                    min={0}
                    value={step.delayHours}
                    onChange={(event) => {
                      const value = Number(event.target.value);
                      setSteps((current) =>
                        current.map((item, i) =>
                          i === index ? { ...item, delayHours: value } : item,
                        ),
                      );
                    }}
                    className="w-20 rounded-lg border border-neutral-300 px-2 py-1 text-sm dark:border-neutral-700 dark:bg-neutral-900"
                  />
                  hours
                </label>
              </div>

              <textarea
                value={step.template}
                onChange={(event) => {
                  const value = event.target.value;
                  setSteps((current) =>
                    current.map((item, i) =>
                      i === index ? { ...item, template: value } : item,
                    ),
                  );
                }}
                rows={3}
                placeholder="What should this email say?"
                className="mt-2 w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-900"
              />

              {steps.length > 1 && (
                <button
                  type="button"
                  onClick={() =>
                    setSteps((current) => current.filter((_, i) => i !== index))
                  }
                  className="mt-2 text-xs text-neutral-500 hover:underline"
                >
                  Remove this step
                </button>
              )}
            </div>
          ))}
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() =>
              setSteps((current) => [
                ...current,
                { template: "", delayHours: 48 },
              ])
            }
            className="rounded-lg border border-neutral-300 px-4 py-2 text-sm font-medium hover:bg-neutral-50 dark:border-neutral-700 dark:hover:bg-neutral-900"
          >
            Add a step
          </button>
          <button
            type="button"
            onClick={createCampaign}
            disabled={busy}
            className="rounded-lg bg-neutral-900 px-4 py-2 text-sm font-medium text-white hover:bg-neutral-700 disabled:opacity-50 dark:bg-white dark:text-neutral-900 dark:hover:bg-neutral-200"
          >
            Create campaign
          </button>
        </div>

        {error && <ErrorNote message={error} />}
        {notice && <NoticeNote message={notice} />}
      </div>

      {campaigns.length === 0 && (
        <p className="text-sm text-neutral-500">No campaigns yet.</p>
      )}

      {campaigns.map((campaign) => (
        <CampaignCard
          key={campaign.id}
          campaign={campaign}
          connected={connected}
          busy={busy}
          onEnrol={(contactId) => void enrol(campaign.id, contactId)}
          onRun={(contactId) => void runNow(campaign.id, contactId)}
        />
      ))}
    </section>
  );
}

function CampaignCard({
  campaign,
  connected,
  busy,
  onEnrol,
  onRun,
}: {
  campaign: Campaign;
  connected: boolean;
  busy: boolean;
  onEnrol: (contactId: string) => void;
  onRun: (contactId: string) => void;
}) {
  const [contactId, setContactId] = useState("");

  return (
    <article className="rounded-xl border border-neutral-200 p-6 dark:border-neutral-800">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-medium">{campaign.name}</h2>
        <span className="text-xs text-neutral-500">
          {campaign.status} · {campaign.enrollments.length} enrolled
        </span>
      </div>

      <ol className="mt-4 space-y-2">
        {campaign.steps.map((step) => (
          <li
            key={step.id}
            className="rounded-lg bg-neutral-50 px-3 py-2 text-sm dark:bg-neutral-900"
          >
            <span className="font-medium">Step {step.stepNo}</span>
            <span className="text-neutral-500">
              {" "}
              · wait {step.delayHours}h
            </span>
            <p className="mt-1 text-neutral-600 dark:text-neutral-400">
              {step.template}
            </p>
          </li>
        ))}
      </ol>

      <div className="mt-4 overflow-x-auto rounded-lg border border-neutral-200 dark:border-neutral-800">
        <table className="w-full text-sm">
          <thead className="bg-neutral-50 text-left dark:bg-neutral-900">
            <tr>
              <th className="px-4 py-2 font-medium">Contact</th>
              <th className="px-4 py-2 font-medium">State</th>
              <th className="px-4 py-2 font-medium">Next</th>
              <th className="px-4 py-2" />
            </tr>
          </thead>
          <tbody>
            {campaign.enrollments.length === 0 && (
              <tr>
                <td
                  colSpan={4}
                  className="px-4 py-3 text-neutral-500"
                >
                  Nobody is enrolled yet.
                </td>
              </tr>
            )}
            {campaign.enrollments.map((enrollment) => (
              <tr
                key={enrollment.id}
                className="border-t border-neutral-200 dark:border-neutral-800"
              >
                <td className="px-4 py-2 font-mono text-xs">
                  {enrollment.contactId}
                </td>
                <td className="px-4 py-2">{enrollment.state}</td>
                <td className="px-4 py-2 text-xs text-neutral-500">
                  {new Date(enrollment.nextRunAt).toLocaleString()}
                </td>
                <td className="px-4 py-2 text-right">
                  <button
                    type="button"
                    onClick={() => onRun(enrollment.contactId)}
                    disabled={busy || !connected}
                    className="rounded-lg border border-neutral-300 px-3 py-1 text-xs font-medium hover:bg-neutral-50 disabled:opacity-50 dark:border-neutral-700 dark:hover:bg-neutral-900"
                  >
                    Send now
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <input
          value={contactId}
          onChange={(event) => setContactId(event.target.value)}
          placeholder="Contact id"
          className="w-56 rounded-lg border border-neutral-300 px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-900"
        />
        <button
          type="button"
          onClick={() => onEnrol(contactId)}
          disabled={busy}
          className="rounded-lg border border-neutral-300 px-4 py-2 text-sm font-medium hover:bg-neutral-50 disabled:opacity-50 dark:border-neutral-700 dark:hover:bg-neutral-900"
        >
          Enrol a contact
        </button>
        {!connected && (
          <span className="text-xs text-neutral-500">
            Connect Gmail before sending.
          </span>
        )}
      </div>
    </article>
  );
}

function ErrorNote({ message }: { message: string }) {
  return (
    <p className="mt-3 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-900 dark:border-red-900 dark:bg-red-950 dark:text-red-200">
      {message}
    </p>
  );
}

function NoticeNote({ message }: { message: string }) {
  return (
    <p className="mt-3 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">
      {message}
    </p>
  );
}
