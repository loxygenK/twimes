import { describe, expect, it, vi } from "vitest";

import type { Env } from "../src/env";
import { app } from "../src/index";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {},
}));

describe("worker routes", () => {
  it("returns ok from the health endpoint", async () => {
    const response = await app.request("/");

    expect(response.status).toBe(200);
    await expect(response.text()).resolves.toBe("ok");
  });

  it.each([
    ["GET", "/setup"],
    ["POST", "/setup/start"],
    ["GET", "/setup/callback?code=code&state=source.value"],
  ])("forwards %s %s to the coordinator", async (method, path) => {
    const coordinatorFetch = vi.fn(async (_request: Request) => {
      return new Response(null, { status: 204 });
    });
    const env = createFakeEnv(coordinatorFetch);

    const response = await app.request(path, { method }, env);

    expect(response.status).toBe(204);
    expect(coordinatorFetch).toHaveBeenCalledOnce();
    const forwardedRequest = coordinatorFetch.mock.calls[0]?.[0];
    expect(forwardedRequest?.method).toBe(method);
    expect(new URL(forwardedRequest?.url ?? "").pathname).toBe(
      new URL(path, "https://example.com").pathname,
    );
  });

  it.each([
    ["POST", "/start"],
    ["GET", "/start"],
    ["GET", "/alarm"],
    ["GET", "/auth/start"],
    ["GET", "/auth/callback"],
    ["POST", "/setup"],
  ])("does not expose %s %s", async (method, path) => {
    const coordinatorFetch = vi.fn(async (_request: Request) => {
      return new Response(null, { status: 204 });
    });
    const env = createFakeEnv(coordinatorFetch);

    const response = await app.request(path, { method }, env);

    expect(response.status).toBe(404);
    expect(coordinatorFetch).not.toHaveBeenCalled();
  });
});

const createFakeEnv = (coordinatorFetch: (request: Request) => Promise<Response>): Env => {
  const stub = { fetch: coordinatorFetch };
  const namespace = {
    get: vi.fn(() => stub),
    idFromName: vi.fn(() => ({ name: "default" })),
  };

  return {
    DISCORD_BOT_TOKEN: "discord-token",
    OAUTH_SETUP_TOKEN: "setup-token",
    PUBLIC_ORIGIN: "https://example.com",
    TWIMES_COORDINATOR: namespace,
    TWITTER_OAUTH_CLIENTS: "{}",
  } as unknown as Env;
};
