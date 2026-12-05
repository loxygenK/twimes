import type { TwitterService } from "../services/twitter";
import type { SourceStateStore } from "../state/source-state";
import { completeOAuthSetup, type OAuthSetupEvent, startOAuthSetup } from "../usecases/oauth-setup";

const CALLBACK_PATH = "/setup/callback";
const FORM_PATH = "/setup";
const START_PATH = "/setup/start";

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

export type OAuthSetupHandlerOptions = {
  ensureAlarm: () => Promise<void>;
  now?: () => number;
  publicOrigin: string;
  recordEvent?: (event: OAuthSetupEvent) => void;
  setupToken: string;
  sources: Readonly<Record<string, { handle: string }>>;
  state: OAuthSetupStateStore;
  twitterClients: Readonly<Record<string, OAuthSetupTwitter | undefined>>;
};

export const createOAuthSetupHandler = (
  options: OAuthSetupHandlerOptions,
): ((request: Request) => Promise<Response>) => {
  assertPublicOrigin(options.publicOrigin);
  if (typeof options.setupToken !== "string" || options.setupToken.length === 0) {
    throw new Error("OAUTH_SETUP_TOKEN must not be empty");
  }
  const redirectUri = `${options.publicOrigin}${CALLBACK_PATH}`;

  return async (request) => {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === FORM_PATH) {
      return htmlResponse(renderSetupForm(url, options.sources));
    }

    if (request.method === "POST" && url.pathname === START_PATH) {
      return await handleStart(request, options, redirectUri);
    }

    if (request.method === "GET" && url.pathname === CALLBACK_PATH) {
      return await handleCallback(url, options, redirectUri);
    }

    return new Response("Not found", { status: 404 });
  };
};

const assertPublicOrigin = (value: string): void => {
  const url = new URL(value);
  if (url.origin !== value) {
    throw new Error("PUBLIC_ORIGIN must contain only an origin without a trailing slash");
  }
};

const handleStart = async (
  request: Request,
  options: OAuthSetupHandlerOptions,
  redirectUri: string,
): Promise<Response> => {
  if (request.headers.get("origin") !== options.publicOrigin) {
    recordHttpFailure(options.recordEvent, "start");
    return htmlResponse(renderErrorPage("Form origin is invalid."), 403);
  }

  const body = new URLSearchParams(await request.text());
  const sourceId = body.get("sourceId");
  const setupToken = body.get("setupToken");

  if (!(await timingSafeTokenEqual(options.setupToken, setupToken ?? ""))) {
    recordHttpFailure(options.recordEvent, "start");
    return htmlResponse(renderErrorPage("Setup authentication failed."), 401);
  }

  if (sourceId === null || !Object.hasOwn(options.sources, sourceId)) {
    recordHttpFailure(options.recordEvent, "start");
    return htmlResponse(renderErrorPage("The selected source is invalid."), 400);
  }

  const twitter = options.twitterClients[sourceId];
  if (twitter === undefined) {
    recordHttpFailure(options.recordEvent, "start", sourceId);
    return htmlResponse(renderErrorPage("OAuth is not configured for this source."), 503);
  }

  try {
    const { redirectUrl } = await startOAuthSetup({
      recordEvent: options.recordEvent,
      redirectUri,
      sourceId,
      state: options.state,
      twitter,
    });
    return redirectResponse(redirectUrl);
  } catch {
    return htmlResponse(renderErrorPage("OAuth setup could not be started."), 502);
  }
};

