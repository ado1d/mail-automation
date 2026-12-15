import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/server", () => ({ connection: async () => undefined }));

const generate = vi.fn();
const refine = vi.fn();

vi.mock("@/lib/container", () => ({
  getComposeService: () => ({ generate, refine }),
}));

const { POST: composePost } = await import("./route");
const { POST: refinePost } = await import("./refine/route");

function post(url: string, body: unknown) {
  return new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

const draft = {
  draft: { subject: "Invoice 42", body: "Due Friday.", questions: ["Which invoice?"] },
  warnings: [],
};

beforeEach(() => {
  generate.mockReset();
  refine.mockReset();
});

describe("POST /api/compose", () => {
  it("returns the drafts, the model and the cost", async () => {
    generate.mockResolvedValue({
      drafts: [draft],
      model: "gpt-6-luna",
      totalCostMicros: 450,
    });

    const response = await composePost(post("http://localhost/api/compose", { prompt: "follow up" }));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual({
      drafts: [
        {
          subject: "Invoice 42",
          body: "Due Friday.",
          questions: ["Which invoice?"],
          warnings: [],
        },
      ],
      model: "gpt-6-luna",
      totalCostMicros: 450,
    });
  });

  it("keeps the reply flag out of the prompt request and passes it as an option", async () => {
    generate.mockResolvedValue({ drafts: [], model: "m", totalCostMicros: 0 });

    await composePost(
      post("http://localhost/api/compose", { prompt: "reply", isReply: true }),
    );

    const [request, options] = generate.mock.calls[0];
    expect(request).not.toHaveProperty("isReply");
    expect(options).toEqual({ isReply: true });
  });

  it("rejects a missing prompt with field-level errors", async () => {
    const response = await composePost(post("http://localhost/api/compose", { prompt: "" }));
    const body = await response.json();

    expect(response.status).toBe(422);
    expect(body.fields.prompt).toMatch(/instruction is required/);
    expect(generate).not.toHaveBeenCalled();
  });

  it("rejects a body that is not JSON", async () => {
    const response = await composePost(post("http://localhost/api/compose", "not json"));
    expect(response.status).toBe(422);
    expect((await response.json()).fields.body).toMatch(/must be JSON/);
  });

  it("reports a missing API key as a 503 the operator can act on", async () => {
    generate.mockRejectedValue(
      new Error("OPENAI_API_KEY is not configured. Add it to .env.local."),
    );

    const response = await composePost(
      post("http://localhost/api/compose", { prompt: "x" }),
    );

    expect(response.status).toBe(503);
    expect((await response.json()).error).toMatch(/OPENAI_API_KEY/);
  });

  it("hides provider detail behind a generic 500", async () => {
    generate.mockRejectedValue(new Error("upstream said sk-live-abcdefghijklmnop"));

    const response = await composePost(
      post("http://localhost/api/compose", { prompt: "x" }),
    );
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body.error).not.toContain("sk-live");
  });
});

describe("POST /api/compose/refine", () => {
  it("returns the revised draft with its warnings and cost", async () => {
    refine.mockResolvedValue({
      draft: { subject: "Invoice 42", body: "Shorter.", questions: [] },
      warnings: [{ code: "unresolved_placeholder", message: "left a placeholder" }],
      model: "gpt-6-luna",
      costMicros: 120,
    });

    const response = await refinePost(
      post("http://localhost/api/compose/refine", {
        draft: { subject: "Invoice 42", body: "A long body." },
        instruction: "make it shorter",
      }),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      body: "Shorter.",
      costMicros: 120,
      warnings: [{ code: "unresolved_placeholder" }],
    });
  });

  it("rejects an empty instruction", async () => {
    const response = await refinePost(
      post("http://localhost/api/compose/refine", {
        draft: { subject: "S", body: "B" },
        instruction: " ",
      }),
    );

    expect(response.status).toBe(422);
    expect(refine).not.toHaveBeenCalled();
  });
});
