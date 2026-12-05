import type { TwimesCoordinator } from "./durable-objects/twimes-coordinator";

export type TwitterOAuthClientCredentials = {
  clientId: string;
  clientSecret: string;
};

export type TwitterOAuthClients = ReadonlyMap<string, unknown>;

export type Env = {
  DISCORD_BOT_TOKEN: string;
  OAUTH_SETUP_TOKEN: string;
  PUBLIC_ORIGIN: string;
  TWIMES_CONFIG: string;
  TWIMES_COORDINATOR: DurableObjectNamespace<TwimesCoordinator>;
  TWITTER_OAUTH_CLIENTS: string;
};

export const parseTwitterOAuthClients = (value: string): TwitterOAuthClients => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error("TWITTER_OAUTH_CLIENTS must be valid JSON");
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("TWITTER_OAUTH_CLIENTS must be a JSON object");
  }

  return new Map(Object.entries(parsed));
};

export const getTwitterOAuthClientCredentials = (
  clients: TwitterOAuthClients,
  sourceId: string,
): TwitterOAuthClientCredentials => {
  const value = clients.get(sourceId);
  if (value === undefined) {
    throw new Error(`Twitter OAuth client is not configured for source ${sourceId}`);
  }

  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    !("clientId" in value) ||
    typeof value.clientId !== "string" ||
    value.clientId.length === 0 ||
    !("clientSecret" in value) ||
    typeof value.clientSecret !== "string" ||
    value.clientSecret.length === 0
  ) {
    throw new Error(`Invalid Twitter OAuth client for source ${sourceId}`);
  }

  return {
    clientId: value.clientId,
    clientSecret: value.clientSecret,
  };
};
