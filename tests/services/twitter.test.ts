import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createTwitterClient,
  TwitterApiError,
  type TwitterApiCallEvent,
} from "../../src/services/twitter";

describe("createTwitterClient", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("builds an OAuth authorization URL with the provided state and PKCE S256", async () => {
    const client = createClient({ now: () => 1_000 });

    const request = await client.createAuthorizationRequest({
      redirectUri: "https://example.com/setup/callback",
      state: "source-a.random-state",
    });
    const url = new URL(request.url);

    expect(url.origin + url.pathname).toBe("https://x.com/i/oauth2/authorize");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("client_id")).toBe("client-id");
    expect(url.searchParams.get("redirect_uri")).toBe("https://example.com/setup/callback");
    expect(url.searchParams.get("scope")).toBe("tweet.read users.read offline.access");
    expect(url.searchParams.get("state")).toBe("source-a.random-state");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(request.setupState).toEqual({
      codeVerifier: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      createdAt: 1_000,
      state: "source-a.random-state",
    });
  });

  it("exchanges an authorization code as a confidential client", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      tokenResponse(),
    );
    const client = createClient({ fetch: fetchMock as typeof fetch, now: () => 1_000 });

    await expect(
      client.exchangeAuthorizationCode({
        code: "authorization-code",
        codeVerifier: "code-verifier",
        redirectUri: "https://example.com/setup/callback",
      }),
    ).resolves.toEqual({
      accessToken: "access-token",
      expiresAt: 7_201_000,
      refreshToken: "refresh-token",
      scope: "tweet.read users.read offline.access",
      tokenType: "bearer",
    });

    const [requestUrl, init] = fetchMock.mock.calls[0]!;
    expect(toRequestUrlString(requestUrl)).toBe("https://api.x.com/2/oauth2/token");
    expect(init?.method).toBe("POST");
    expect(init?.headers).toEqual({
      authorization: `Basic ${btoa("client-id:client-secret")}`,
      "content-type": "application/x-www-form-urlencoded",
    });
    const body = init?.body as URLSearchParams;
    expect(body.get("grant_type")).toBe("authorization_code");
    expect(body.get("code")).toBe("authorization-code");
    expect(body.get("code_verifier")).toBe("code-verifier");
    expect(body.get("redirect_uri")).toBe("https://example.com/setup/callback");
  });

  it("refreshes tokens with Basic authentication", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      tokenResponse(),
    );
    const client = createClient({ fetch: fetchMock as typeof fetch });

    await client.refreshTokens("old-refresh-token");

    const [, init] = fetchMock.mock.calls[0]!;
    const body = init?.body as URLSearchParams;
    expect(init?.headers).toEqual({
      authorization: `Basic ${btoa("client-id:client-secret")}`,
      "content-type": "application/x-www-form-urlencoded",
    });
    expect(body.get("grant_type")).toBe("refresh_token");
    expect(body.get("refresh_token")).toBe("old-refresh-token");
  });

  it.each([
    ["empty access token", { access_token: "" }],
    ["missing refresh token", { refresh_token: undefined }],
    ["zero expiry", { expires_in: 0 }],
    ["non-finite expiry", { expires_in: Number.POSITIVE_INFINITY }],
    ["empty token type", { token_type: " " }],
  ])("rejects a token response with %s", async (_name, replacement) => {
    const body = {
      access_token: "access-token",
      expires_in: 7_200,
      refresh_token: "refresh-token",
      token_type: "bearer",
      ...replacement,
    };
    const client = createClient({ fetch: vi.fn(async () => jsonResponse(body)) as typeof fetch });

    await expect(client.refreshTokens("old-refresh-token")).rejects.toThrow(
      "X token response had an unexpected shape.",
    );
  });

  it("gets and validates the authenticated user", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      jsonResponse({ data: { id: "12345", username: "su8ru_n" } }),
    );
    const client = createClient({ fetch: fetchMock as typeof fetch });

    await expect(client.getAuthenticatedUser("access-token")).resolves.toEqual({
      id: "12345",
      username: "su8ru_n",
    });

    const [requestUrl, init] = fetchMock.mock.calls[0]!;
    expect(toRequestUrlString(requestUrl)).toBe("https://api.x.com/2/users/me");
    expect(init?.headers).toEqual({ authorization: "Bearer access-token" });
  });

  it.each([
    {},
    { data: {} },
    { data: { id: "", username: "su8ru_n" } },
    { data: { id: "12345", username: " " } },
  ])("rejects an invalid authenticated user response", async (body) => {
    const client = createClient({ fetch: vi.fn(async () => jsonResponse(body)) as typeof fetch });

    await expect(client.getAuthenticatedUser("access-token")).rejects.toThrow(
      "X authenticated user response had an unexpected shape.",
    );
  });

  it("requests the initial timeline with five results", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      jsonResponse({ data: [{ id: "12" }] }),
    );
    const client = createClient({ fetch: fetchMock as typeof fetch });

    await expect(
      client.listUserPosts({ accessToken: "access-token", maxResults: 5, userId: "user/id" }),
    ).resolves.toEqual([{ id: "12" }]);

    const [requestUrl, init] = fetchMock.mock.calls[0]!;
    const url = new URL(toRequestUrlString(requestUrl));
    expect(url.pathname).toBe("/2/users/user%2Fid/tweets");
    expect(url.searchParams.get("max_results")).toBe("5");
    expect(url.searchParams.has("since_id")).toBe(false);
    expect(init?.headers).toEqual({ authorization: "Bearer access-token" });
  });

  it("requests the incremental timeline with since_id and one hundred results", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      jsonResponse({ data: [{ id: "12" }, { id: "11" }] }),
    );
    const client = createClient({ fetch: fetchMock as typeof fetch });

    await expect(
      client.listUserPosts({
        accessToken: "access-token",
        maxResults: 100,
        sinceId: "10",
        userId: "12345",
      }),
    ).resolves.toEqual([{ id: "12" }, { id: "11" }]);

    const [requestUrl] = fetchMock.mock.calls[0]!;
    const url = new URL(toRequestUrlString(requestUrl));
    expect(url.searchParams.get("max_results")).toBe("100");
    expect(url.searchParams.get("since_id")).toBe("10");
  });

  it.each([
    { data: "not-an-array" },
    { data: [{}] },
    { data: [{ id: "" }] },
    { data: [{ id: "not-a-post-id" }] },
  ])("rejects an invalid timeline response", async (body) => {
    const client = createClient({ fetch: vi.fn(async () => jsonResponse(body)) as typeof fetch });

    await expect(
      client.listUserPosts({ accessToken: "access-token", maxResults: 5, userId: "12345" }),
    ).rejects.toThrow();
  });

  it("returns an empty timeline when data is absent", async () => {
    const client = createClient({ fetch: vi.fn(async () => jsonResponse({})) as typeof fetch });

    await expect(
      client.listUserPosts({ accessToken: "access-token", maxResults: 5, userId: "12345" }),
    ).resolves.toEqual([]);
  });

  it("times out every external request after fifteen seconds", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) =>
        await new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          );
        }),
    );
    const client = createClient({ fetch: fetchMock as typeof fetch });

    const request = client.getAuthenticatedUser("access-token");
    const rejection = expect(request).rejects.toThrow(
      "X API get_authenticated_user request timed out.",
    );
    await vi.advanceTimersByTimeAsync(14_999);
    expect(fetchMock.mock.calls[0]![1]?.signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    await rejection;
    expect(fetchMock.mock.calls[0]![1]?.signal?.aborted).toBe(true);
  });

  it("keeps the timeout active while reading the response body", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = new ReadableStream({
        start(controller) {
          init?.signal?.addEventListener("abort", () => {
            controller.error(new DOMException("aborted", "AbortError"));
          });
        },
      });
      return new Response(body, {
        headers: { "content-type": "application/json" },
      });
    });
    const client = createClient({ fetch: fetchMock as typeof fetch });

    const request = client.getAuthenticatedUser("access-token");
    const rejection = expect(request).rejects.toThrow(
      "X API get_authenticated_user request timed out.",
    );
    await vi.advanceTimersByTimeAsync(15_000);

    await rejection;
    expect(fetchMock.mock.calls[0]![1]?.signal?.aborted).toBe(true);
  });

  it("does not expose an error response body or credentials in errors and records", async () => {
    const records: TwitterApiCallEvent[] = [];
    const fetchMock = vi.fn(
      async () =>
        new Response("secret response body access-token client-secret", {
          headers: { "x-transaction-id": "transaction-id" },
          status: 429,
        }),
    );
    const client = createClient({
      fetch: fetchMock as typeof fetch,
      recordApiCall: (event) => records.push(event),
    });

    const error = await client
      .listUserPosts({
        accessToken: "access-token",
        maxResults: 100,
        sinceId: "10",
        userId: "12345",
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(TwitterApiError);
    expect(error).toMatchObject({
      operation: "list_user_posts",
      requestId: "transaction-id",
      status: 429,
    });
    expect(String(error)).toBe(
      "TwitterApiError: X API list_user_posts request failed with status 429.",
    );
    expect(records).toEqual([
      expect.objectContaining({
        durationMs: expect.any(Number),
        endpoint: "/2/users/:id/tweets",
        errorMessage: "X API list_user_posts request failed with status 429.",
        errorName: "TwitterApiError",
        method: "GET",
        ok: false,
        operation: "list_user_posts",
        requestId: "transaction-id",
        sinceId: "10",
        status: 429,
      }),
    ]);
    const serialized = JSON.stringify({ error: String(error), records });
    expect(serialized).not.toContain("secret response body");
    expect(serialized).not.toContain("access-token");
    expect(serialized).not.toContain("client-secret");
  });

  it("sanitizes a thrown fetch error", async () => {
    const records: TwitterApiCallEvent[] = [];
    const client = createClient({
      fetch: vi.fn(async () => {
        throw new TypeError("network failed with access-token and secret response body");
      }) as typeof fetch,
      recordApiCall: (event) => records.push(event),
    });

    await expect(client.getAuthenticatedUser("access-token")).rejects.toThrow(
      "X API get_authenticated_user request failed.",
    );
    expect(JSON.stringify(records)).not.toContain("access-token");
    expect(JSON.stringify(records)).not.toContain("secret response body");
  });

  it("records operation, status, duration, request ID, and fetched count", async () => {
    let now = 1_000;
    const records: TwitterApiCallEvent[] = [];
    const client = createClient({
      fetch: vi.fn(async () => {
        now = 1_250;
        return jsonResponse(
          { data: [{ id: "12" }] },
          { headers: { "x-request-id": "request-id" } },
        );
      }) as typeof fetch,
      now: () => now,
      recordApiCall: (event) => records.push(event),
    });

    await client.listUserPosts({
      accessToken: "access-token",
      maxResults: 100,
      sinceId: "10",
      userId: "12345",
    });

    expect(records).toEqual([
      {
        durationMs: 250,
        endpoint: "/2/users/:id/tweets",
        event: "x_api_call",
        fetchedCount: 1,
        message: "X API call completed",
        method: "GET",
        ok: true,
        operation: "list_user_posts",
        requestId: "request-id",
        service: "x",
        sinceId: "10",
        status: 200,
      },
    ]);
  });

  it("rejects invalid JSON without including it in the error", async () => {
    const client = createClient({
      fetch: vi.fn(async () => new Response("access-token is not JSON")) as typeof fetch,
    });

    await expect(client.getAuthenticatedUser("access-token")).rejects.toThrow(
      "X user response was not valid JSON.",
    );
  });
});

const createClient = (
  overrides: Partial<Parameters<typeof createTwitterClient>[0]> = {},
): ReturnType<typeof createTwitterClient> => {
  return createTwitterClient({
    clientId: "client-id",
    clientSecret: "client-secret",
    fetch: vi.fn(async () => new Response()) as typeof fetch,
    ...overrides,
  });
};

const tokenResponse = (): Response => {
  return jsonResponse({
    access_token: "access-token",
    expires_in: 7_200,
    refresh_token: "refresh-token",
    scope: "tweet.read users.read offline.access",
    token_type: "bearer",
  });
};

const jsonResponse = (body: unknown, init?: ResponseInit): Response => {
  const headers = new Headers(init?.headers);
  if (!headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  return new Response(JSON.stringify(body), {
    ...init,
    headers,
  });
};

const toRequestUrlString = (request: RequestInfo | URL): string => {
  if (request instanceof URL) {
    return request.toString();
  }
  if (request instanceof Request) {
    return request.url;
  }
  return request;
};
