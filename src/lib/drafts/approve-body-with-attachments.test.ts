import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../config";
import { createDatabase } from "../db/client";
import { sqliteContext } from "../db/context";
import { createGmailProvider, type GmailApi } from "../mail/gmail";
import { generateKey } from "../security/crypto";
import { createAccountsRepo } from "../repos/accounts";
import { createAllowlistRepo } from "../repos/allowlist-rules";
import { createAuditRepo } from "../repos/audit";
import { createContactsRepo } from "../repos/contacts";
import { createMessagesRepo } from "../repos/messages";
import { createDraftsRepo } from "../repos/drafts";
import { createSendService } from "../send/service";
import { createBatchService } from "../documents/batch";
import { createDraftsService } from "./service";
import { toStoredAttachments } from "../mail/attachments";

const ACCOUNT_ID = "acc-1";
const NOW = new Date("2026-03-01T09:00:00Z");

const resume = {
  filename: "resume.pdf",
  mimeType: "application/pdf",
  content: Buffer.from("%PDF-1.4 resume bytes"),
};

const body = "Hi Sam,\n\nPlease find the invoice attached.\n\nThanks,\nOwner";

/**
 * Minimal multipart parser: returns the decoded text/plain part and the
 * attachment filenames, so the test checks what Gmail would actually receive
 * rather than trusting the builder's own test.
 */
function decodeRaw(raw: string): { text: string; filenames: string[] } {
  const mime = Buffer.from(raw, "base64url").toString("utf8");
  const boundary = mime.match(/boundary="([^"]+)"/)?.[1];
  if (!boundary) throw new Error("message is not multipart");

  // The outer header block must end before the first boundary; otherwise the
  // boundary and the text part's headers are read as outer headers and the
  // text part becomes preamble (delivered as attachment-only).
  const headerEnd = mime.indexOf("\r\n\r\n");
  if (headerEnd === -1) throw new Error("missing header/body separator");
  const headerBlock = mime.slice(0, headerEnd);
  if (
    headerBlock.includes(`--${boundary}`) ||
    headerBlock.includes("text/plain")
  ) {
    throw new Error(
      "multipart header block not separated from the first boundary",
    );
  }

  const text = mime
    .split(`--${boundary}`)
    .filter((part) => part.includes("Content-Type: text/plain"))
    .map((part) => part.split("\r\n\r\n")[1].trim())[0];

  const filenames = [...mime.matchAll(/filename="([^"]+)"/g)].map(
    (match) => match[1],
  );

  return {
    text: text ? Buffer.from(text, "base64").toString("utf8") : "",
    filenames,
  };
}

interface FakeGmail extends GmailApi {
  sentRaw: string[];
}

function fakeGmail(): FakeGmail {
  const sentRaw: string[] = [];
  return {
    sentRaw,
    users: {
      getProfile: vi.fn(async () => ({
        data: { emailAddress: "owner@gmail.com" },
      })),
      messages: {
        send: vi.fn(async (args: { requestBody: { raw: string } }) => {
          sentRaw.push(args.requestBody.raw);
          return { data: { id: "g-1", threadId: "t-1" } };
        }),
        list: vi.fn(async () => ({ data: { messages: [] } })),
        get: vi.fn(async () => ({ data: {} })),
      },
      drafts: {
        create: vi.fn(async () => ({
          data: { id: "d-1", message: { id: "m-1", threadId: "t-1" } },
        })),
      },
      threads: {
        get: vi.fn(async () => ({
          data: { id: "t-1", subject: "", messages: [] },
        })),
      },
    },
  } as unknown as FakeGmail;
}

function setup() {
  const handle = createDatabase(":memory:");
  const context = sqliteContext(handle.db);
  const key = generateKey();

  return (async () => {
    await createAccountsRepo(context, key).upsert({
      id: ACCOUNT_ID,
      email: "owner@gmail.com",
      refreshToken: "refresh",
      scopes: "gmail.send",
    });
    await createAllowlistRepo(context).add({
      pattern: "acme.com",
      mode: "domain",
    });

    const gmail = fakeGmail();
    const provider = createGmailProvider({ gmail, from: "owner@gmail.com" });
    const config = loadConfig({ MAIL_TOKEN_KEY: generateKey() });
    const messages = createMessagesRepo(context);
    const draftsRepo = createDraftsRepo(context);
    const allowlist = createAllowlistRepo(context);
    const contacts = createContactsRepo(context);
    const audit = createAuditRepo(context);

    const sendService = createSendService({
      config,
      accountId: ACCOUNT_ID,
      provider,
      messages,
      drafts: draftsRepo,
      allowlist,
      contacts,
      audit,
      now: () => NOW,
    });

    const draftsService = createDraftsService({
      config,
      accountId: ACCOUNT_ID,
      provider,
      messages,
      drafts: draftsRepo,
      allowlist,
      contacts,
      audit,
      now: () => NOW,
    });

    return {
      handle,
      gmail,
      provider,
      messages,
      draftsRepo,
      allowlist,
      contacts,
      audit,
      sendService,
      draftsService,
    };
  })();
}

