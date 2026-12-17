import { beforeEach, describe, expect, it, vi } from "vitest";
import { desc } from "drizzle-orm";
import { createComposeService } from "./service";
import type { EmailWriter } from "../ai/writer";
import type { ComposeRequest } from "../ai/prompts";
import { createDatabase, type DatabaseHandle } from "../db/client";
import { createAuditRepo } from "../repos/audit";
import { auditLog as testAuditLog } from "../db/test-schema";

let handle: DatabaseHandle;
let audit: ReturnType<typeof createAuditRepo>;

function draft(subject = "Invoice 42", body = "Due Friday.", questions: string[] = []) {
  return { draft: { subject, body, questions }, model: "gpt-6-luna", usage: { inputTokens: 1000, outputTokens: 200 }, costMicros: 200 };
}

function writer(overrides: Partial<EmailWriter> = {}): EmailWriter {
  return {
    generate: vi.fn(async () => [draft()]),
    refine: vi.fn(async () => draft("Refined", "Shorter.")),
    stream: vi.fn(async function* () {
      yield JSON.stringify({ drafts: [draft().draft] });
    }),
    replyTo: vi.fn(async () => draft("Re: Invoice 42", "Thanks for the update.")),
    ...overrides,
  };
}

beforeEach(() => {
  handle = createDatabase(":memory:");
  // Create test-specific audit repo using test schema
  const testAudit = handle.db;
  audit = {
    record(input: { actor: string; action: string; subjectId?: string | null; detail?: Record<string, unknown> }): number {
      const result = testAudit
        .insert(testAuditLog)
        .values({
          actor: input.actor,
          action: input.action,
          subjectId: input.subjectId ?? null,
          detail: JSON.stringify(input.detail ?? {}),
          createdAt: new Date(),
        })
        .run();
      return Number(result.lastInsertRowid);
    },
    recent(limit = 50) {
      return testAudit
        .select()
        .from(testAuditLog)
        .orderBy(desc(testAuditLog.id))
        .limit(limit)
        .all()
        .map((row) => ({
          id: row.id,
          actor: row.actor,
          action: row.action,
          subjectId: row.subjectId,
          detail: JSON.parse(row.detail),
          createdAt: row.createdAt,
        }));
    },
  };
});

describe("compose service — generate", () => {
  it("returns the drafts with their warnings", async () => {
    const service = createComposeService({ writer: writer(), audit });
    const result = await service.generate({ prompt: "follow up" });

    expect(result.drafts).toHaveLength(1);
    expect(result.drafts[0].draft.subject).toBe("Invoice 42");
    expect(result.drafts[0].warnings).toEqual([]);
  });

  it("warns about a placeholder the model left in", async () => {
    const service = createComposeService({
      writer: writer({
        generate: async () => [draft("Hi", "Dear {{name}}, welcome.")],
      }),
      audit,
    });

    const result = await service.generate({ prompt: "welcome email" });
    expect(result.drafts[0].warnings.map((w) => w.code)).toEqual([
      "unresolved_placeholder",
    ]);
  });

  it("warns about a credential", async () => {
    const service = createComposeService({
      writer: writer({
        generate: async () => [draft("Keys", "Use sk-abcdefghijklmnopqrstuvwxyz please.")],
      }),
      audit,
    });

    const result = await service.generate({ prompt: "send the key" });
    expect(result.drafts[0].warnings.map((w) => w.code)).toContain(
      "credential_leak",
    );
  });

  it("sums the cost across variations", async () => {
    const service = createComposeService({
      writer: writer({
        generate: async () => [draft("A"), draft("B"), draft("C")],
      }),
      audit,
    });

    const result = await service.generate({ prompt: "x", variations: 3 });
    expect(result.totalCostMicros).toBe(600);
  });

  it("clamps variations to the configured maximum", async () => {
    let captured: ComposeRequest | undefined;
    const generate = vi.fn(async (request: ComposeRequest) => {
      captured = request;
      return [draft()];
    });
    const service = createComposeService({
      writer: writer({ generate }),
      audit,
      maxVariations: 2,
    });

    await service.generate({ prompt: "x", variations: 9 });
    expect(captured?.variations).toBe(2);
  });

  it("passes the reply flag through", async () => {
    let captured:
      | { request: ComposeRequest; options: { isReply?: boolean } }
      | undefined;
    const generate = vi.fn(
      async (request: ComposeRequest, options: { isReply?: boolean }) => {
        captured = { request, options };
        return [draft()];
      },
    );
    const service = createComposeService({ writer: writer({ generate }), audit });

    await service.generate({ prompt: "reply" }, { isReply: true });
    expect(captured?.request.prompt).toBe("reply");
    expect(captured?.options).toEqual({ isReply: true });
  });

  it("audits the generation with model, cost and prompt but not the body", async () => {
    const service = createComposeService({ writer: writer(), audit });
    await service.generate({
      prompt: "follow up on invoice 42",
      tone: "direct",
      grounding: { contact: { email: "sam@acme.com" }, facts: "net 30" },
    });

    const entry = audit.recent(1)[0];
    expect(entry.action).toBe("draft.generated");
    expect(entry.detail).toMatchObject({
      prompt: "follow up on invoice 42",
      model: "gpt-6-luna",
      costMicros: 200,
      tone: "direct",
      variations: 1,
      grounded: ["contact", "facts"],
    });
    expect(JSON.stringify(entry.detail)).not.toContain("Due Friday");
  });

  it("audits a failed generation and rethrows", async () => {
    const service = createComposeService({
      writer: writer({
        generate: async () => {
          throw new Error("provider is down");
        },
      }),
      audit,
    });

    await expect(service.generate({ prompt: "x" })).rejects.toThrow(
      /provider is down/,
    );

    const entry = audit.recent(1)[0];
    expect(entry.action).toBe("draft.failed");
    expect(entry.detail).toMatchObject({ reason: "provider is down" });
  });

  it("truncates a very long prompt in the audit detail", async () => {
    const service = createComposeService({ writer: writer(), audit });
    await service.generate({ prompt: "x".repeat(2000) });

    const prompt = audit.recent(1)[0].detail.prompt as string;
    expect(prompt.length).toBeLessThanOrEqual(501);
  });

  it("reports the model that answered", async () => {
    const service = createComposeService({ writer: writer(), audit });
    expect((await service.generate({ prompt: "x" })).model).toBe("gpt-6-luna");
  });
});

describe("compose service — refine", () => {
  it("returns the revised draft", async () => {
    const service = createComposeService({ writer: writer(), audit });
    const result = await service.refine({
      draft: { subject: "Invoice 42", body: "A long body." },
      instruction: "make it shorter",
    });

    expect(result.draft.body).toBe("Shorter.");
    expect(result.costMicros).toBe(200);
  });

  it("audits the instruction, not the draft", async () => {
    const service = createComposeService({ writer: writer(), audit });
    await service.refine({
      draft: { subject: "Invoice 42", body: "A long body." },
      instruction: "make it shorter",
    });

    const entry = audit.recent(1)[0];
    expect(entry.action).toBe("draft.refined");
    expect(entry.detail).toMatchObject({ prompt: "make it shorter" });
    expect(JSON.stringify(entry.detail)).not.toContain("A long body");
  });

  it("audits a failed refine", async () => {
    const service = createComposeService({
      writer: writer({
        refine: async () => {
          throw new Error("timeout");
        },
      }),
      audit,
    });

    await expect(
      service.refine({ draft: { subject: "S", body: "B" }, instruction: "x" }),
    ).rejects.toThrow(/timeout/);
    expect(audit.recent(1)[0].action).toBe("draft.failed");
  });
});
