import { randomUUID } from "node:crypto";
import { z } from "zod";
import { connection } from "next/server";
import { getContainer } from "@/lib/container";
import { handleRouteError, readJson } from "@/lib/api/respond";
import {
  checkRateLimit,
  rateLimitResponse,
  requestKey,
} from "@/lib/api/rate-limit";

const contactSchema = z.object({
  email: z.string().trim().min(3).max(320),
  name: z.string().trim().max(200).optional(),
  allowlisted: z.boolean().optional(),
  notes: z.string().trim().max(4_000).optional(),
});

/**
 * Lists the contacts the operator has saved.
 *
 * The composer uses this to ground a draft in what is known about the person
 * it is addressed to, so the model addresses them by name instead of guessing.
 */
export async function GET(request: Request): Promise<Response> {
  await connection();

  try {
    const limit = checkRateLimit(
      requestKey(request, "contacts"),
      getContainer().config.rateLimit.requestsPerMinute,
      60_000,
    );
    if (!limit.allowed) return rateLimitResponse(limit);

    const url = new URL(request.url);
    const allowlistedOnly = url.searchParams.get("allowlisted") === "1";

    const { contacts } = getContainer();
    const records = await contacts.list({ allowlistedOnly });

    return Response.json({
      contacts: records.map((contact) => ({
        id: contact.id,
        email: contact.email,
        name: contact.name,
        allowlisted: contact.allowlisted,
        notes: contact.notes,
        lastContactedAt: contact.lastContactedAt,
      })),
    });
  } catch (error) {
    return handleRouteError(error, "listing contacts failed");
  }
}

/** Saves a contact. Re-posting the same address updates it in place. */
export async function POST(request: Request): Promise<Response> {
  await connection();

  try {
    const body = contactSchema.parse(await readJson(request));
    const { contacts } = getContainer();

    const id = await contacts.upsert({
      id: randomUUID(),
      email: body.email,
      name: body.name ?? null,
      allowlisted: body.allowlisted ?? false,
      notes: body.notes ?? null,
    });

    const saved = await contacts.findByEmail(body.email);

    return Response.json(
      {
        contact: {
          id,
          email: saved?.email ?? body.email,
          name: saved?.name ?? null,
          allowlisted: saved?.allowlisted ?? false,
          notes: saved?.notes ?? null,
        },
      },
      { status: 201 },
    );
  } catch (error) {
    return handleRouteError(error, "saving contact failed");
  }
}
