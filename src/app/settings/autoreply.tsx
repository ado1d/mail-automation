import { connection } from "next/server";
import { getContainer, getSettingsService } from "@/lib/container";
import { AutoReplyControls } from "./controls";

/**
 * The auto-reply panel.
 *
 * Reads SQLite through a synchronous driver, so `connection()` must run first —
 * otherwise Next would bake the saved switch into the page.
 */
export async function AutoReply() {
  await connection();

  const settings = await getSettingsService().get();
  const accounts = await getContainer().accounts.list();
  const connected = accounts.some((account) => account.status === "connected");

  return (
    <AutoReplyControls
      enabled={settings.autoReplyEnabled}
      minConfidence={settings.autoReplyMinConfidence}
      connected={connected}
    />
  );
}
