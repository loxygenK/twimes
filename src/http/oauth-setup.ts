import type { TwitterService } from "../services/twitter";
import type { SourceStateStore } from "../state/source-state";
import { completeOAuthSetup, type OAuthSetupEvent, startOAuthSetup } from "../usecases/oauth-setup";

const CALLBACK_PATH = "/setup/callback";
const FORM_PATH = "/setup";
const MAX_FORM_BODY_BYTES = 4_096;
const START_PATH = "/setup/start";

const SECURITY_HEADERS = {
  "cache-control": "no-store, max-age=0",
  "content-security-policy":
    "default-src 'none'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
} as const;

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
  randomBytes?: () => Uint8Array;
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

    return secureResponse("Not found", { status: 404 });
  };
};

const assertPublicOrigin = (value: string): void => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("PUBLIC_ORIGIN must be a valid origin");
  }

  if (url.origin !== value) {
    throw new Error("PUBLIC_ORIGIN must contain only an origin without a trailing slash");
  }

  if (url.protocol === "https:") {
    return;
  }

  if (url.protocol === "http:" && isLoopbackHostname(url.hostname)) {
    return;
  }

  throw new Error("PUBLIC_ORIGIN must use HTTPS except for local loopback development");
};

const isLoopbackHostname = (hostname: string): boolean =>
  hostname === "localhost" ||
  hostname.endsWith(".localhost") ||
  hostname === "[::1]" ||
  /^127(?:\.\d{1,3}){3}$/.test(hostname);

const handleStart = async (
  request: Request,
  options: OAuthSetupHandlerOptions,
  redirectUri: string,
): Promise<Response> => {
  const contentType = request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (contentType !== "application/x-www-form-urlencoded") {
    recordHttpFailure(options.recordEvent, "start");
    return htmlResponse(renderErrorPage("Form submission is invalid."), 415);
  }

  if (request.headers.get("origin") !== options.publicOrigin) {
    recordHttpFailure(options.recordEvent, "start");
    return htmlResponse(renderErrorPage("Form origin is invalid."), 403);
  }

  let bodyText: string;
  try {
    bodyText = await readLimitedBody(request, MAX_FORM_BODY_BYTES);
  } catch (error) {
    if (error instanceof FormBodyTooLargeError) {
      recordHttpFailure(options.recordEvent, "start");
      return htmlResponse(renderErrorPage("Form submission is too large."), 413);
    }
    throw error;
  }

  const body = new URLSearchParams(bodyText);
  const sourceIds = body.getAll("sourceId");
  const setupTokens = body.getAll("setupToken");
  const sourceId = sourceIds.length === 1 ? sourceIds[0]! : null;
  const setupToken = setupTokens.length === 1 ? setupTokens[0]! : null;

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
      randomBytes: options.randomBytes,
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
  const states = url.searchParams.getAll("state");
  const receivedState = states.length === 1 ? states[0]! : null;
  const sourceId = receivedState === null ? null : extractSourceId(receivedState);
  const source =
    sourceId !== null && Object.hasOwn(options.sources, sourceId)
      ? options.sources[sourceId]
      : undefined;

  if (receivedState === null || sourceId === null || source === undefined) {
    recordHttpFailure(options.recordEvent, "callback");
    return setupResultRedirect("error");
  }

  const codes = url.searchParams.getAll("code");
  const code = codes.length === 1 ? codes[0]! : null;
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
      resolveTwitter: () => options.twitterClients[sourceId],
      sourceId,
      state: options.state,
    });
    return setupResultRedirect("connected", sourceId);
  } catch {
    // The use case records a sanitized event. Callback secrets and provider errors stay private.
    return setupResultRedirect("error", sourceId);
  }
};

const extractSourceId = (state: string): string | null => {
  const separatorIndex = state.indexOf(".");
  if (separatorIndex <= 0 || separatorIndex === state.length - 1) {
    return null;
  }

  const sourceId = state.slice(0, separatorIndex);
  return /^[a-z0-9_-]+$/.test(sourceId) ? sourceId : null;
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

class FormBodyTooLargeError extends Error {}

const readLimitedBody = async (request: Request, maximumBytes: number): Promise<string> => {
  const contentLength = request.headers.get("content-length");
  if (contentLength !== null) {
    const declaredBytes = Number(contentLength);
    if (Number.isFinite(declaredBytes) && declaredBytes > maximumBytes) {
      throw new FormBodyTooLargeError();
    }
  }

  if (request.body === null) {
    return "";
  }

  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let body = "";
  let receivedBytes = 0;

  while (true) {
    const chunk = await reader.read();
    if (chunk.done) {
      return body + decoder.decode();
    }

    receivedBytes += chunk.value.byteLength;
    if (receivedBytes > maximumBytes) {
      await reader.cancel();
      throw new FormBodyTooLargeError();
    }
    body += decoder.decode(chunk.value, { stream: true });
  }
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
      <label>Source <select name="sourceId" required>${sourceOptions}</select></label>
      <label>Setup token <input name="setupToken" type="password" required></label>
      <button type="submit">Connect with X</button>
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
  secureResponse(body, {
    headers: { "content-type": "text/html; charset=utf-8" },
    status,
  });

const redirectResponse = (location: string): Response =>
  secureResponse(null, { headers: { location }, status: 303 });

const setupResultRedirect = (result: "connected" | "error", sourceId?: string): Response => {
  const query = new URLSearchParams({ result });
  if (sourceId !== undefined) {
    query.set("sourceId", sourceId);
  }
  return redirectResponse(`${FORM_PATH}?${query.toString()}`);
};

const secureResponse = (body: BodyInit | null, init: ResponseInit): Response => {
  const headers = new Headers(init.headers);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    headers.set(name, value);
  }
  return new Response(body, { ...init, headers });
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
