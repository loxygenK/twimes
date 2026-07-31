import { describe, expect, it, vi } from "vitest";

import type { OAuthSetupState, OAuthTokenSet, SourceAuthorization } from "../../src/domain/oauth";
import type { TwitterService } from "../../src/services/twitter";
import type { SourceStateStore } from "../../src/state/source-state";
import {
  completeOAuthSetup,
  OAuthSetupError,
  OAUTH_SETUP_TTL_MS,
  startOAuthSetup,
} from "../../src/usecases/oauth-setup";

const NOW = 1_800_000_000_000;
const SOURCE_ID = "su8ru_n";
const REDIRECT_URI = "https://twimes.example/setup/callback";
const EXPECTED_STATE = `${SOURCE_ID}.${"AA".repeat(21)}A`;

describe("startOAuthSetup", () => {
  it("source ID付きstateを生成し、source単位でsetup stateを保存する", async () => {
    const state = createStateStore();
    const twitter = createTwitter();

    const result = await startOAuthSetup({
      randomBytes: () => new Uint8Array(32),
      redirectUri: REDIRECT_URI,
      sourceId: SOURCE_ID,
      state,
      twitter,
    });

    expect(result).toEqual({ redirectUrl: "https://x.com/authorize" });
    expect(twitter.createAuthorizationRequest).toHaveBeenCalledWith({
      redirectUri: REDIRECT_URI,
      state: EXPECTED_STATE,
    });
    expect(await state.getOAuthSetupState(SOURCE_ID)).toEqual(
      setupState({ state: EXPECTED_STATE }),
    );
    expect(await state.getOAuthSetupState("su8ru_c")).toBeUndefined();
  });

  it("clientが異なるstateを返した場合は保存しない", async () => {
    const state = createStateStore();
    const twitter = createTwitter({ setupState: setupState({ state: "wrong.state" }) });

    await expect(
      startOAuthSetup({
        randomBytes: () => new Uint8Array(32),
        redirectUri: REDIRECT_URI,
        sourceId: SOURCE_ID,
        state,
        twitter,
      }),
    ).rejects.toThrow("inconsistent setup state");

    expect(await state.getOAuthSetupState(SOURCE_ID)).toBeUndefined();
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
      handle: "@su8ru_n",
      now: () => NOW,
      receivedState: setupState().state,
      redirectUri: REDIRECT_URI,
      resolveTwitter: () => twitter,
      sourceId: SOURCE_ID,
      state,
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

  it("再認可では保存済みuser IDを維持してtokenだけを更新する", async () => {
    const state = createStateStore({
      authorization: authorization({ accessToken: "old-access", userId: "42" }),
      setup: setupState(),
    });

    await completeOAuthSetup({
      authorizationDenied: false,
      code: "oauth-code",
      ensureAlarm: async () => undefined,
      handle: "su8ru_n",
      now: () => NOW,
      receivedState: setupState().state,
      redirectUri: REDIRECT_URI,
      resolveTwitter: () => createTwitter({ user: { id: "42", username: "su8ru_n" } }),
      sourceId: SOURCE_ID,
      state,
    });

    expect(await state.getAuthorization(SOURCE_ID)).toEqual({ ...tokenSet(), userId: "42" });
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
        resolveTwitter: () => twitter,
        sourceId: SOURCE_ID,
        state,
      }),
    ).rejects.toMatchObject(
      new OAuthSetupError("OAuth callback state is invalid", 400, "invalid_state"),
    );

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
        resolveTwitter: () => createTwitter(),
        sourceId: SOURCE_ID,
        state,
      }),
    ).rejects.toMatchObject(new OAuthSetupError("OAuth setup has expired", 400, "expired_state"));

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
      resolveTwitter: () => createTwitter(),
      sourceId: SOURCE_ID,
      state,
    };

    await expect(completeOAuthSetup(input)).rejects.toMatchObject({
      code: "authorization_denied",
    });
    await expect(completeOAuthSetup(input)).rejects.toMatchObject({ code: "invalid_state" });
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
        resolveTwitter: () => createTwitter({ user: { id: "42", username: "someone_else" } }),
        sourceId: SOURCE_ID,
        state,
      }),
    ).rejects.toMatchObject({ code: "invalid_account" });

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
        resolveTwitter: () => createTwitter({ user: { id: "84", username: "su8ru_n" } }),
        sourceId: SOURCE_ID,
        state,
      }),
    ).rejects.toMatchObject({ code: "invalid_account" });

    expect(await state.getAuthorization(SOURCE_ID)).toEqual(existing);
  });
});

type FakeTwitter = Pick<
  TwitterService,
  "createAuthorizationRequest" | "exchangeAuthorizationCode" | "getAuthenticatedUser"
>;

const createTwitter = (
  input: {
    setupState?: OAuthSetupState;
    user?: { id: string; username: string };
  } = {},
): FakeTwitter => ({
  createAuthorizationRequest: vi.fn(async ({ state }) => ({
    setupState: input.setupState ?? setupState({ state }),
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
  tokenType: "bearer",
  ...overrides,
});

const authorization = (overrides: Partial<SourceAuthorization> = {}): SourceAuthorization => ({
  ...tokenSet(),
  userId: "42",
  ...overrides,
});
