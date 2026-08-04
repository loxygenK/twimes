import { describe, expect, it, vi } from "vitest";

import type { OAuthSetupState, OAuthTokenSet, SourceAuthorization } from "../../src/domain/oauth";
import { createOAuthSetupHandler } from "../../src/http/oauth-setup";
import type { TwitterService } from "../../src/services/twitter";
import type { SourceStateStore } from "../../src/state/source-state";
import type { OAuthSetupEvent } from "../../src/usecases/oauth-setup";

const ORIGIN = "https://twimes.example";
const SOURCE_ID = "su8ru_n";
const SETUP_TOKEN = "private-setup-token";
const NOW = 1_800_000_000_000;

describe("createOAuthSetupHandler", () => {
  it("origin以外のPUBLIC_ORIGINを拒否する", () => {
    const publicOrigin = "https://twimes.example/";
    expect(() => createFixture({ publicOrigin })).toThrow(/PUBLIC_ORIGIN/);
  });

  it("空のOAUTH_SETUP_TOKENを拒否する", () => {
    expect(() => createFixture({ setupToken: "" })).toThrow("OAUTH_SETUP_TOKEN");
  });

  it("外部resourceを使わないformを返す", async () => {
    const { handler } = createFixture();

    const response = await handler(new Request(`${ORIGIN}/setup`));
    const body = await response.text();

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(body).toContain('<form action="/setup/start" method="post">');
    expect(body).toContain('<select name="sourceId">');
    expect(body).toContain('<input name="setupToken" type="password">');
    expect(body).toContain("<button>Connect with X</button>");
    expect(body).toContain("su8ru_n (@su8ru_n)");
    expect(body).not.toContain(SETUP_TOKEN);
  });

  it.each([
    {
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        origin: "https://evil.example",
      },
      name: "Origin不一致",
      status: 403,
    },
    {
      headers: { "content-type": "application/x-www-form-urlencoded", origin: ORIGIN },
      name: "setup token不一致",
      status: 401,
    },
  ])("$nameを認可開始前に拒否する", async ({ headers, status }) => {
    const { handler, state, twitter } = createFixture();
    const response = await handler(
      new Request(`${ORIGIN}/setup/start`, {
        body: new URLSearchParams({ sourceId: SOURCE_ID, setupToken: "wrong" }),
        headers,
        method: "POST",
      }),
    );

    expect(response.status).toBe(status);
    expect(await state.getOAuthSetupState(SOURCE_ID)).toBeUndefined();
    expect(twitter.createAuthorizationRequest).not.toHaveBeenCalled();
  });

  it("正しいformをsource用clientへ渡し、X認可画面へ303 redirectする", async () => {
    const { handler, state, twitter } = createFixture();

    const response = await handler(startRequest());

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("https://x.com/authorize");
    const authorizationRequest = vi.mocked(twitter.createAuthorizationRequest).mock.calls[0]?.[0];
    expect(authorizationRequest?.redirectUri).toBe(`${ORIGIN}/setup/callback`);
    expect(authorizationRequest?.state).toMatch(/^su8ru_n\.[A-Za-z0-9_-]{43}$/);
    expect((await state.getOAuthSetupState(SOURCE_ID))?.state).toBe(authorizationRequest?.state);
  });

  it("未知sourceとclient未設定sourceを拒否する", async () => {
    const fixture = createFixture({ includeTwitterClient: false });
    const unknownResponse = await fixture.handler(startRequest("unknown"));
    const missingClientResponse = await fixture.handler(startRequest(SOURCE_ID));

    expect(unknownResponse.status).toBe(400);
    expect(missingClientResponse.status).toBe(503);
    expect(await fixture.state.getOAuthSetupState(SOURCE_ID)).toBeUndefined();
  });

  it("callback成功時に認可を保存し、codeとstateを含まないsetup URLへ303 redirectする", async () => {
    const fixture = createFixture();
    await fixture.handler(startRequest());
    const state = (await fixture.state.getOAuthSetupState(SOURCE_ID))?.state;
    expect(state).toBeDefined();

    const response = await fixture.handler(
      new Request(
        `${ORIGIN}/setup/callback?code=secret-code&state=${encodeURIComponent(state ?? "")}`,
      ),
    );

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/setup?result=connected&sourceId=su8ru_n");
    expect(await fixture.state.getAuthorization(SOURCE_ID)).toEqual({
      ...tokenSet(),
      userId: "42",
    });
    expect(fixture.ensureAlarm).toHaveBeenCalledOnce();
  });

  it("callback失敗時もproviderの値を表示せずcleanなsetup URLへ戻す", async () => {
    const fixture = createFixture();
    const response = await fixture.handler(
      new Request(
        `${ORIGIN}/setup/callback?error=access_denied&error_description=provider-secret&state=unknown.secret-state`,
      ),
    );

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/setup?result=error");
  });

  it("setup結果表示へ任意query parameterを反映しない", async () => {
    const { handler } = createFixture();
    const response = await handler(
      new Request(`${ORIGIN}/setup?result=%3Cscript%3Ealert(1)%3C%2Fscript%3E&sourceId=attacker`),
    );
    const body = await response.text();

    expect(body).not.toContain("alert(1)");
    expect(body).not.toContain("attacker");
  });
});

