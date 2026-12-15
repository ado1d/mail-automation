import { beforeEach, describe, expect, it } from "vitest";
import { createDatabase, type DatabaseHandle } from "../db/client";
import { createSavedPromptsRepo } from "./saved-prompts";

let handle: DatabaseHandle;
let repo: ReturnType<typeof createSavedPromptsRepo>;

beforeEach(() => {
  handle = createDatabase(":memory:");
  repo = createSavedPromptsRepo(handle.db);
});

describe("saved prompts repo", () => {
  it("stores a template with its defaults", () => {
    repo.upsert({
      id: "p1",
      name: "Unpaid invoice",
      promptText: "Follow up about invoice {{number}}",
      defaults: { tone: "direct", length: "short", signOff: "— Sam" },
    });

    expect(repo.list()[0]).toMatchObject({
      name: "Unpaid invoice",
      promptText: "Follow up about invoice {{number}}",
      defaults: { tone: "direct", length: "short", signOff: "— Sam" },
    });
  });

  it("defaults to no controls when none were chosen", () => {
    repo.upsert({ id: "p1", name: "Plain", promptText: "Say hello" });
    expect(repo.list()[0].defaults).toEqual({});
  });

  it("trims the name and the text", () => {
    repo.upsert({ id: "p1", name: "  Intro  ", promptText: "  Say hi  " });
    expect(repo.list()[0]).toMatchObject({ name: "Intro", promptText: "Say hi" });
  });

  it("updates a template saved under the same name", () => {
    repo.upsert({ id: "p1", name: "Intro", promptText: "Say hi" });
    repo.upsert({ id: "p2", name: "intro", promptText: "Say hello nicely" });

    const all = repo.list();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ promptText: "Say hello nicely" });
  });

  it("looks a template up by id", () => {
    const id = repo.upsert({ id: "p1", name: "Intro", promptText: "Say hi" });
    expect(repo.get(id)?.name).toBe("Intro");
    expect(repo.get("nope")).toBeNull();
  });

  it("rejects an empty name or an empty prompt", () => {
    expect(() => repo.upsert({ id: "p1", name: " ", promptText: "Hi" })).toThrow(
      /name/i,
    );
    expect(() => repo.upsert({ id: "p1", name: "X", promptText: "  " })).toThrow(
      /prompt/i,
    );
  });

  it("ignores unknown default keys instead of failing the row", () => {
    repo.upsert({
      id: "p1",
      name: "Intro",
      promptText: "Say hi",
      // A template saved by an older version could carry extra keys.
      defaults: { tone: "warm", legacy: true } as never,
    });
    expect(repo.list()[0].defaults.tone).toBe("warm");
  });

  it("survives unreadable defaults json", () => {
    handle.db.run(
      "insert into saved_prompts (id, name, prompt_text, defaults) values ('x','Broken','Text','not json')",
    );
    expect(repo.get("x")?.defaults).toEqual({});
  });

  it("removes a template", () => {
    const id = repo.upsert({ id: "p1", name: "Intro", promptText: "Say hi" });
    repo.remove(id);
    expect(repo.list()).toEqual([]);
  });

  it("lists in insertion order so the oldest templates stay on top", () => {
    repo.upsert({ id: "p1", name: "First", promptText: "A" });
    repo.upsert({ id: "p2", name: "Second", promptText: "B" });
    expect(repo.list().map((p) => p.name)).toEqual(["First", "Second"]);
  });
});
