import type { OAuthSetupState, OAuthTokenSet } from "../domain/oauth";
import { isValidPostId, type Post } from "../domain/post";

const AUTHORIZE_URL = "https://x.com/i/oauth2/authorize";
const TOKEN_URL = "https://api.x.com/2/oauth2/token";
const API_BASE_URL = "https://api.x.com";
const OAUTH_SCOPES = ["tweet.read", "users.read", "offline.access"] as const;
const REQUEST_TIMEOUT_MS = 15_000;

export type AuthenticatedUser = {
  id: string;
  username: string;
};

export type TwitterClientConfig = {
  clientId: string;
  clientSecret: string;
  fetch?: typeof fetch;
  now?: () => number;
  recordApiCall?: (event: TwitterApiCallEvent) => void;
};

export type AuthorizationRequest = {
  setupState: OAuthSetupState;
  url: string;
};

export type TwitterService = {
  createAuthorizationRequest: (options: {
    redirectUri: string;
    state: string;
  }) => Promise<AuthorizationRequest>;
  exchangeAuthorizationCode: (options: {
    code: string;
    codeVerifier: string;
    redirectUri: string;
  }) => Promise<OAuthTokenSet>;
  refreshTokens: (refreshToken: string) => Promise<OAuthTokenSet>;
  getAuthenticatedUser: (accessToken: string) => Promise<AuthenticatedUser>;
  listUserPosts: (options: {
    accessToken: string;
    maxResults: 5 | 100;
    sinceId?: string;
    userId: string;
  }) => Promise<Post[]>;
};

export type TwitterApiOperation =
  | "exchange_authorization_code"
  | "get_authenticated_user"
  | "list_user_posts"
  | "refresh_tokens";

export type TwitterApiCallEvent = {
  durationMs: number;
  endpoint: string;
  errorMessage?: string;
  errorName?: string;
  event: "x_api_call";
  fetchedCount?: number;
  message: string;
  method: "GET" | "POST";
  ok: boolean;
  operation: TwitterApiOperation;
  requestId?: string;
  service: "x";
  sinceId?: string;
  status?: number;
};

export class TwitterApiError extends Error {
  constructor(
    readonly operation: TwitterApiOperation,
    readonly status?: number,
    readonly requestId?: string,
    options?: { timeout?: boolean },
  ) {
    const reason = options?.timeout
      ? "timed out"
      : status === undefined
        ? "failed"
        : `failed with status ${status}`;
    super(`X API ${operation} request ${reason}.`);
    this.name = "TwitterApiError";
  }
}

type PendingTwitterResponse = {
  finish: () => void;
  requestId?: string;
  response: Response;
  signal: AbortSignal;
  startedAt: number;
};

