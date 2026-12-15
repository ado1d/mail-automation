import { describe, expect, it } from "vitest";
import { buildSystemPrompt, buildUserPrompt } from "./prompts";

const base = { prompt: "Follow up about invoice 42" };

describe("buildSystemPrompt", () => {
  it("forbids inventing facts", () => {
    const system = buildSystemPrompt();
    expect(system).toMatch(/never invent/i);
  });

  it("bans placeholder tokens so the policy scanner has nothing to catch", () => {
    const system = buildSystemPrompt();
    expect(system).toMatch(/\{\{/);
    expect(system).toMatch(/questions/i);
  });

  it("is stable, so the prompt cache can hit", () => {
    expect(buildSystemPrompt()).toBe(buildSystemPrompt());
  });
});

describe("buildUserPrompt", () => {
  it("includes the instruction verbatim", () => {
    expect(buildUserPrompt(base)).toContain("Follow up about invoice 42");
  });

  it("applies the default tone and length", () => {
    const prompt = buildUserPrompt(base);
    expect(prompt).toMatch(/Tone: neutral/i);
    expect(prompt).toMatch(/Length: medium/i);
  });

  it("passes through tone and length choices", () => {
    const prompt = buildUserPrompt({
      ...base,
      tone: "apologetic",
      length: "short",
    });
    expect(prompt).toMatch(/Tone: apologetic/i);
    expect(prompt).toMatch(/Length: short/i);
    expect(prompt).toMatch(/under 80 words/i);
  });

  it("caps the body length instruction at the chosen length", () => {
    expect(buildUserPrompt({ ...base, length: "detailed" })).toMatch(
      /under 300 words/i,
    );
  });

  it("asks for the requested number of variations", () => {
    expect(buildUserPrompt({ ...base, variations: 3 })).toMatch(/3 distinct/i);
    expect(buildUserPrompt(base)).toMatch(/1 draft/i);
  });

  it("clamps variations to a sane range", () => {
    expect(buildUserPrompt({ ...base, variations: 99 })).toMatch(/3 distinct/i);
    expect(buildUserPrompt({ ...base, variations: 0 })).toMatch(/1 draft/i);
  });

  it("carries the language and sign-off when given", () => {
    const prompt = buildUserPrompt({
      ...base,
      language: "German",
      signOff: "— Sam",
    });
    expect(prompt).toMatch(/Write in German/i);
    expect(prompt).toContain("— Sam");
  });

  it("omits the sign-off line when there is none", () => {
    expect(buildUserPrompt(base)).not.toMatch(/Sign off/i);
  });

  it("labels the contact block", () => {
    const prompt = buildUserPrompt({
      ...base,
      grounding: { contact: { name: "Sam Rivera", email: "sam@acme.com" } },
    });
    expect(prompt).toMatch(/<contact>/);
    expect(prompt).toContain("Sam Rivera <sam@acme.com>");
    expect(prompt).toMatch(/<\/contact>/);
  });

  it("labels the thread block with subject and messages", () => {
    const prompt = buildUserPrompt({
      ...base,
      grounding: {
        thread: {
          subject: "Invoice 42",
          messages: [
            { from: "sam@acme.com", body: "When is it due?" },
            { from: "me@example.com", body: "Friday." },
          ],
        },
      },
    });

    expect(prompt).toMatch(/<thread>/);
    expect(prompt).toContain("Subject: Invoice 42");
    expect(prompt.indexOf("When is it due?")).toBeLessThan(
      prompt.indexOf("Friday."),
    );
  });

  it("truncates a long file instead of dropping it", () => {
    const text = "x".repeat(50_000);
    const prompt = buildUserPrompt({
      ...base,
      grounding: { file: { name: "contract.pdf", text } },
    });

    expect(prompt).toMatch(/<file name="contract.pdf">/);
    expect(prompt).toMatch(/truncated/i);
    expect(prompt.length).toBeLessThan(30_000);
  });

  it("keeps only the most recent thread messages", () => {
    const messages = Array.from({ length: 40 }, (_, index) => ({
      from: "sam@acme.com",
      body: `message ${index}`,
    }));
    const prompt = buildUserPrompt({
      ...base,
      grounding: { thread: { messages } },
    });

    expect(prompt).not.toContain("message 0\n");
    expect(prompt).toContain("message 39");
  });

  it("adds free-form facts as their own block", () => {
    const prompt = buildUserPrompt({
      ...base,
      grounding: { facts: "The invoice is net 30." },
    });
    expect(prompt).toMatch(/<facts>/);
    expect(prompt).toContain("The invoice is net 30.");
  });

  it("omits grounding blocks that were not supplied", () => {
    const prompt = buildUserPrompt(base);
    expect(prompt).not.toMatch(/<contact>/);
    expect(prompt).not.toMatch(/<thread>/);
    expect(prompt).not.toMatch(/<file /);
    expect(prompt).not.toMatch(/<facts>/);
  });

  it("rejects an empty instruction", () => {
    expect(() => buildUserPrompt({ prompt: "   " })).toThrow(/instruction/i);
  });
});
