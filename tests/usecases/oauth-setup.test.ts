import { describe, expect, it, vi } from "vitest";

import type { OAuthSetupState, OAuthTokenSet, SourceAuthorization } from "../../src/domain/oauth";
import type { TwitterService } from "../../src/services/twitter";
import type { SourceStateStore } from "../../src/state/source-state";
import {
  completeOAuthSetup,
  OAUTH_SETUP_TTL_MS,
  startOAuthSetup,
} from "../../src/usecases/oauth-setup";

const NOW = 1_800_000_000_000;
const SOURCE_ID = "su8ru_n";
const REDIRECT_URI = "https://twimes.example/setup/callback";
describe("startOAuthSetup", () => {
  it("source ID付きstateを生成し、source単位でsetup stateを保存する", async () => {
    const state = createStateStore();
    const twitter = createTwitter();

    const result = await startOAuthSetup({
      redirectUri: REDIRECT_URI,
      sourceId: SOURCE_ID,
      state,
      twitter,
    });

    expect(result).toEqual({ redirectUrl: "https://x.com/authorize" });
    const authorizationRequest = vi.mocked(twitter.createAuthorizationRequest).mock.calls[0]?.[0];
    expect(authorizationRequest?.redirectUri).toBe(REDIRECT_URI);
    expect(authorizationRequest?.state).toMatch(/^su8ru_n\.[A-Za-z0-9_-]{43}$/);
    expect((await state.getOAuthSetupState(SOURCE_ID))?.state).toBe(authorizationRequest?.state);
    expect(await state.getOAuthSetupState("su8ru_c")).toBeUndefined();
  });
});

describe("completeOAuthSetup", () => {
  it("codeを交換して認証ユーザーを照合し、認可情報を保存してalarmを開始する", async () => {
    const state = createStateStore({ setup: setupState() });
    const twitter = createTwitter({ user: { id: "42", username: "SU8RU_N" } });
    const ensureAlarm = vi.fn(async () => undefined);

    await completeOAuthSetup({
      authorizationDenied: false,
      code: "oauth-code",
      ensureAlarm,
      handle: "su8ru_n",
      now: () => NOW,
      receivedState: setupState().state,
      redirectUri: REDIRECT_URI,
      sourceId: SOURCE_ID,
      state,
      twitter,
    });

    expect(twitter.exchangeAuthorizationCode).toHaveBeenCalledWith({
      code: "oauth-code",
      codeVerifier: "verifier",
      redirectUri: REDIRECT_URI,
    });
    expect(twitter.getAuthenticatedUser).toHaveBeenCalledWith("new-access");
    expect(await state.getAuthorization(SOURCE_ID)).toEqual({
      ...tokenSet(),
      userId: "42",
    });
    expect(await state.getOAuthSetupState(SOURCE_ID)).toBeUndefined();
    expect(ensureAlarm).toHaveBeenCalledOnce();
  });

  it("state不一致はpending stateを消費しない", async () => {
    const state = createStateStore({ setup: setupState() });
    const twitter = createTwitter();

    await expect(
      completeOAuthSetup({
        authorizationDenied: false,
        code: "oauth-code",
        ensureAlarm: async () => undefined,
        handle: "su8ru_n",
        now: () => NOW,
        receivedState: "su8ru_n.tampered",
        redirectUri: REDIRECT_URI,
        sourceId: SOURCE_ID,
        state,
        twitter,
      }),
    ).rejects.toThrow("OAuth callback state is invalid");

    expect(await state.getOAuthSetupState(SOURCE_ID)).toEqual(setupState());
    expect(twitter.exchangeAuthorizationCode).not.toHaveBeenCalled();
  });

  it("期限切れstateを削除して拒否する", async () => {
    const state = createStateStore({
      setup: setupState({ createdAt: NOW - OAUTH_SETUP_TTL_MS - 1 }),
    });

    await expect(
      completeOAuthSetup({
        authorizationDenied: false,
        code: "oauth-code",
        ensureAlarm: async () => undefined,
        handle: "su8ru_n",
        now: () => NOW,
        receivedState: setupState().state,
        redirectUri: REDIRECT_URI,
        sourceId: SOURCE_ID,
        state,
        twitter: createTwitter(),
      }),
    ).rejects.toThrow("OAuth setup has expired");

    expect(await state.getOAuthSetupState(SOURCE_ID)).toBeUndefined();
  });

  it("認可拒否callbackはstateを一度だけ消費する", async () => {
    const state = createStateStore({ setup: setupState() });
    const input = {
      authorizationDenied: true,
      code: null,
      ensureAlarm: async () => undefined,
      handle: "su8ru_n",
      now: () => NOW,
      receivedState: setupState().state,
      redirectUri: REDIRECT_URI,
      sourceId: SOURCE_ID,
      state,
      twitter: createTwitter(),
    };

    await expect(completeOAuthSetup(input)).rejects.toThrow("OAuth authorization was denied");
    await expect(completeOAuthSetup(input)).rejects.toThrow("OAuth setup must be started again");
  });

  it("usernameが異なる場合は既存認可を変更しない", async () => {
    const existing = authorization({ accessToken: "old-access" });
    const state = createStateStore({ authorization: existing, setup: setupState() });

    await expect(
      completeOAuthSetup({
        authorizationDenied: false,
        code: "oauth-code",
        ensureAlarm: async () => undefined,
        handle: "su8ru_n",
        now: () => NOW,
        receivedState: setupState().state,
        redirectUri: REDIRECT_URI,
        sourceId: SOURCE_ID,
        state,
        twitter: createTwitter({ user: { id: "42", username: "someone_else" } }),
      }),
    ).rejects.toThrow("authorized account does not match");

    expect(await state.getAuthorization(SOURCE_ID)).toEqual(existing);
    expect(await state.getOAuthSetupState(SOURCE_ID)).toBeUndefined();
  });

  it("再認可でuser IDが異なる場合は既存認可を変更しない", async () => {
    const existing = authorization({ accessToken: "old-access", userId: "42" });
    const state = createStateStore({ authorization: existing, setup: setupState() });

    await expect(
      completeOAuthSetup({
        authorizationDenied: false,
        code: "oauth-code",
        ensureAlarm: async () => undefined,
        handle: "su8ru_n",
        now: () => NOW,
        receivedState: setupState().state,
        redirectUri: REDIRECT_URI,
        sourceId: SOURCE_ID,
        state,
        twitter: createTwitter({ user: { id: "84", username: "su8ru_n" } }),
      }),
    ).rejects.toThrow("already bound to a different account");

    expect(await state.getAuthorization(SOURCE_ID)).toEqual(existing);
  });
});