export const createTwitterClient = (config: TwitterClientConfig): TwitterService => {
  const clientFetch = config.fetch ?? fetch;
  const now = config.now ?? Date.now;

  const recordApiCall = (
    event: Omit<TwitterApiCallEvent, "event" | "message" | "service">,
  ): void => {
    config.recordApiCall?.({
      event: "x_api_call",
      message: event.ok ? "X API call completed" : "X API call failed",
      service: "x",
      ...event,
    });
  };

  const fetchTwitterApi = async (input: {
    endpoint: string;
    init?: RequestInit;
    method: "GET" | "POST";
    operation: TwitterApiOperation;
    sinceId?: string;
    url: string | URL;
  }): Promise<PendingTwitterResponse> => {
    const startedAt = now();
    const abortController = new AbortController();
    const timeout = setTimeout(() => abortController.abort(), REQUEST_TIMEOUT_MS);
    const finish = (): void => clearTimeout(timeout);

    try {
      const response = await clientFetch(input.url, {
        ...input.init,
        signal: abortController.signal,
      });
      return {
        finish,
        requestId: getRequestId(response),
        response,
        signal: abortController.signal,
        startedAt,
      };
    } catch {
      finish();
      const timedOut = abortController.signal.aborted;
      const apiError = new TwitterApiError(input.operation, undefined, undefined, {
        timeout: timedOut,
      });
      recordApiCall({
        durationMs: now() - startedAt,
        endpoint: input.endpoint,
        errorMessage: apiError.message,
        errorName: apiError.name,
        method: input.method,
        ok: false,
        operation: input.operation,
        sinceId: input.sinceId,
      });
      throw apiError;
    }
  };

  const requestToken = async (input: {
    body: Record<string, string>;
    operation: Extract<TwitterApiOperation, "exchange_authorization_code" | "refresh_tokens">;
  }): Promise<OAuthTokenSet> => {
    const endpoint = "/2/oauth2/token";
    const method = "POST";
    const request = await fetchTwitterApi({
      endpoint,
      init: {
        body: new URLSearchParams(input.body),
        headers: {
          authorization: `Basic ${btoa(`${config.clientId}:${config.clientSecret}`)}`,
          "content-type": "application/x-www-form-urlencoded",
        },
        method,
      },
      method,
      operation: input.operation,
      url: TOKEN_URL,
    });

    try {
      if (!request.response.ok) {
        throwResponseError({
          durationMs: now() - request.startedAt,
          endpoint,
          method,
          operation: input.operation,
          recordApiCall,
          requestId: request.requestId,
          status: request.response.status,
        });
      }

      const tokenResponse = asTokenResponse(await readJson(request.response, "token"));
      const tokens = {
        accessToken: tokenResponse.access_token,
        expiresAt: now() + tokenResponse.expires_in * 1000,
        refreshToken: tokenResponse.refresh_token,
        scope: tokenResponse.scope,
        tokenType: tokenResponse.token_type,
      };
      recordApiCall({
        durationMs: now() - request.startedAt,
        endpoint,
        method,
        ok: true,
        operation: input.operation,
        requestId: request.requestId,
        status: request.response.status,
      });
      return tokens;
    } catch (error) {
      if (error instanceof TwitterApiError) {
        throw error;
      }
      throwIfResponseTimedOut({
        durationMs: now() - request.startedAt,
        endpoint,
        method,
        operation: input.operation,
        recordApiCall,
        request,
      });
      recordValidationError({
        durationMs: now() - request.startedAt,
        endpoint,
        error,
        method,
        operation: input.operation,
        recordApiCall,
        requestId: request.requestId,
        status: request.response.status,
      });
      throw error;
    } finally {
      request.finish();
    }
  };

  return {
    createAuthorizationRequest: async (options) => {
      const codeVerifier = randomBase64Url(32);
      const codeChallenge = await sha256Base64Url(codeVerifier);
      const url = new URL(AUTHORIZE_URL);
      url.searchParams.set("response_type", "code");
      url.searchParams.set("client_id", config.clientId);
      url.searchParams.set("redirect_uri", options.redirectUri);
      url.searchParams.set("scope", OAUTH_SCOPES.join(" "));
      url.searchParams.set("state", options.state);
      url.searchParams.set("code_challenge", codeChallenge);
      url.searchParams.set("code_challenge_method", "S256");

      return {
        setupState: {
          codeVerifier,
          createdAt: now(),
          state: options.state,
        },
        url: url.toString(),
      };
    },

    exchangeAuthorizationCode: async (options) => {
      return await requestToken({
        body: {
          code: options.code,
          code_verifier: options.codeVerifier,
          grant_type: "authorization_code",
          redirect_uri: options.redirectUri,
        },
        operation: "exchange_authorization_code",
      });
    },

    refreshTokens: async (refreshToken) => {
      return await requestToken({
        body: {
          grant_type: "refresh_token",
          refresh_token: refreshToken,
        },
        operation: "refresh_tokens",
      });
    },

    getAuthenticatedUser: async (accessToken) => {
      const endpoint = "/2/users/me";
      const method = "GET";
      const operation = "get_authenticated_user";
      const request = await fetchTwitterApi({
        endpoint,
        init: { headers: { authorization: `Bearer ${accessToken}` } },
        method,
        operation,
        url: new URL(endpoint, API_BASE_URL),
      });

      try {
        if (!request.response.ok) {
          throwResponseError({
            durationMs: now() - request.startedAt,
            endpoint,
            method,
            operation,
            recordApiCall,
            requestId: request.requestId,
            status: request.response.status,
          });
        }

        const user = asAuthenticatedUserResponse(await readJson(request.response, "user"));
        recordApiCall({
          durationMs: now() - request.startedAt,
          endpoint,
          method,
          ok: true,
          operation,
          requestId: request.requestId,
          status: request.response.status,
        });
        return user;
      } catch (error) {
        if (error instanceof TwitterApiError) {
          throw error;
        }
        throwIfResponseTimedOut({
          durationMs: now() - request.startedAt,
          endpoint,
          method,
          operation,
          recordApiCall,
          request,
        });
        recordValidationError({
          durationMs: now() - request.startedAt,
          endpoint,
          error,
          method,
          operation,
          recordApiCall,
          requestId: request.requestId,
          status: request.response.status,
        });
        throw error;
      } finally {
        request.finish();
      }
    },

    listUserPosts: async (options) => {
      const endpoint = "/2/users/:id/tweets";
      const method = "GET";
      const operation = "list_user_posts";
      const url = new URL(`/2/users/${encodeURIComponent(options.userId)}/tweets`, API_BASE_URL);
      url.searchParams.set("max_results", String(options.maxResults));
      if (options.sinceId !== undefined) {
        url.searchParams.set("since_id", options.sinceId);
      }

      const request = await fetchTwitterApi({
        endpoint,
        init: { headers: { authorization: `Bearer ${options.accessToken}` } },
        method,
        operation,
        sinceId: options.sinceId,
        url,
      });

      try {
        if (!request.response.ok) {
          throwResponseError({
            durationMs: now() - request.startedAt,
            endpoint,
            method,
            operation,
            recordApiCall,
            requestId: request.requestId,
            sinceId: options.sinceId,
            status: request.response.status,
          });
        }

        const posts = asTimelineResponse(await readJson(request.response, "timeline"));
        recordApiCall({
          durationMs: now() - request.startedAt,
          endpoint,
          fetchedCount: posts.length,
          method,
          ok: true,
          operation,
          requestId: request.requestId,
          sinceId: options.sinceId,
          status: request.response.status,
        });
        return posts;
      } catch (error) {
        if (error instanceof TwitterApiError) {
          throw error;
        }
        throwIfResponseTimedOut({
          durationMs: now() - request.startedAt,
          endpoint,
          method,
          operation,
          recordApiCall,
          request,
          sinceId: options.sinceId,
        });
        recordValidationError({
          durationMs: now() - request.startedAt,
          endpoint,
          error,
          method,
          operation,
          recordApiCall,
          requestId: request.requestId,
          sinceId: options.sinceId,
          status: request.response.status,
        });
        throw error;
      } finally {
        request.finish();
      }
    },
  };
};

