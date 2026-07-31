import type { OAuthSetupState, SourceAuthorization } from "../domain/oauth";

export type SourceStateStore = {
  getAuthorization: (sourceId: string) => Promise<SourceAuthorization | undefined>;
  setAuthorization: (sourceId: string, authorization: SourceAuthorization) => Promise<void>;
  getOAuthSetupState: (sourceId: string) => Promise<OAuthSetupState | undefined>;
  setOAuthSetupState: (sourceId: string, setupState: OAuthSetupState) => Promise<void>;
  clearOAuthSetupState: (sourceId: string) => Promise<void>;
  getLastSeenPostId: (sourceId: string) => Promise<string | undefined>;
  setLastSeenPostId: (sourceId: string, postId: string) => Promise<void>;
};

type SourceStateStorage = {
  get: (key: string) => Promise<unknown>;
  put: (key: string, value: unknown) => Promise<void>;
  delete: (key: string) => Promise<boolean>;
};

const sourceStateKey = (
  sourceId: string,
  state: "authorization" | "oauth-setup" | "last-seen-post-id",
): string => {
  return `sources:${sourceId}:${state}`;
};

export const createDurableObjectSourceStateStore = (
  storage: SourceStateStorage,
): SourceStateStore => {
  return {
    getAuthorization: async (sourceId) => {
      return (await storage.get(sourceStateKey(sourceId, "authorization"))) as
        | SourceAuthorization
        | undefined;
    },

    setAuthorization: async (sourceId, authorization) => {
      await storage.put(sourceStateKey(sourceId, "authorization"), authorization);
    },

    getOAuthSetupState: async (sourceId) => {
      return (await storage.get(sourceStateKey(sourceId, "oauth-setup"))) as
        | OAuthSetupState
        | undefined;
    },

    setOAuthSetupState: async (sourceId, setupState) => {
      await storage.put(sourceStateKey(sourceId, "oauth-setup"), setupState);
    },

    clearOAuthSetupState: async (sourceId) => {
      await storage.delete(sourceStateKey(sourceId, "oauth-setup"));
    },

    getLastSeenPostId: async (sourceId) => {
      return (await storage.get(sourceStateKey(sourceId, "last-seen-post-id"))) as
        | string
        | undefined;
    },

    setLastSeenPostId: async (sourceId, postId) => {
      await storage.put(sourceStateKey(sourceId, "last-seen-post-id"), postId);
    },
  };
};
