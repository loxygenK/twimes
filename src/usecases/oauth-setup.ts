import type { SourceAuthorization } from "../domain/oauth";
import type { TwitterService } from "../services/twitter";
import type { SourceStateStore } from "../state/source-state";

export const OAUTH_SETUP_TTL_MS = 10 * 60 * 1000;

type OAuthSetupErrorCode =
  | "authorization_denied"
  | "authorization_unavailable"
  | "expired_state"
  | "invalid_account"
  | "invalid_callback"
  | "invalid_state";

export class OAuthSetupError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: OAuthSetupErrorCode,
  ) {
    super(message);
    this.name = "OAuthSetupError";
  }
}

export type OAuthSetupEvent =
  | {
      event: "oauth.setup.started";
      sourceId: string;
    }
  | {
      event: "oauth.setup.completed";
      sourceId: string;
      userId: string;
    }
  | {
      errorName: string;
      event: "oauth.setup.failed";
      message: string;
      sourceId?: string;
      stage: "callback" | "start";
    };

type OAuthSetupTwitter = Pick<
  TwitterService,
  "createAuthorizationRequest" | "exchangeAuthorizationCode" | "getAuthenticatedUser"
>;

type OAuthSetupStateStore = Pick<
  SourceStateStore,
  | "clearOAuthSetupState"
  | "getAuthorization"
  | "getOAuthSetupState"
  | "setAuthorization"
  | "setOAuthSetupState"
>;

export const startOAuthSetup = async (input: {
  randomBytes?: () => Uint8Array;
  recordEvent?: (event: OAuthSetupEvent) => void;
  redirectUri: string;
  sourceId: string;
  state: OAuthSetupStateStore;
  twitter: Pick<OAuthSetupTwitter, "createAuthorizationRequest">;
}): Promise<{ redirectUrl: string }> => {
  try {
    const randomBytes = input.randomBytes?.() ?? crypto.getRandomValues(new Uint8Array(32));
    if (randomBytes.byteLength !== 32) {
      throw new Error("OAuth state random source must return exactly 32 bytes");
    }

    const oauthState = `${input.sourceId}.${encodeBase64Url(randomBytes)}`;
    const authorizationRequest = await input.twitter.createAuthorizationRequest({
      redirectUri: input.redirectUri,
      state: oauthState,
    });

    if (authorizationRequest.setupState.state !== oauthState) {
      throw new Error("OAuth client returned an inconsistent setup state");
    }

    await input.state.setOAuthSetupState(input.sourceId, authorizationRequest.setupState);
    input.recordEvent?.({ event: "oauth.setup.started", sourceId: input.sourceId });

    return { redirectUrl: authorizationRequest.url };
  } catch (error) {
    recordFailure(input.recordEvent, input.sourceId, "start", error);
    throw error;
  }
};

export const completeOAuthSetup = async (input: {
  authorizationDenied: boolean;
  code: string | null;
  ensureAlarm: () => Promise<void>;
  handle: string;
  now?: () => number;
  receivedState: string;
  recordEvent?: (event: OAuthSetupEvent) => void;
  redirectUri: string;
  resolveTwitter: () => OAuthSetupTwitter | undefined;
  sourceId: string;
  state: OAuthSetupStateStore;
}): Promise<void> => {
  try {
    const setupState = await input.state.getOAuthSetupState(input.sourceId);
    if (setupState === undefined) {
      throw new OAuthSetupError("OAuth setup must be started again", 400, "invalid_state");
    }

    if (setupState.state !== input.receivedState) {
      throw new OAuthSetupError("OAuth callback state is invalid", 400, "invalid_state");
    }

    const now = input.now ?? Date.now;
    if (setupState.createdAt + OAUTH_SETUP_TTL_MS < now()) {
      await input.state.clearOAuthSetupState(input.sourceId);
      throw new OAuthSetupError("OAuth setup has expired", 400, "expired_state");
    }

    // A verified callback can only be used once, including denied and incomplete callbacks.
    await input.state.clearOAuthSetupState(input.sourceId);

    if (input.authorizationDenied) {
      throw new OAuthSetupError("OAuth authorization was denied", 400, "authorization_denied");
    }
    if (input.code === null || input.code.length === 0) {
      throw new OAuthSetupError("OAuth callback is incomplete", 400, "invalid_callback");
    }

    const twitter = input.resolveTwitter();
    if (twitter === undefined) {
      throw new OAuthSetupError(
        "OAuth client is not configured for this source",
        503,
        "authorization_unavailable",
      );
    }

    const tokens = await twitter.exchangeAuthorizationCode({
      code: input.code,
      codeVerifier: setupState.codeVerifier,
      redirectUri: input.redirectUri,
    });
    const authenticatedUser = await twitter.getAuthenticatedUser(tokens.accessToken);

    if (normalizeHandle(authenticatedUser.username) !== normalizeHandle(input.handle)) {
      throw new OAuthSetupError(
        "The authorized account does not match this source",
        400,
        "invalid_account",
      );
    }

    const currentAuthorization = await input.state.getAuthorization(input.sourceId);
    if (
      currentAuthorization !== undefined &&
      currentAuthorization.userId !== authenticatedUser.id
    ) {
      throw new OAuthSetupError(
        "This source is already bound to a different account",
        400,
        "invalid_account",
      );
    }

    const authorization: SourceAuthorization = {
      ...tokens,
      userId: currentAuthorization?.userId ?? authenticatedUser.id,
    };
    await input.state.setAuthorization(input.sourceId, authorization);
    await input.ensureAlarm();

    input.recordEvent?.({
      event: "oauth.setup.completed",
      sourceId: input.sourceId,
      userId: authorization.userId,
    });
  } catch (error) {
    recordFailure(input.recordEvent, input.sourceId, "callback", error);
    throw error;
  }
};

const normalizeHandle = (handle: string): string => handle.replace(/^@/, "").toLowerCase();

const encodeBase64Url = (bytes: Uint8Array): string => {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }

  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
};

const recordFailure = (
  recordEvent: ((event: OAuthSetupEvent) => void) | undefined,
  sourceId: string,
  stage: "callback" | "start",
  error: unknown,
): void => {
  recordEvent?.({
    errorName: error instanceof Error ? error.name : "Error",
    event: "oauth.setup.failed",
    message: "OAuth setup failed",
    sourceId,
    stage,
  });
};
