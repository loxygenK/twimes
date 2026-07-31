import { describe, expect, it, vi } from "vitest";

import type { OAuthSetupState, SourceAuthorization } from "../../src/domain/oauth";
import { createDurableObjectSourceStateStore } from "../../src/state/source-state";

describe("createDurableObjectSourceStateStore", () => {
  it("keeps authorization, setup state, and last seen ID separate for each source", async () => {
    const values = new Map<string, unknown>();
    const storage = createStorage(values);
    const store = createDurableObjectSourceStateStore(storage);
    const sourceAAuthorization = authorization("user-a", "access-a");
    const sourceBAuthorization = authorization("user-b", "access-b");
    const sourceASetup = setupState("state-a");
    const sourceBSetup = setupState("state-b");

    await store.setAuthorization("source-a", sourceAAuthorization);
    await store.setAuthorization("source-b", sourceBAuthorization);
    await store.setOAuthSetupState("source-a", sourceASetup);
    await store.setOAuthSetupState("source-b", sourceBSetup);
    await store.setLastSeenPostId("source-a", "101");
    await store.setLastSeenPostId("source-b", "202");

    await expect(store.getAuthorization("source-a")).resolves.toEqual(sourceAAuthorization);
    await expect(store.getAuthorization("source-b")).resolves.toEqual(sourceBAuthorization);
    await expect(store.getOAuthSetupState("source-a")).resolves.toEqual(sourceASetup);
    await expect(store.getOAuthSetupState("source-b")).resolves.toEqual(sourceBSetup);
    await expect(store.getLastSeenPostId("source-a")).resolves.toBe("101");
    await expect(store.getLastSeenPostId("source-b")).resolves.toBe("202");

    expect([...values.keys()].sort()).toEqual([
      "sources:source-a:authorization",
      "sources:source-a:last-seen-post-id",
      "sources:source-a:oauth-setup",
      "sources:source-b:authorization",
      "sources:source-b:last-seen-post-id",
      "sources:source-b:oauth-setup",
    ]);
  });

  it("clears only the setup state for the selected source", async () => {
    const values = new Map<string, unknown>([
      ["sources:source-a:oauth-setup", setupState("state-a")],
      ["sources:source-b:oauth-setup", setupState("state-b")],
      ["sources:source-a:authorization", authorization("user-a", "access-a")],
      ["sources:source-a:last-seen-post-id", "101"],
    ]);
    const storage = createStorage(values);
    const store = createDurableObjectSourceStateStore(storage);

    await store.clearOAuthSetupState("source-a");

    await expect(store.getOAuthSetupState("source-a")).resolves.toBeUndefined();
    await expect(store.getOAuthSetupState("source-b")).resolves.toEqual(setupState("state-b"));
    await expect(store.getAuthorization("source-a")).resolves.toEqual(
      authorization("user-a", "access-a"),
    );
    await expect(store.getLastSeenPostId("source-a")).resolves.toBe("101");
    expect(storage.delete).toHaveBeenCalledWith("sources:source-a:oauth-setup");
  });

  it("returns undefined before a source value is stored", async () => {
    const store = createDurableObjectSourceStateStore(createStorage(new Map()));

    await expect(store.getAuthorization("source-a")).resolves.toBeUndefined();
    await expect(store.getOAuthSetupState("source-a")).resolves.toBeUndefined();
    await expect(store.getLastSeenPostId("source-a")).resolves.toBeUndefined();
  });
});

const createStorage = (values: Map<string, unknown>) => {
  return {
    get: vi.fn(async (key: string): Promise<unknown> => values.get(key)),
    put: vi.fn(async (key: string, value: unknown): Promise<void> => {
      values.set(key, value);
    }),
    delete: vi.fn(async (key: string): Promise<boolean> => values.delete(key)),
  };
};

const authorization = (userId: string, accessToken: string): SourceAuthorization => ({
  userId,
  accessToken,
  refreshToken: `refresh-${userId}`,
  expiresAt: 1_800_000_000_000,
  tokenType: "bearer",
});

const setupState = (state: string): OAuthSetupState => ({
  state,
  codeVerifier: `verifier-${state}`,
  createdAt: 1_800_000_000_000,
});
