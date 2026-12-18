import { useCallback, useEffect, useRef, useState } from "react";

export type AutoSaveState = "idle" | "dirty" | "saving" | "saved" | "error";

export interface AutoSaverOptions<T> {
  save: (value: T) => Promise<void>;
  delayMs?: number;
  isEqual?: (a: T, b: T) => boolean;
  onStateChange?: (state: AutoSaveState) => void;
  onError?: (error: unknown) => void;
}

/**
 * Debounces saves and keeps one write in flight at a time.
 *
 * The latest value wins: edits that arrive while a save is in flight are
 * coalesced into the next write, and `flush` waits for the queue to drain so a
 * user action (approve, discard, switch draft) never acts on stale text. A
 * failed save keeps its value and lets the next edit or flush retry.
 */
export class AutoSaver<T> {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pending: T | null = null;
  private lastSaved: T;
  private state: AutoSaveState = "idle";
  private running = false;
  /** Bumped by reset/cancel so an in-flight save cannot settle the queue. */
  private generation = 0;
  /** Set by cancel: a flush after it must not report success for dropped text. */
  private cancelled = false;
  private idleResolvers: Array<(ok: boolean) => void> = [];
  private save: AutoSaverOptions<T>["save"];
  private delayMs: number;
  private isEqual: (a: T, b: T) => boolean;
  private onStateChange?: (state: AutoSaveState) => void;
  private onError?: (error: unknown) => void;

  constructor(initial: T, options: AutoSaverOptions<T>) {
    this.lastSaved = initial;
    this.save = options.save;
    this.delayMs = options.delayMs ?? 700;
    this.isEqual = options.isEqual ?? Object.is;
    this.onStateChange = options.onStateChange;
    this.onError = options.onError;
  }

  get currentState(): AutoSaveState {
    return this.state;
  }

  setOptions(options: AutoSaverOptions<T>): void {
    if (options.save) this.save = options.save;
    if (options.delayMs !== undefined) this.delayMs = options.delayMs;
    if (options.isEqual) this.isEqual = options.isEqual;
    this.onStateChange = options.onStateChange;
    this.onError = options.onError;
  }

  schedule(value: T): void {
    this.cancelled = false;
    if (
      this.isEqual(value, this.lastSaved) &&
      this.pending === null &&
      !this.running
    ) {
      if (this.state === "dirty" || this.state === "error") this.setState("idle");
      return;
    }

    this.pending = value;
    this.setState("dirty");

    if (this.running) return; // the running loop picks the new value up

    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.run();
    }, this.delayMs);
  }

  /** Saves anything pending and resolves once the queue is drained. */
  async flush(): Promise<boolean> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }

    if (!this.running && this.pending !== null) void this.run();

    if (!this.running && this.pending === null) {
      if (this.cancelled) {
        // Cancel dropped the pending text; a flush must not claim success.
        this.setState("idle");
        return false;
      }
      this.setState(this.state === "error" ? "error" : "saved");
      return this.state !== "error";
    }

    return new Promise<boolean>((resolve) => {
      this.idleResolvers.push((ok) => resolve(ok));
    });
  }

  cancel(): void {
    this.generation += 1;
    this.cancelled = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.pending = null;
    this.resolveResolvers(false);
    this.setState("idle");
  }

  reset(value: T): void {
    this.generation += 1;
    this.cancelled = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.pending = null;
    this.lastSaved = value;
    this.resolveResolvers(false);
    this.setState("idle");
  }

  private async run(): Promise<void> {
    if (this.running) return;
    this.running = true;
    const generation = this.generation;

    let failed = false;
    try {
      while (this.pending !== null && this.generation === generation) {
        const value = this.pending;
        this.pending = null;
        this.setState("saving");

        try {
          await this.save(value);
          // A reset/cancel during the save must not let it report success for
          // a value the caller replaced.
          if (this.generation !== generation) break;
          this.lastSaved = value;
        } catch (error) {
          if (this.generation !== generation) break;
          // Keep the newest value: if a newer edit arrived while this save
          // was in flight, the failed value must not replace it.
          if (this.pending === null) this.pending = value;
          failed = true;
          this.setState("error");
          this.onError?.(error);
          break;
        }
      }

      if (this.generation === generation && !failed) this.setState("saved");
    } finally {
      this.running = false;
      if (this.generation !== generation) {
        // reset/cancel invalidated the run: never report success.
        this.resolveResolvers(false);
      } else if (this.pending === null) {
        this.resolveResolvers(!failed);
      } else if (!failed) {
        void this.run();
      } else {
        this.resolveResolvers(false);
      }
    }
  }

  private setState(state: AutoSaveState): void {
    this.state = state;
    this.onStateChange?.(state);
  }

  private resolveResolvers(ok: boolean): void {
    if (this.running) return;
    const resolvers = this.idleResolvers;
    this.idleResolvers = [];
    for (const resolve of resolvers) resolve(ok);
  }
}

/**
 * React binding around {@link AutoSaver}.
 *
 * The saver is created once and kept in a ref; `reset` is called when the
 * selected draft changes so edits never leak across drafts.
 */
export function useAutoSave<T>(
  initial: T,
  options: {
    save: (value: T) => Promise<void>;
    delayMs?: number;
    isEqual?: (a: T, b: T) => boolean;
  },
) {
  const [state, setState] = useState<AutoSaveState>("idle");
  const saver = useRef<AutoSaver<T> | null>(null);

  if (saver.current === null) {
    saver.current = new AutoSaver(initial, { ...options, onStateChange: setState });
  }

  useEffect(() => {
    saver.current?.setOptions({ ...options, onStateChange: setState });
  }, [options]);

  const schedule = useCallback((value: T) => saver.current?.schedule(value), []);
  const flush = useCallback(
    () => saver.current?.flush() ?? Promise.resolve(false),
    [],
  );
  const reset = useCallback((value: T) => saver.current?.reset(value), []);
  const cancel = useCallback(() => saver.current?.cancel(), []);

  useEffect(
    () => () => {
      // Unmounting (route change/tab close) must not drop pending edits:
      // flush in the background so the last keystrokes reach the server.
      void saver.current?.flush();
    },
    [],
  );

  return { state, schedule, flush, reset, cancel };
}