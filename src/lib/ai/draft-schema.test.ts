import { describe, expect, it } from "vitest";
import { DraftFormatError, normaliseDraft, parseDrafts } from "./draft-schema";

function envelope(...drafts: Array<Record<string, unknown>>) {
  return JSON.stringify({ drafts });
}

const good = { subject: "Invoice 42", body: "Due Friday.", questions: [] };

describe("parseDrafts", () => {
  it("parses the happy path", () => {
    expect(parseDrafts(envelope(good))).toEqual([
      { subject: "Invoice 42", body: "Due Friday.", questions: [] },
    ]);
  });

  it("keeps every variation", () => {
    const parsed = parseDrafts(
      envelope(good, { subject: "Second", body: "Body two.", questions: [] }),
    );
    expect(parsed).toHaveLength(2);
    expect(parsed[1].subject).toBe("Second");
  });

  it("defaults a missing questions array to empty", () => {
    const parsed = parseDrafts(
      JSON.stringify({ drafts: [{ subject: "S", body: "B" }] }),
    );
    expect(parsed[0].questions).toEqual([]);
  });

  it("rejects invalid JSON with a typed error", () => {
    expect(() => parseDrafts("not json")).toThrow(DraftFormatError);
  });

  it("rejects the wrong shape", () => {
    expect(() => parseDrafts(JSON.stringify({ messages: [] }))).toThrow(
      /unexpected shape/i,
    );
  });

  it("rejects a draft with an empty body", () => {
    expect(() =>
      parseDrafts(JSON.stringify({ drafts: [{ subject: "S", body: "  " }] })),
    ).toThrow(/body/i);
  });

  it("rejects an empty list of drafts", () => {
    expect(() => parseDrafts(JSON.stringify({ drafts: [] }))).toThrow(
      /no drafts/i,
    );
  });

  it("keeps the raw text on the error for debugging", () => {
    try {
      parseDrafts("nonsense");
      throw new Error("should have thrown");
    } catch (error) {
      expect(error).toBeInstanceOf(DraftFormatError);
      expect((error as DraftFormatError).raw).toBe("nonsense");
    }
  });
});

describe("normaliseDraft", () => {
  it("trims and collapses whitespace", () => {
    expect(
      normaliseDraft({
        subject: "  Invoice  42 ",
        body: "\n\nHello,\n\n\n\nThanks.\n\n",
        questions: [],
      }),
    ).toEqual({
      subject: "Invoice 42",
      body: "Hello,\n\nThanks.",
      questions: [],
    });
  });

  it("strips trailing spaces inside the body", () => {
    expect(
      normaliseDraft({ subject: "S", body: "line one   \nline two", questions: [] })
        .body,
    ).toBe("line one\nline two");
  });

  it("flattens a multi-line subject", () => {
    expect(
      normaliseDraft({ subject: "Invoice\n42", body: "B", questions: [] }).subject,
    ).toBe("Invoice 42");
  });

  it("drops an invented Re: prefix on a new message", () => {
    expect(
      normaliseDraft({ subject: "Re: Invoice 42", body: "B", questions: [] }).subject,
    ).toBe("Invoice 42");
  });

  it("keeps Re: when the draft is a reply", () => {
    expect(
      normaliseDraft(
        { subject: "Re: Invoice 42", body: "B", questions: [] },
        { isReply: true },
      ).subject,
    ).toBe("Re: Invoice 42");
  });

  it("keeps a subject that is only the prefix", () => {
    expect(
      normaliseDraft({ subject: "Re:", body: "B", questions: [] }).subject,
    ).toBe("Re:");
  });

  it("drops blank questions", () => {
    expect(
      normaliseDraft({ subject: "S", body: "B", questions: [" ", "Due date?"] })
        .questions,
    ).toEqual(["Due date?"]);
  });

  it("caps an absurd subject length", () => {
    const subject = normaliseDraft({
      subject: "x".repeat(500),
      body: "B",
      questions: [],
    }).subject;
    expect(subject).toHaveLength(200);
  });
});
