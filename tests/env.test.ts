import { describe, expect, it } from "vitest";

import { getTwitterOAuthClientCredentials, parseTwitterOAuthClients } from "../src/env";

describe("Twitter OAuth client configuration", () => {
  it("resolves credentials by exact source ID", () => {
    const clients = parseTwitterOAuthClients(
      JSON.stringify({
        alpha: { clientId: "alpha-id", clientSecret: "alpha-secret" },
        beta: { clientId: "beta-id", clientSecret: "beta-secret" },
      }),
    );

    expect(getTwitterOAuthClientCredentials(clients, "alpha")).toEqual({
      clientId: "alpha-id",
      clientSecret: "alpha-secret",
    });
    expect(getTwitterOAuthClientCredentials(clients, "beta")).toEqual({
      clientId: "beta-id",
      clientSecret: "beta-secret",
    });
  });

  it("rejects malformed JSON and incomplete credentials", () => {
    expect(() => parseTwitterOAuthClients("not-json")).toThrow(
      "TWITTER_OAUTH_CLIENTS must be valid JSON",
    );
    expect(() => parseTwitterOAuthClients(JSON.stringify([]))).toThrow(
      "TWITTER_OAUTH_CLIENTS must be a JSON object",
    );
    const clients = parseTwitterOAuthClients(JSON.stringify({ alpha: { clientId: "alpha-id" } }));
    expect(() => getTwitterOAuthClientCredentials(clients, "alpha")).toThrow(
      "Invalid Twitter OAuth client for source alpha",
    );
  });

  it("fails only the requested source when credentials are missing", () => {
    const clients = parseTwitterOAuthClients(
      JSON.stringify({ alpha: { clientId: "alpha-id", clientSecret: "alpha-secret" } }),
    );

    expect(() => getTwitterOAuthClientCredentials(clients, "beta")).toThrow(
      "Twitter OAuth client is not configured for source beta",
    );
    expect(getTwitterOAuthClientCredentials(clients, "alpha").clientId).toBe("alpha-id");
  });

  it("does not let one invalid source prevent another source from resolving", () => {
    const clients = parseTwitterOAuthClients(
      JSON.stringify({
        alpha: { clientId: "alpha-id", clientSecret: "alpha-secret" },
        beta: { clientId: "beta-id" },
      }),
    );

    expect(getTwitterOAuthClientCredentials(clients, "alpha")).toEqual({
      clientId: "alpha-id",
      clientSecret: "alpha-secret",
    });
    expect(() => getTwitterOAuthClientCredentials(clients, "beta")).toThrow(
      "Invalid Twitter OAuth client for source beta",
    );
  });
});