const startRequest = (sourceId = SOURCE_ID): Request =>
  new Request(`${ORIGIN}/setup/start`, {
    body: new URLSearchParams({ setupToken: SETUP_TOKEN, sourceId }),
    headers: { origin: ORIGIN },
    method: "POST",
  });

const createFixture = (
  input: { includeTwitterClient?: boolean; publicOrigin?: string; setupToken?: string } = {},
) => {
  const state = createStateStore();
  const twitter = createTwitter();
  const ensureAlarm = vi.fn(async () => undefined);
  const events: OAuthSetupEvent[] = [];
  const handler = createOAuthSetupHandler({
    ensureAlarm,
    now: () => NOW,
    publicOrigin: input.publicOrigin ?? ORIGIN,
    recordEvent: (event) => events.push(event),
    setupToken: input.setupToken ?? SETUP_TOKEN,
    sources: { [SOURCE_ID]: { handle: "su8ru_n" } },
    state,
    twitterClients: input.includeTwitterClient === false ? {} : { [SOURCE_ID]: twitter },
  });

  return { ensureAlarm, events, handler, state, twitter };
};

type FakeTwitter = Pick<
  TwitterService,
  "createAuthorizationRequest" | "exchangeAuthorizationCode" | "getAuthenticatedUser"
>;

const createTwitter = (): FakeTwitter => ({
  createAuthorizationRequest: vi.fn(async ({ state }) => ({
    setupState: { codeVerifier: "verifier", createdAt: NOW, state },
    url: "https://x.com/authorize",
  })),
  exchangeAuthorizationCode: vi.fn(async () => tokenSet()),
  getAuthenticatedUser: vi.fn(async () => ({ id: "42", username: "su8ru_n" })),
});

const createStateStore = (): SourceStateStore => {
  const authorizations = new Map<string, SourceAuthorization>();
  const setupStates = new Map<string, OAuthSetupState>();
  const lastSeenPostIds = new Map<string, string>();

  return {
    clearOAuthSetupState: async (sourceId) => {
      setupStates.delete(sourceId);
    },
    getAuthorization: async (sourceId) => authorizations.get(sourceId),
    getLastSeenPostId: async (sourceId) => lastSeenPostIds.get(sourceId),
    getOAuthSetupState: async (sourceId) => setupStates.get(sourceId),
    setAuthorization: async (sourceId, authorization) => {
      authorizations.set(sourceId, authorization);
    },
    setLastSeenPostId: async (sourceId, postId) => {
      lastSeenPostIds.set(sourceId, postId);
    },
    setOAuthSetupState: async (sourceId, setupState) => {
      setupStates.set(sourceId, setupState);
    },
  };
};

const tokenSet = (): OAuthTokenSet => ({
  accessToken: "access-token",
  expiresAt: NOW + 3_600_000,
  refreshToken: "refresh-token",
});
