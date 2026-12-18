import { randomUUID } from "node:crypto";
import { connection } from "next/server";
import { getContainer } from "@/lib/container";
import { savePromptSchema } from "@/lib/compose/request";
import { handleRouteError, readJson } from "@/lib/api/respond";

/** Lists the saved composer templates for the prompt picker. */
export async function GET(): Promise<Response> {
  await connection();

  try {
    const { savedPrompts } = getContainer();
    return Response.json({
      prompts: (await savedPrompts.list()).map((prompt) => ({
        id: prompt.id,
        name: prompt.name,
        promptText: prompt.promptText,
        defaults: prompt.defaults,
      })),
    });
  } catch (error) {
    return handleRouteError(error, "listing prompts failed");
  }
}

/** Saves or updates a template. Saving the same name twice updates in place. */
export async function POST(request: Request): Promise<Response> {
  await connection();

  try {
    const body = savePromptSchema.parse(await readJson(request));
    const { savedPrompts } = getContainer();

    const id = await savedPrompts.upsert({
      id: randomUUID(),
      name: body.name,
      promptText: body.promptText,
      defaults: body.defaults,
    });

    const saved = await savedPrompts.get(id);
    return Response.json({ prompt: saved }, { status: 201 });
  } catch (error) {
    return handleRouteError(error, "saving prompt failed");
  }
}