type FakeTwitter = Pick<
  TwitterService,
  "createAuthorizationRequest" | "exchangeAuthorizationCode" | "getAuthenticatedUser"
>;

const createTwitter = (
  input: {
    user?: { id: string; username: string };
  } = {},
): FakeTwitter => ({
  createAuthorizationRequest: vi.fn(async ({ state }) => ({
    setupState: setupState({ state }),
    url: "https://x.com/authorize",
  })),
  exchangeAuthorizationCode: vi.fn(async () => tokenSet()),
  getAuthenticatedUser: vi.fn(async () => input.user ?? { id: "42", username: "su8ru_n" }),
});

const createStateStore = (
  input: { authorization?: SourceAuthorization; setup?: OAuthSetupState } = {},
): SourceStateStore => {
  const authorizations = new Map<string, SourceAuthorization>();
  const setups = new Map<string, OAuthSetupState>();
  const lastSeenIds = new Map<string, string>();
  if (input.authorization !== undefined) authorizations.set(SOURCE_ID, input.authorization);
  if (input.setup !== undefined) setups.set(SOURCE_ID, input.setup);

  return {
    clearOAuthSetupState: async (sourceId) => {
      setups.delete(sourceId);
    },
    getAuthorization: async (sourceId) => authorizations.get(sourceId),
    getLastSeenPostId: async (sourceId) => lastSeenIds.get(sourceId),
    getOAuthSetupState: async (sourceId) => setups.get(sourceId),
    setAuthorization: async (sourceId, value) => {
      authorizations.set(sourceId, value);
    },
    setLastSeenPostId: async (sourceId, value) => {
      lastSeenIds.set(sourceId, value);
    },
    setOAuthSetupState: async (sourceId, value) => {
      setups.set(sourceId, value);
    },
  };
};

const setupState = (overrides: Partial<OAuthSetupState> = {}): OAuthSetupState => ({
  codeVerifier: "verifier",
  createdAt: NOW,
  state: `${SOURCE_ID}.oauth-state`,
  ...overrides,
});

const tokenSet = (overrides: Partial<OAuthTokenSet> = {}): OAuthTokenSet => ({
  accessToken: "new-access",
  expiresAt: NOW + 3_600_000,
  refreshToken: "new-refresh",
  ...overrides,
});

const authorization = (overrides: Partial<SourceAuthorization> = {}): SourceAuthorization => ({
  ...tokenSet(),
  userId: "42",
  ...overrides,
});
