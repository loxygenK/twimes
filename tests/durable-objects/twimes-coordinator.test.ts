import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Env } from "../../src/env";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class<Environment> {
    protected readonly ctx: DurableObjectState;
    protected readonly env: Environment;

    constructor(ctx: DurableObjectState, env: Environment) {
      this.ctx = ctx;
      this.env = env;
    }
  },
}));

const { TwimesCoordinator } = await import("../../src/durable-objects/twimes-coordinator");

describe("TwimesCoordinator", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "log").mockImplementation(() => undefined);
  });

  it("delegates setup routes to the OAuth handler", async () => {
    const { coordinator } = createCoordinator();

    const response = await coordinator.fetch(new Request("https://twimes.example.com/setup"));

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store, max-age=0");
    await expect(response.text()).resolves.toContain("Twimes OAuth setup");
  });

  it("does not expose the removed start route", async () => {
    const { coordinator } = createCoordinator();

    const response = await coordinator.fetch(
      new Request("https://twimes.example.com/start", { method: "POST" }),
    );

    expect(response.status).toBe(404);
  });

  it("schedules the next alarm before reading source state", async () => {
    const events: string[] = [];
    const { coordinator } = createCoordinator(events);

    await coordinator.alarm();

    expect(events[0]).toBe("setAlarm");
    expect(events.slice(1)).toEqual([
      "get:sources:su8ru_n:authorization",
      "get:sources:su8ru_c:authorization",
    ]);
  });
});

const createCoordinator = (events: string[] = []) => {
  const storage = {
    delete: vi.fn(async () => true),
    get: vi.fn(async (key: string) => {
      events.push(`get:${key}`);
      return undefined;
    }),
    getAlarm: vi.fn(async () => null),
    put: vi.fn(async () => undefined),
    setAlarm: vi.fn(async () => {
      events.push("setAlarm");
    }),
  };
  const ctx = { storage } as unknown as DurableObjectState;
  const env = {
    DISCORD_BOT_TOKEN: "discord-token",
    OAUTH_SETUP_TOKEN: "setup-token",
    PUBLIC_ORIGIN: "https://twimes.example.com",
    TWIMES_COORDINATOR: {},
    TWITTER_OAUTH_CLIENTS: JSON.stringify({
      su8ru_c: { clientId: "client-c", clientSecret: "secret-c" },
      su8ru_n: { clientId: "client-n", clientSecret: "secret-n" },
    }),
  } as unknown as Env;

  return {
    coordinator: new TwimesCoordinator(ctx, env),
    storage,
  };
};
