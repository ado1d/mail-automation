import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createLogger,
  getLogLevel,
  log,
  recipientFingerprint,
  redactRecipients,
  setLogLevel,
} from "./logger";

function captureStderr(run: () => void): string[] {
  const spy = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    run();
  } finally {
    // Read the calls before restoring: mockRestore clears the recorded history.
    const lines = spy.mock.calls.map((call) => String(call[0]));
    spy.mockRestore();
    return lines;
  }
}

afterEach(() => {
  setLogLevel("info");
});

describe("recipientFingerprint", () => {
  it("is stable for the same address", () => {
    expect(recipientFingerprint("Sam@Acme.com")).toBe(
      recipientFingerprint("sam@acme.com"),
    );
  });

  it("keeps the domain so a log line stays readable", () => {
    expect(recipientFingerprint("sam@acme.com")).toContain(":acme.com");
  });

  it("gives different addresses different fingerprints", () => {
    expect(recipientFingerprint("a@acme.com")).not.toBe(
      recipientFingerprint("b@acme.com"),
    );
  });

  it("handles an empty address", () => {
    expect(recipientFingerprint("  ")).toBe("anon:empty");
  });
});

describe("redactRecipients", () => {
  it("replaces an address in a string", () => {
    const result = redactRecipients({ note: "sent to sam@acme.com" });
    expect(result.note).not.toContain("sam@acme.com");
    expect(String(result.note)).toContain("acme.com");
  });

  it("replaces addresses inside arrays", () => {
    const result = redactRecipients({ to: ["a@acme.com", "b@acme.com"] });
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain("@acme.com");
  });

  it("replaces addresses inside nested objects", () => {
    const result = redactRecipients({
      detail: { recipients: ["deep@acme.com"] },
    });
    expect(JSON.stringify(result)).not.toContain("deep@acme.com");
  });

  it("leaves non-string values alone", () => {
    const result = redactRecipients({ count: 3, ok: true, at: null });
    expect(result).toEqual({ count: 3, ok: true, at: null });
  });

  it("stops at a deep nesting level rather than recursing forever", () => {
    let nested: Record<string, unknown> = { value: "deep@acme.com" };
    for (let index = 0; index < 12; index += 1) {
      nested = { nested };
    }
    expect(() => redactRecipients(nested)).not.toThrow();
  });
});

describe("log", () => {
  it("writes one JSON line per record", () => {
    const lines = captureStderr(() => log("info", "hello", { a: 1 }));

    expect(lines).toHaveLength(1);
    const record = JSON.parse(lines[0]);
    expect(record.level).toBe("info");
    expect(record.message).toBe("hello");
    expect(record.fields).toEqual({ a: 1 });
    expect(record.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("redacts secret fields", () => {
    const lines = captureStderr(() =>
      log("info", "auth", { apiKey: "sk-secret-value", client_secret: "s3cret" }),
    );

    expect(lines[0]).not.toContain("sk-secret-value");
    expect(lines[0]).not.toContain("s3cret");
  });

  it("redacts recipient addresses", () => {
    const lines = captureStderr(() =>
      log("info", "sent", { recipients: ["client@acme.com"] }),
    );

    expect(lines[0]).not.toContain("client@acme.com");
  });

  it("drops records below the minimum level", () => {
    setLogLevel("warn");
    const lines = captureStderr(() => {
      log("info", "ignored");
      log("warn", "kept");
    });

    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("kept");
  });

  it("records the context", () => {
    const lines = captureStderr(() => log("error", "boom", {}, "my.context"));
    expect(JSON.parse(lines[0]).context).toBe("my.context");
  });
});

describe("createLogger", () => {
  it("tags every level with the context", () => {
    // Debug sits below the default threshold, so it is dropped on purpose.
    setLogLevel("debug");

    const lines = captureStderr(() => {
      const logger = createLogger("unit.test");
      logger.debug("d");
      logger.info("i");
      logger.warn("w");
      logger.error("e");
    });

    expect(lines).toHaveLength(4);
    for (const line of lines) {
      expect(JSON.parse(line).context).toBe("unit.test");
    }
  });

  it("reports the current level", () => {
    setLogLevel("debug");
    expect(getLogLevel()).toBe("debug");
  });
});