const handleCallback = async (
  url: URL,
  options: OAuthSetupHandlerOptions,
  redirectUri: string,
): Promise<Response> => {
  const receivedState = url.searchParams.get("state");
  const sourceId = receivedState?.split(".", 1)[0] ?? null;
  const source =
    sourceId !== null && Object.hasOwn(options.sources, sourceId)
      ? options.sources[sourceId]
      : undefined;

  if (receivedState === null || sourceId === null || source === undefined) {
    recordHttpFailure(options.recordEvent, "callback");
    return setupResultRedirect("error");
  }

  const code = url.searchParams.get("code");
  const authorizationDenied = url.searchParams.has("error");

  try {
    await completeOAuthSetup({
      authorizationDenied,
      code,
      ensureAlarm: options.ensureAlarm,
      handle: source.handle,
      now: options.now,
      receivedState,
      recordEvent: options.recordEvent,
      redirectUri,
      sourceId,
      state: options.state,
      twitter: options.twitterClients[sourceId],
    });
    return setupResultRedirect("connected", sourceId);
  } catch {
    // The use case records a sanitized event. Callback secrets and provider errors stay private.
    return setupResultRedirect("error", sourceId);
  }
};

const timingSafeTokenEqual = async (expected: string, actual: string): Promise<boolean> => {
  const encoder = new TextEncoder();
  const [expectedDigest, actualDigest] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
    crypto.subtle.digest("SHA-256", encoder.encode(actual)),
  ]);
  const expectedBytes = new Uint8Array(expectedDigest);
  const actualBytes = new Uint8Array(actualDigest);
  let difference = 0;

  for (let index = 0; index < expectedBytes.length; index += 1) {
    difference |= expectedBytes[index]! ^ actualBytes[index]!;
  }

  return difference === 0;
};

const renderSetupForm = (
  url: URL,
  sources: Readonly<Record<string, { handle: string }>>,
): string => {
  const result = url.searchParams.get("result");
  const resultSourceId = url.searchParams.get("sourceId");
  const resultSource =
    resultSourceId !== null && Object.hasOwn(sources, resultSourceId)
      ? sources[resultSourceId]
      : undefined;
  const resultMessage =
    result === "connected" && resultSource !== undefined
      ? `<p>Connected ${escapeHtml(resultSourceId ?? "")} (@${escapeHtml(resultSource.handle)}).</p>`
      : result === "error"
        ? `<p>OAuth setup failed${resultSource === undefined ? "." : ` for ${escapeHtml(resultSourceId ?? "")}.`}</p>`
        : "";
  const sourceOptions = Object.entries(sources)
    .map(
      ([sourceId, source]) =>
        `<option value="${escapeHtml(sourceId)}">${escapeHtml(sourceId)} (@${escapeHtml(source.handle)})</option>`,
    )
    .join("");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Twimes OAuth setup</title>
</head>
<body>
  <main>
    <h1>Twimes OAuth setup</h1>
    ${resultMessage}
    <form action="${START_PATH}" method="post">
      <label>Source <select name="sourceId">${sourceOptions}</select></label>
      <label>Setup token <input name="setupToken" type="password"></label>
      <button>Connect with X</button>
    </form>
  </main>
</body>
</html>`;
};

const renderErrorPage = (message: string): string => `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Twimes OAuth setup</title></head>
<body><main><h1>OAuth setup error</h1><p>${escapeHtml(message)}</p></main></body>
</html>`;

const escapeHtml = (value: string): string =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");

const htmlResponse = (body: string, status = 200): Response =>
  new Response(body, {
    headers: { "content-type": "text/html; charset=utf-8" },
    status,
  });

const redirectResponse = (location: string): Response =>
  new Response(null, { headers: { location }, status: 303 });

const setupResultRedirect = (result: "connected" | "error", sourceId?: string): Response => {
  const query = new URLSearchParams({ result });
  if (sourceId !== undefined) {
    query.set("sourceId", sourceId);
  }
  return redirectResponse(`${FORM_PATH}?${query.toString()}`);
};

const recordHttpFailure = (
  recordEvent: ((event: OAuthSetupEvent) => void) | undefined,
  stage: "callback" | "start",
  sourceId?: string,
): void => {
  recordEvent?.({
    errorName: "OAuthSetupRequestError",
    event: "oauth.setup.failed",
    message: "OAuth setup failed",
    sourceId,
    stage,
  });
};