describe("approving a draft with attachments", () => {
  let app: Awaited<ReturnType<typeof setup>>;

  beforeEach(async () => {
    app = await setup();
  });

  it("sends the body and the attachments when a held draft is approved", async () => {
    // A document draft that mentions the attachment: held for confirmation,
    // with the body and the file stored on the message row.
    const held = await app.sendService.send(
      {
        to: ["sam@acme.com"],
        subject: "Application",
        body,
        attachments: [resume],
      },
      { source: "document", confirmed: false },
    );

    expect(held.decision).toBe("draft");

    const record = await app.messages.findById(held.messageId);
    expect(record?.body).toBe(body);
    expect(record?.attachments).toHaveLength(1);

    const approved = await app.draftsService.approve(held.messageId);
    expect(approved.decision).toBe("send");

    expect(app.gmail.sentRaw).toHaveLength(1);
    const message = decodeRaw(app.gmail.sentRaw[0]);
    expect(message.text).toBe(body);
    expect(message.filenames).toContain("resume.pdf");
  });

  it("sends the personalized body through the document batch before approving", async () => {
    // A confirmed document batch to a recipient who is not allowlisted yet:
    // the batch creates a held draft with the personalised body and the
    // attachment, exactly like the Documents screen does when a rule holds it.
    const result = await createBatchService({
      config: loadConfig({ MAIL_TOKEN_KEY: generateKey() }),
      send: app.sendService,
    }).send({
      subject: "Application",
      body: "Hi {{name}},\n\nPlease find the invoice attached.",
      recipients: [{ email: "sam@outside.com", name: "Sam", note: "" }],
      attachments: [resume],
      confirmed: true,
    });

    expect(result.held).toBe(1);
    const messageId = result.results[0].messageId;
    expect(messageId).toBeTruthy();

    const record = await app.messages.findById(messageId!);
    expect(record?.body).toBe("Hi Sam,\n\nPlease find the invoice attached.");
    expect(record?.attachments).toHaveLength(1);

    await app.allowlist.add({ pattern: "outside.com", mode: "domain" });
    const approved = await app.draftsService.approve(messageId!);
    expect(approved.decision).toBe("send");

    const message = decodeRaw(app.gmail.sentRaw[0]);
    expect(message.text).toBe("Hi Sam,\n\nPlease find the invoice attached.");
    expect(message.filenames).toContain("resume.pdf");
  });

  it("keeps an edited body and the attachments when the draft is approved", async () => {
    const held = await app.sendService.send(
      {
        to: ["sam@acme.com"],
        subject: "Application",
        body,
        attachments: [resume],
      },
      { source: "document", confirmed: false },
    );

    const edited = await app.draftsService.edit(held.messageId, {
      subject: "Application (updated)",
      body: "Edited body that must survive approval.",
    });
    expect(edited.id).toBe(held.messageId);

    const approved = await app.draftsService.approve(held.messageId);
    expect(approved.decision).toBe("send");

    const message = decodeRaw(app.gmail.sentRaw[0]);
    expect(message.text).toBe("Edited body that must survive approval.");
    expect(message.filenames).toContain("resume.pdf");
  });

  it("sends non-ASCII bodies with attachments unchanged", async () => {
    const unicodeBody =
      "Grüße aus München — café\n\nBitte finden Sie die Rechnung anbei.\n\nTrès bonne journée 😊";

    const held = await app.sendService.send(
      {
        to: ["sam@acme.com"],
        subject: "Application",
        body: unicodeBody,
        attachments: [resume],
      },
      { source: "document", confirmed: false },
    );

    await app.draftsService.approve(held.messageId);

    const message = decodeRaw(app.gmail.sentRaw[0]);
    expect(message.text).toBe(unicodeBody);
    expect(message.filenames).toContain("resume.pdf");
  });

  it("sends a long body with attachments unchanged", async () => {
    const longBody = `${"Line of body text that is deliberately long enough to wrap several times.\n".repeat(500)}`;

    const held = await app.sendService.send(
      {
        to: ["sam@acme.com"],
        subject: "Application",
        body: longBody,
        attachments: [resume],
      },
      { source: "document", confirmed: false },
    );

    await app.draftsService.approve(held.messageId);

    const message = decodeRaw(app.gmail.sentRaw[0]);
    expect(message.text).toBe(longBody);
    expect(message.filenames).toContain("resume.pdf");
  });

  it("pushes a body-and-attachment draft to Gmail with both parts intact", async () => {
    const held = await app.sendService.send(
      {
        to: ["sam@acme.com"],
        subject: "Application",
        body,
        attachments: [resume],
      },
      { source: "document", confirmed: false },
    );

    await app.draftsService.pushToGmail(held.messageId);

    // createDraft sends the same encoded MIME as send; inspect the raw.
    const raw = vi.mocked(app.gmail.users.drafts.create).mock.calls[0][0]
      .requestBody.message.raw;
    const message = decodeRaw(raw);
    expect(message.text).toBe(body);
    expect(message.filenames).toContain("resume.pdf");
  });

  it("lists the body and attachments in the review queue", async () => {
    const held = await app.sendService.send(
      {
        to: ["sam@acme.com"],
        subject: "Application",
        body,
        attachments: [resume],
      },
      { source: "document", confirmed: false },
    );

    const listed = await app.draftsService.list();
    const item = listed.find((entry) => entry.id === held.messageId);

    expect(item).toBeDefined();
    expect(item?.body).toBe(body);
    expect(item?.attachments).toHaveLength(1);
    expect(item?.attachments[0]?.filename).toBe("resume.pdf");
  });

  it("asks for confirmation before sending an attachment-only draft with a whitespace body", async () => {
    const id = await app.messages.upsert({
      id: "whitespace-body",
      accountId: ACCOUNT_ID,
      to: ["sam@acme.com"],
      subject: "Application",
      body: "   \n\t ",
      attachments: toStoredAttachments([resume]),
      status: "draft",
      source: "document",
      idempotencyKey: "whitespace-body-key",
    });

    const result = await app.draftsService.approve(id);

    expect(result.decision).toBe("block");
    expect(result.requiresConfirmation).toBe(true);
    expect(result.reasons.map((reason) => reason.code)).toContain(
      "empty_body_confirmation_required",
    );
    expect(app.gmail.users.messages.send).not.toHaveBeenCalled();
  });

  it("sends an attachment-only draft when the operator confirms", async () => {
    const id = await app.messages.upsert({
      id: "whitespace-body-override",
      accountId: ACCOUNT_ID,
      to: ["sam@acme.com"],
      subject: "Application",
      body: "   \n\t ",
      attachments: toStoredAttachments([resume]),
      status: "draft",
      source: "document",
      idempotencyKey: "whitespace-body-override-key",
    });

    const result = await app.draftsService.approve(id, {
      acknowledgeEmptyBody: true,
    });

    expect(result.decision).toBe("send");
    expect(app.gmail.users.messages.send).toHaveBeenCalledTimes(1);

    const message = decodeRaw(app.gmail.sentRaw[0]);
    expect(message.text.trim()).toBe("");
    expect(message.filenames).toContain("resume.pdf");
  });

  it("keeps the body and attachments when only the subject is edited", async () => {
    const held = await app.sendService.send(
      {
        to: ["sam@acme.com"],
        subject: "Application",
        body,
        attachments: [resume],
      },
      { source: "document", confirmed: false },
    );

    await app.draftsService.edit(held.messageId, { subject: "Updated subject" });

    const approved = await app.draftsService.approve(held.messageId);
    expect(approved.decision).toBe("send");

    const message = decodeRaw(app.gmail.sentRaw[0]);
    expect(message.text).toBe(body);
    expect(message.filenames).toContain("resume.pdf");
  });

  it("keeps the body when there are several attachments", async () => {
    const note = {
      filename: "notes.txt",
      mimeType: "text/plain",
      content: Buffer.from("notes"),
    };

    const held = await app.sendService.send(
      {
        to: ["sam@acme.com"],
        subject: "Application",
        body,
        attachments: [resume, note],
      },
      { source: "document", confirmed: false },
    );

    expect(held.decision).toBe("draft");
    await app.draftsService.approve(held.messageId);

    const message = decodeRaw(app.gmail.sentRaw[0]);
    expect(message.text).toBe(body);
    expect(message.filenames).toEqual(
      expect.arrayContaining(["resume.pdf", "notes.txt"]),
    );
  });

  it("asks for confirmation before sending an attachment-only draft", async () => {
    // A corrupted/legacy row: the file is there, the text is not. It is held
    // for an explicit human confirmation rather than sent silently.
    const id = await app.messages.upsert({
      id: "attachment-only",
      accountId: ACCOUNT_ID,
      to: ["sam@acme.com"],
      subject: "Application",
      body: "",
      attachments: toStoredAttachments([resume]),
      status: "draft",
      source: "document",
      idempotencyKey: "attachment-only-key",
    });

    const result = await app.draftsService.approve(id);

    expect(result.decision).toBe("block");
    expect(result.requiresConfirmation).toBe(true);
    expect(result.reasons.map((reason) => reason.code)).toContain(
      "empty_body_confirmation_required",
    );
    expect(result.reasons[0]?.message).toMatch(/body/i);
    expect(app.gmail.users.messages.send).not.toHaveBeenCalled();
  });

  it("sends an attachment-only draft when the operator confirms", async () => {
    const id = await app.messages.upsert({
      id: "attachment-only-override",
      accountId: ACCOUNT_ID,
      to: ["sam@acme.com"],
      subject: "Application",
      body: "",
      attachments: toStoredAttachments([resume]),
      status: "draft",
      source: "document",
      idempotencyKey: "attachment-only-override-key",
    });

    const result = await app.draftsService.approve(id, {
      acknowledgeEmptyBody: true,
    });

    expect(result.decision).toBe("send");
    expect(app.gmail.users.messages.send).toHaveBeenCalledTimes(1);

    const message = decodeRaw(app.gmail.sentRaw[0]);
    expect(message.text.trim()).toBe("");
    expect(message.filenames).toContain("resume.pdf");
  });
});