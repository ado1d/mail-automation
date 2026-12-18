import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AutoSaver, type AutoSaveState } from "./auto-save";

type Content = { subject: string; body: string };

const equal = (a: Content, b: Content) =>
  a.subject === b.subject && a.body === b.body;

const initial: Content = { subject: "s", body: "b" };

function setup(
  save: (value: Content) => Promise<void> = async () => {},
  delayMs = 100,
) {
  const saves: Content[] = [];
  const states: AutoSaveState[] = [];
  const saver = new AutoSaver<Content>(initial, {
    save: async (value) => {
      saves.push(value);
      await save(value);
    },
    delayMs,
    isEqual: equal,
    onStateChange: (state) => states.push(state),
  });
  return { saver, saves, states };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("AutoSaver", () => {
  it("coalesces rapid edits into one save of the latest value", async () => {
    const { saver, saves } = setup();

    saver.schedule({ subject: "a", body: "1" });
    saver.schedule({ subject: "a", body: "2" });

    expect(saves).toEqual([]);

    await vi.advanceTimersByTimeAsync(100);

    expect(saves).toEqual([{ subject: "a", body: "2" }]);
  });

  it("flush saves the pending value immediately", async () => {
    const { saver, saves } = setup();

    saver.schedule({ subject: "x", body: "y" });
    await expect(saver.flush()).resolves.toBe(true);

    expect(saves).toEqual([{ subject: "x", body: "y" }]);
    expect(saver.currentState).toBe("saved");
  });

  it("flush resolves when there is nothing pending", async () => {
    const { saver } = setup();

    await expect(saver.flush()).resolves.toBe(true);
  });

  it("flush waits for an in-flight write and then saves the newer value", async () => {
    let finishFirst: () => void = () => {};
    const saves: Content[] = [];
    const saver = new AutoSaver<Content>(initial, {
      save: (value) =>
        new Promise<void>((resolve) => {
          saves.push(value);
          if (saves.length === 1) finishFirst = resolve;
          else resolve();
        }),
      delayMs: 10,
      isEqual: equal,
    });

    saver.schedule({ subject: "1", body: "1" });
    await vi.advanceTimersByTimeAsync(10);
    expect(saves).toHaveLength(1);

    saver.schedule({ subject: "2", body: "2" });
    const flushed = saver.flush();
    await vi.advanceTimersByTimeAsync(0);
    expect(saves).toHaveLength(1); // still writing the first value

    finishFirst();
    await flushed;

    expect(saves).toEqual([
      { subject: "1", body: "1" },
      { subject: "2", body: "2" },
    ]);
    expect(saver.currentState).toBe("saved");
  });

  it("reports an error, keeps the value, and lets a flush retry", async () => {
    const { saver, states } = setup(async () => {
      throw new Error("boom");
    });

    saver.schedule({ subject: "x", body: "y" });
    await vi.advanceTimersByTimeAsync(100);

    expect(saver.currentState).toBe("error");
    expect(states).toContain("error");

    await expect(saver.flush()).resolves.toBe(false);
    expect(saver.currentState).toBe("error");
  });

  it("keeps the newest edit when an earlier save fails", async () => {
    let attempts = 0;
    const saves: Content[] = [];
    const saver = new AutoSaver<Content>(initial, {
      save: async (value) => {
        attempts += 1;
        if (attempts === 1) throw new Error("boom");
        saves.push(value);
      },
      delayMs: 10,
      isEqual: equal,
    });

    saver.schedule({ subject: "1", body: "1" });
    await vi.advanceTimersByTimeAsync(10);
    expect(saver.currentState).toBe("error");

    saver.schedule({ subject: "2", body: "2" });
    await expect(saver.flush()).resolves.toBe(true);

    expect(saves).toEqual([{ subject: "2", body: "2" }]);
    expect(saver.currentState).toBe("saved");
  });

  it("reset adopts new content without writing", async () => {
    const { saver, saves } = setup();

    saver.schedule({ subject: "draft", body: "unsaved" });
    saver.reset({ subject: "loaded", body: "loaded" });
    await vi.advanceTimersByTimeAsync(100);

    expect(saves).toEqual([]);
    expect(saver.currentState).toBe("idle");
  });

  it("cancel drops the pending write", async () => {
    const { saver, saves } = setup();

    saver.schedule({ subject: "draft", body: "unsaved" });
    saver.cancel();
    await vi.advanceTimersByTimeAsync(100);

    expect(saves).toEqual([]);
    expect(saver.currentState).toBe("idle");
  });

  it("reset during an in-flight save does not report success for the old value", async () => {
    let finishFirst: () => void = () => {};
    const saves: Content[] = [];
    const saver = new AutoSaver<Content>(initial, {
      save: (value) =>
        new Promise<void>((resolve) => {
          saves.push(value);
          if (saves.length === 1) finishFirst = resolve;
          else resolve();
        }),
      delayMs: 10,
      isEqual: equal,
    });

    saver.schedule({ subject: "1", body: "1" });
    await vi.advanceTimersByTimeAsync(10);
    expect(saves).toHaveLength(1);

    const flushed = saver.flush();
    await vi.advanceTimersByTimeAsync(0);

    saver.reset({ subject: "2", body: "2" });
    finishFirst();

    await expect(flushed).resolves.toBe(false);
    expect(saves).toEqual([{ subject: "1", body: "1" }]);
  });

  it("cancel then flush reports failure instead of claiming success", async () => {
    const { saver, saves } = setup();

    saver.schedule({ subject: "draft", body: "unsaved" });
    saver.cancel();

    await expect(saver.flush()).resolves.toBe(false);
    expect(saves).toEqual([]);
    expect(saver.currentState).toBe("idle");
  });

  it("a new edit after cancel can still be flushed", async () => {
    const { saver, saves } = setup();

    saver.schedule({ subject: "old", body: "1" });
    saver.cancel();
    saver.schedule({ subject: "new", body: "2" });

    await expect(saver.flush()).resolves.toBe(true);
    expect(saves).toEqual([{ subject: "new", body: "2" }]);
  });
});