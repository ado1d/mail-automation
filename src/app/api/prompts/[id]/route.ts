import { connection } from "next/server";
import { getContainer } from "@/lib/container";
import { handleRouteError } from "@/lib/api/respond";

/** Deletes a saved template. `params` is a promise in this Next.js version. */
export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  await connection();

  try {
    const { id } = await context.params;
    const { savedPrompts } = getContainer();

    if (!(await savedPrompts.get(id))) {
      return Response.json({ error: "No such template." }, { status: 404 });
    }

    await savedPrompts.remove(id);
    return new Response(null, { status: 204 });
  } catch (error) {
    return handleRouteError(error, "deleting prompt failed");
  }
}
