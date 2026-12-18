import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/server", () => ({ connection: async () => undefined }));

const countByStatus = vi.fn(
  async (status: string) => ({ pending: 1, running: 2, done: 3, failed: 4 })[status as keyof Record<string, number>] ?? 0,
);

vi.mock("@/lib/container", () => ({
  getContainer: () => ({
    jobs: { countByStatus },
    config: { rateLimit: { requestsPerMinute: 60 } },
  }),
}));

const { GET } = await import("./route");

let counter = 0;

function get() {
  counter += 1;
  return new Request("http://localhost/api/scheduler/tick", {
    headers: { "x-forwarded-for": `scheduler-get-${counter}` },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("GET /api/scheduler/tick", () => {
  it("returns the queue counts as numbers", async () => {
    const response = await GET(get());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.queue).toEqual({ pending: 1, running: 2, done: 3, failed: 4 });
    for (const value of Object.values(body.queue)) {
      expect(typeof value).toBe("number");
    }
  });
});