type TokenResponse = {
  access_token: string;
  expires_in: number;
  refresh_token: string;
  scope?: string;
  token_type: string;
};

const asTokenResponse = (value: unknown): TokenResponse => {
  if (!isRecord(value)) {
    throw new Error("X token response was not an object.");
  }

  const accessToken = value["access_token"];
  const expiresIn = value["expires_in"];
  const refreshToken = value["refresh_token"];
  const scope = value["scope"];
  const tokenType = value["token_type"];

  if (
    !isNonEmptyString(accessToken) ||
    typeof expiresIn !== "number" ||
    !Number.isFinite(expiresIn) ||
    expiresIn <= 0 ||
    !isNonEmptyString(refreshToken) ||
    !isNonEmptyString(tokenType) ||
    (scope !== undefined && typeof scope !== "string")
  ) {
    throw new Error("X token response had an unexpected shape.");
  }

  return {
    access_token: accessToken,
    expires_in: expiresIn,
    refresh_token: refreshToken,
    scope,
    token_type: tokenType,
  };
};

const asAuthenticatedUserResponse = (value: unknown): AuthenticatedUser => {
  if (!isRecord(value) || !isRecord(value["data"])) {
    throw new Error("X authenticated user response had an unexpected shape.");
  }

  const id = value["data"]["id"];
  const username = value["data"]["username"];
  if (!isNonEmptyString(id) || !isNonEmptyString(username)) {
    throw new Error("X authenticated user response had an unexpected shape.");
  }

  return { id, username };
};

