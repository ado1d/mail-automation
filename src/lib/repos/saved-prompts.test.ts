import { beforeEach, describe, expect, it } from "vitest";
import { createDatabase, type DatabaseHandle } from "../db/client";
import { sqliteContext } from "../db/context";
import { createSavedPromptsRepo } from "./saved-prompts";

let handle: DatabaseHandle;
let repo: ReturnType<typeof createSavedPromptsRepo>;

beforeEach(() => {
  handle = createDatabase(":memory:");
  repo = createSavedPromptsRepo(sqliteContext(handle.db));
});

describe("saved prompts repo", () => {
  it("stores a template with its defaults", async () => {
    await repo.upsert({
      id: "p1",
      name: "Unpaid invoice",
      promptText: "Follow up about invoice {{number}}",
      defaults: { tone: "direct", length: "short", signOff: "— Sam" },
    });

    expect((await repo.list())[0]).toMatchObject({
      name: "Unpaid invoice",
      promptText: "Follow up about invoice {{number}}",
      defaults: { tone: "direct", length: "short", signOff: "— Sam" },
    });
  });

  it("defaults to no controls when none were chosen", async () => {
    await repo.upsert({ id: "p1", name: "Plain", promptText: "Say hello" });
    expect((await repo.list())[0].defaults).toEqual({});
  });

  it("trims the name and the text", async () => {
    await repo.upsert({ id: "p1", name: "  Intro  ", promptText: "  Say hi  " });
    expect((await repo.list())[0]).toMatchObject({ name: "Intro", promptText: "Say hi" });
  });

  it("updates a template saved under the same name", async () => {
    await repo.upsert({ id: "p1", name: "Intro", promptText: "Say hi" });
    await repo.upsert({ id: "p2", name: "intro", promptText: "Say hello nicely" });

    const all = await repo.list();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ promptText: "Say hello nicely" });
  });

  it("looks a template up by id", async () => {
    const id = await repo.upsert({ id: "p1", name: "Intro", promptText: "Say hi" });
    expect((await repo.get(id))?.name).toBe("Intro");
    expect(await repo.get("nope")).toBeNull();
  });

  it("rejects an empty name or an empty prompt", async () => {
    await expect(repo.upsert({ id: "p1", name: " ", promptText: "Hi" })).rejects.toThrow(
      /name/i,
    );
    await expect(repo.upsert({ id: "p1", name: "X", promptText: "  " })).rejects.toThrow(
      /prompt/i,
    );
  });

  it("ignores unknown default keys instead of failing the row", async () => {
    await repo.upsert({
      id: "p1",
      name: "Intro",
      promptText: "Say hi",
      // A template saved by an older version could carry extra keys.
      defaults: { tone: "warm", legacy: true } as never,
    });
    expect((await repo.list())[0].defaults.tone).toBe("warm");
  });

  it("survives unreadable defaults json", async () => {
    handle.db.run(
      "insert into saved_prompts (id, name, prompt_text, defaults) values ('x','Broken','Text','not json')",
    );
    expect((await repo.get("x"))?.defaults).toEqual({});
  });

  it("removes a template", async () => {
    const id = await repo.upsert({ id: "p1", name: "Intro", promptText: "Say hi" });
    await repo.remove(id);
    expect(await repo.list()).toEqual([]);
  });

  it("lists in insertion order so the oldest templates stay on top", async () => {
    await repo.upsert({ id: "p1", name: "First", promptText: "A" });
    await repo.upsert({ id: "p2", name: "Second", promptText: "B" });
    expect((await repo.list()).map((p) => p.name)).toEqual(["First", "Second"]);
  });
});