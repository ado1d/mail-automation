import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/server", () => ({ connection: async () => undefined }));

const upsert = vi.fn(async (input: { id: string }) => input.id);
const list = vi.fn(async () => [
  {
    id: 7,
    email: "client@acme.com",
    name: "Client",
    allowlisted: true,
    notes: null,
    lastContactedAt: new Date("2026-03-01T09:00:00Z"),
  },
]);
const findByEmail = vi.fn(async (email: string) =>
  email === "client@acme.com"
    ? {
        id: 7,
        email,
        name: "Client",
        allowlisted: true,
        notes: null,
        lastContactedAt: new Date("2026-03-01T09:00:00Z"),
      }
    : null,
);

vi.mock("@/lib/container", () => ({
  getContainer: () => ({
    contacts: { upsert, list, findByEmail },
    config: { rateLimit: { requestsPerMinute: 60 } },
  }),
}));

const { GET, POST } = await import("./route");

let counter = 0;

function post(body: unknown) {
  counter += 1;
  return new Request("http://localhost/api/contacts", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-forwarded-for": `contacts-post-${counter}`,
    },
    body: JSON.stringify(body),
  });
}

function get() {
  counter += 1;
  return new Request("http://localhost/api/contacts", {
    headers: { "x-forwarded-for": `contacts-get-${counter}` },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("POST /api/contacts", () => {
  it("returns a string id and saves the contact", async () => {
    const response = await POST(post({ email: "client@acme.com", name: "Client" }));
    const body = await response.json();

    expect(response.status).toBe(201);
    expect(typeof body.contact.id).toBe("string");
    expect(body.contact.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(upsert).toHaveBeenCalledTimes(1);
    expect(body.contact.email).toBe("client@acme.com");
  });
});

describe("GET /api/contacts", () => {
  it("lists contacts as an array", async () => {
    const response = await GET(get());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(Array.isArray(body.contacts)).toBe(true);
    expect(body.contacts[0]).toMatchObject({
      id: 7,
      email: "client@acme.com",
      allowlisted: true,
    });
  });
});