const asTimelineResponse = (value: unknown): Post[] => {
  if (!isRecord(value)) {
    throw new Error("X timeline response was not an object.");
  }

  const data = value["data"];
  if (data === undefined) {
    return [];
  }
  if (!Array.isArray(data)) {
    throw new Error("X timeline response data was not an array.");
  }

  return data.map((item) => {
    if (!isRecord(item) || !isValidPostId(item["id"])) {
      throw new Error("X timeline response post had an unexpected shape.");
    }
    return { id: item["id"] };
  });
};

const readJson = async (response: Response, responseName: string): Promise<unknown> => {
  try {
    return await response.json();
  } catch {
    throw new Error(`X ${responseName} response was not valid JSON.`);
  }
};

const throwIfResponseTimedOut = (input: {
  durationMs: number;
  endpoint: string;
  method: "GET" | "POST";
  operation: TwitterApiOperation;
  recordApiCall: (event: Omit<TwitterApiCallEvent, "event" | "message" | "service">) => void;
  request: PendingTwitterResponse;
  sinceId?: string;
}): void => {
  if (!input.request.signal.aborted) {
    return;
  }

  const error = new TwitterApiError(input.operation, undefined, input.request.requestId, {
    timeout: true,
  });
  input.recordApiCall({
    durationMs: input.durationMs,
    endpoint: input.endpoint,
    errorMessage: error.message,
    errorName: error.name,
    method: input.method,
    ok: false,
    operation: input.operation,
    requestId: input.request.requestId,
    sinceId: input.sinceId,
    status: input.request.response.status,
  });
  throw error;
};

const throwResponseError = (input: {
  durationMs: number;
  endpoint: string;
  method: "GET" | "POST";
  operation: TwitterApiOperation;
  recordApiCall: (event: Omit<TwitterApiCallEvent, "event" | "message" | "service">) => void;
  requestId?: string;
  sinceId?: string;
  status: number;
}): never => {
  const error = new TwitterApiError(input.operation, input.status, input.requestId);
  input.recordApiCall({
    durationMs: input.durationMs,
    endpoint: input.endpoint,
    errorMessage: error.message,
    errorName: error.name,
    method: input.method,
    ok: false,
    operation: input.operation,
    requestId: input.requestId,
    sinceId: input.sinceId,
    status: input.status,
  });
  throw error;
};

const recordValidationError = (input: {
  durationMs: number;
  endpoint: string;
  error: unknown;
  method: "GET" | "POST";
  operation: TwitterApiOperation;
  recordApiCall: (event: Omit<TwitterApiCallEvent, "event" | "message" | "service">) => void;
  requestId?: string;
  sinceId?: string;
  status: number;
}): void => {
  input.recordApiCall({
    durationMs: input.durationMs,
    endpoint: input.endpoint,
    errorMessage:
      input.error instanceof Error ? input.error.message : "X response validation failed.",
    errorName: input.error instanceof Error ? input.error.name : "Error",
    method: input.method,
    ok: false,
    operation: input.operation,
    requestId: input.requestId,
    sinceId: input.sinceId,
    status: input.status,
  });
};

const getRequestId = (response: Response): string | undefined => {
  return (
    response.headers.get("x-transaction-id") ?? response.headers.get("x-request-id") ?? undefined
  );
};

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === "object" && value !== null;
};

const isNonEmptyString = (value: unknown): value is string => {
  return typeof value === "string" && value.trim().length > 0;
};

const randomBase64Url = (byteLength: number): string => {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return base64UrlEncode(bytes);
};

const sha256Base64Url = async (value: string): Promise<string> => {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return base64UrlEncode(new Uint8Array(digest));
};

const base64UrlEncode = (bytes: Uint8Array): string => {
  const binary = String.fromCharCode(...bytes);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
};
