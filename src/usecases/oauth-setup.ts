import type { SourceAuthorization } from "../domain/oauth";
import type { TwitterService } from "../services/twitter";
import type { SourceStateStore } from "../state/source-state";

export const OAUTH_SETUP_TTL_MS = 10 * 60 * 1000;

export type OAuthSetupEvent =
  | {
      event: "oauth.setup.started";
      message: "OAuth setup started";
      sourceId: string;
    }
  | {
      event: "oauth.setup.completed";
      message: "OAuth setup completed";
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
  recordEvent?: (event: OAuthSetupEvent) => void;
  redirectUri: string;
  sourceId: string;
  state: OAuthSetupStateStore;
  twitter: Pick<OAuthSetupTwitter, "createAuthorizationRequest">;
}): Promise<{ redirectUrl: string }> => {
  try {
    const randomBytes = crypto.getRandomValues(new Uint8Array(32));
    const oauthState = `${input.sourceId}.${encodeBase64Url(randomBytes)}`;
    const authorizationRequest = await input.twitter.createAuthorizationRequest({
      redirectUri: input.redirectUri,
      state: oauthState,
    });

    await input.state.setOAuthSetupState(input.sourceId, authorizationRequest.setupState);
    input.recordEvent?.({
      event: "oauth.setup.started",
      message: "OAuth setup started",
      sourceId: input.sourceId,
    });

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
  sourceId: string;
  state: OAuthSetupStateStore;
  twitter: OAuthSetupTwitter | undefined;
}): Promise<void> => {
  try {
    const setupState = await input.state.getOAuthSetupState(input.sourceId);
    if (setupState === undefined) {
      throw new Error("OAuth setup must be started again");
    }

    if (setupState.state !== input.receivedState) {
      throw new Error("OAuth callback state is invalid");
    }

    const now = input.now ?? Date.now;
    if (setupState.createdAt + OAUTH_SETUP_TTL_MS < now()) {
      await input.state.clearOAuthSetupState(input.sourceId);
      throw new Error("OAuth setup has expired");
    }

    // A verified callback can only be used once, including denied and incomplete callbacks.
    await input.state.clearOAuthSetupState(input.sourceId);

    if (input.authorizationDenied) {
      throw new Error("OAuth authorization was denied");
    }
    if (input.code === null || input.code.length === 0) {
      throw new Error("OAuth callback is incomplete");
    }

    const twitter = input.twitter;
    if (twitter === undefined) {
      throw new Error("OAuth client is not configured for this source");
    }

    const tokens = await twitter.exchangeAuthorizationCode({
      code: input.code,
      codeVerifier: setupState.codeVerifier,
      redirectUri: input.redirectUri,
    });
    const authenticatedUser = await twitter.getAuthenticatedUser(tokens.accessToken);

    if (normalizeHandle(authenticatedUser.username) !== normalizeHandle(input.handle)) {
      throw new Error("The authorized account does not match this source");
    }

    const currentAuthorization = await input.state.getAuthorization(input.sourceId);
    if (
      currentAuthorization !== undefined &&
      currentAuthorization.userId !== authenticatedUser.id
    ) {
      throw new Error("This source is already bound to a different account");
    }

    const authorization: SourceAuthorization = {
      ...tokens,
      userId: authenticatedUser.id,
    };
    await input.state.setAuthorization(input.sourceId, authorization);
    await input.ensureAlarm();

    input.recordEvent?.({
      event: "oauth.setup.completed",
      message: "OAuth setup completed",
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
