import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/server", () => ({ connection: async () => undefined }));

let nextId = 7;
const add = vi.fn(() => nextId++);
const list = vi.fn(() => [{ id: 7, pattern: "client@acme.com", mode: "exact", active: true }]);
const remove = vi.fn();
const record = vi.fn();

vi.mock("@/lib/container", () => ({
  getContainer: () => ({
    allowlist: { add, list, remove },
    audit: { record },
    config: { rateLimit: { requestsPerMinute: 60 } },
  }),
}));

const { GET, POST, DELETE } = await import("./route");

let counter = 0;

function post(body: unknown) {
  counter += 1;
  return new Request("http://localhost/api/allowlist", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-forwarded-for": `allowlist-${counter}`,
    },
    body: JSON.stringify(body),
  });
}

function get() {
  counter += 1;
  return new Request("http://localhost/api/allowlist", {
    headers: { "x-forwarded-for": `allowlist-get-${counter}` },
  });
}

function del(query: string) {
  counter += 1;
  return new Request(`http://localhost/api/allowlist${query}`, {
    method: "DELETE",
    headers: { "x-forwarded-for": `allowlist-del-${counter}` },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  nextId = 7;
});

describe("POST /api/allowlist", () => {
  it("allows one exact address, normalised", async () => {
    const response = await POST(post({ pattern: "Client@Acme.com" }));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(add).toHaveBeenCalledWith({ pattern: "client@acme.com", mode: "exact" });
    expect(body).toMatchObject({ pattern: "client@acme.com", mode: "exact" });
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({ action: "allowlist.added" }),
    );
  });

  it("allows a whole domain when asked", async () => {
    const response = await POST(post({ pattern: "acme.com", mode: "domain" }));

    expect(response.status).toBe(200);
    expect(add).toHaveBeenCalledWith({ pattern: "acme.com", mode: "domain" });
  });

  it("allows a batch in one request", async () => {
    const response = await POST(
      post({ patterns: ["a@acme.com", "B@Acme.com"], mode: "exact" }),
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(add).toHaveBeenCalledTimes(2);
    expect(add).toHaveBeenNthCalledWith(2, { pattern: "b@acme.com", mode: "exact" });
    expect(body.rules).toEqual([
      { id: 7, pattern: "a@acme.com", mode: "exact" },
      { id: 8, pattern: "b@acme.com", mode: "exact" },
    ]);
  });

  it("stores nothing when one pattern in a batch is invalid", async () => {
    const response = await POST(
      post({ patterns: ["a@acme.com", "not-an-address"], mode: "exact" }),
    );

    expect(response.status).toBe(422);
    expect(add).not.toHaveBeenCalled();
  });

  it("rejects a pattern that is not an address", async () => {
    const response = await POST(post({ pattern: "not-an-address" }));

    expect(response.status).toBe(422);
    expect(add).not.toHaveBeenCalled();
    expect((await response.json()).error).toMatch(/address/i);
  });

  it("rejects an unknown mode", async () => {
    const response = await POST(post({ pattern: "acme.com", mode: "wildcard" }));

    expect(response.status).toBe(422);
    expect(add).not.toHaveBeenCalled();
  });
});

describe("GET /api/allowlist", () => {
  it("lists the active rules", async () => {
    const response = await GET(get());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.rules).toEqual([
      { id: 7, pattern: "client@acme.com", mode: "exact", active: true },
    ]);
  });
});

describe("DELETE /api/allowlist", () => {
  it("removes one rule and audits it", async () => {
    const response = await DELETE(del("?id=7"));

    expect(response.status).toBe(200);
    expect(remove).toHaveBeenCalledWith(7);
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({ action: "allowlist.removed" }),
    );
  });

  it("refuses a missing or non-numeric id", async () => {
    const response = await DELETE(del("?id=abc"));

    expect(response.status).toBe(400);
    expect(remove).not.toHaveBeenCalled();
  });
});
