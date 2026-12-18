import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/server", () => ({ connection: async () => undefined }));

const list = vi.fn(async () => [
  { id: "camp-1", name: "October", status: "active", scheduleCron: null },
]);
const steps = vi.fn(async (campaignId: string) => [
  { id: "s1", campaignId, stepNo: 1, delayHours: 0, template: "First" },
]);
const enrollments = vi.fn(async (campaignId: string) => [
  { id: "e1", campaignId, contactId: "c1", nextRunAt: new Date(), state: "active" },
]);

vi.mock("@/lib/container", () => ({
  getContainer: () => ({
    campaigns: { list, steps, enrollments },
    config: { rateLimit: { requestsPerMinute: 60 } },
  }),
}));

const { GET } = await import("./route");

let counter = 0;

function get() {
  counter += 1;
  return new Request("http://localhost/api/campaigns", {
    headers: { "x-forwarded-for": `campaigns-get-${counter}` },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("GET /api/campaigns", () => {
  it("returns steps and enrollments as arrays, not promises", async () => {
    const response = await GET(get());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.campaigns).toHaveLength(1);
    expect(body.campaigns[0].steps).toEqual([
      { id: "s1", campaignId: "camp-1", stepNo: 1, delayHours: 0, template: "First" },
    ]);
    expect(body.campaigns[0].enrollments).toEqual([
      expect.objectContaining({ id: "e1", contactId: "c1" }),
    ]);
  });
});