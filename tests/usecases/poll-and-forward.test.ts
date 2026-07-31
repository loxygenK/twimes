import { describe, expect, it } from "vitest";

import { createTwimesRouting, type TwimesConfig } from "../../src/config";
import type { SourceAuthorization } from "../../src/domain/oauth";
import type { DiscordMessenger } from "../../src/services/discord-messenger";
import type { SourceStateStore } from "../../src/state/source-state";
import {
  pollAndForward,
  type PollEvent,
  type TwitterPollingClient,
} from "../../src/usecases/poll-and-forward";

const NOW = 1_800_000_000_000;

describe("pollAndForward", () => {
  it("uses each source client once, sorts by ID, filters old posts, and checkpoints before sends", async () => {
    const events: string[] = [];
    const state = createState({
      authorizations: {
        alpha: authorization("alpha-user"),
        beta: authorization("beta-user"),
      },
      lastSeenIds: { alpha: "10", beta: "20" },
      events,
    });
    const clients = {
      alpha: createTwitter({ posts: [{ id: "12" }, { id: "10" }, { id: "11" }] }),
      beta: createTwitter({ posts: [{ id: "21" }] }),
    };
    const discord = createDiscord({ events });

    await runPoll({
      clients,
      config: {
        sources: {
          alpha: { handle: "alpha_handle" },
          beta: { handle: "beta_handle" },
        },
        destinations: [
          { channelId: "1001", sourceIds: ["alpha", "beta"] },
          { channelId: "1002", sourceIds: ["alpha"] },
        ],
      },
      discord,
      state,
    });

    expect(clients.alpha.listCalls).toEqual([
      { accessToken: "access-alpha-user", maxResults: 100, sinceId: "10", userId: "alpha-user" },
    ]);
    expect(clients.beta.listCalls).toEqual([
      { accessToken: "access-beta-user", maxResults: 100, sinceId: "20", userId: "beta-user" },
    ]);
    expect(discord.calls).toEqual([
      ["1001", "https://fxtwitter.com/alpha_handle/status/11"],
      ["1002", "https://fxtwitter.com/alpha_handle/status/11"],
      ["1001", "https://fxtwitter.com/alpha_handle/status/12"],
      ["1002", "https://fxtwitter.com/alpha_handle/status/12"],
      ["1001", "https://fxtwitter.com/beta_handle/status/21"],
    ]);
    expect(state.lastSeenIds).toEqual({ alpha: "12", beta: "21" });
    expect(events).toEqual([
      "checkpoint:alpha:12",
      "send:1001:11",
      "send:1002:11",
      "send:1001:12",
      "send:1002:12",
      "checkpoint:beta:21",
      "send:1001:21",
    ]);
  });

  it("silently initializes each source with five posts", async () => {
    const state = createState({ authorizations: { alpha: authorization("user") } });
    const twitter = createTwitter({ posts: [{ id: "3" }, { id: "5" }, { id: "4" }] });
    const discord = createDiscord();

    await runPoll({
      clients: { alpha: twitter },
      config: {
        sources: { alpha: { handle: "alpha" } },
        destinations: [{ channelId: "1001", sourceIds: ["alpha"] }],
      },
      discord,
      state,
    });

    expect(twitter.listCalls[0]).toMatchObject({ maxResults: 5, sinceId: undefined });
    expect(state.lastSeenIds["alpha"]).toBe("5");
    expect(discord.calls).toEqual([]);
  });

  it("refreshes expiring tokens while preserving the authorized user ID", async () => {
    const state = createState({
      authorizations: {
        alpha: { ...authorization("original-user"), expiresAt: NOW + 60_000 },
      },
      lastSeenIds: { alpha: "10" },
    });
    const twitter = createTwitter({
      posts: [],
      refreshedTokens: {
        accessToken: "refreshed-access",
        expiresAt: NOW + 3_600_000,
        refreshToken: "refreshed-refresh",
        tokenType: "bearer",
      },
    });

    await runPoll({
      clients: { alpha: twitter },
      config: {
        sources: { alpha: { handle: "alpha" } },
        destinations: [{ channelId: "1001", sourceIds: ["alpha"] }],
      },
      state,
    });

    expect(twitter.refreshCalls).toEqual(["refresh-original-user"]);
    expect(state.authorizations["alpha"]).toEqual({
      accessToken: "refreshed-access",
      expiresAt: NOW + 3_600_000,
      refreshToken: "refreshed-refresh",
      tokenType: "bearer",
      userId: "original-user",
    });
    expect(twitter.listCalls[0]).toMatchObject({
      accessToken: "refreshed-access",
      userId: "original-user",
    });
  });

  it("does not overwrite a reauthorization that completes during token refresh", async () => {
    const state = createState({
      authorizations: {
        alpha: { ...authorization("original-user"), expiresAt: NOW },
      },
      lastSeenIds: { alpha: "10" },
    });
    const reauthorized = {
      ...authorization("original-user"),
      accessToken: "reauthorized-access",
      refreshToken: "reauthorized-refresh",
    };
    const twitter = createTwitter({
      onRefresh: async () => {
        await state.setAuthorization("alpha", reauthorized);
      },
      posts: [],
    });

    await runPoll({
      clients: { alpha: twitter },
      config: {
        sources: { alpha: { handle: "alpha" } },
        destinations: [{ channelId: "1001", sourceIds: ["alpha"] }],
      },
      state,
    });

    expect(state.authorizations["alpha"]).toEqual(reauthorized);
    expect(twitter.listCalls[0]).toMatchObject({
      accessToken: "reauthorized-access",
      userId: "original-user",
    });
  });

  it("continues after source and destination failures", async () => {
    const state = createState({
      authorizations: {
        destination_fails: authorization("destination-user"),
        source_fails: authorization("source-user"),
        succeeds: authorization("success-user"),
      },
      lastSeenIds: { destination_fails: "1", source_fails: "1", succeeds: "1" },
    });
    const discord = createDiscord({ failChannelId: "1001" });
    const records: PollEvent[] = [];

    await runPoll({
      clients: {
        destination_fails: createTwitter({ posts: [{ id: "2" }] }),
        source_fails: createTwitter({ error: new Error("sanitized X failure") }),
        succeeds: createTwitter({ posts: [{ id: "2" }] }),
      },
      config: {
        sources: {
          destination_fails: { handle: "destination" },
          source_fails: { handle: "source" },
          succeeds: { handle: "success" },
        },
        destinations: [
          { channelId: "1001", sourceIds: ["destination_fails"] },
          {
            channelId: "1002",
            sourceIds: ["destination_fails", "source_fails", "succeeds"],
          },
        ],
      },
      discord,
      recordEvent: (event) => records.push(event),
      state,
    });

    expect(discord.calls).toEqual([
      ["1001", "https://fxtwitter.com/destination/status/2"],
      ["1002", "https://fxtwitter.com/destination/status/2"],
      ["1002", "https://fxtwitter.com/success/status/2"],
    ]);
    expect(records.some((record) => record.event === "discord.forward.failed")).toBe(true);
    expect(
      records.some(
        (record) => record.event === "poll.source.failed" && record.sourceId === "source_fails",
      ),
    ).toBe(true);
  });

  it("does not send when checkpoint persistence fails", async () => {
    const state = createState({
      authorizations: { alpha: authorization("user") },
      failCheckpointSourceId: "alpha",
      lastSeenIds: { alpha: "1" },
    });
    const discord = createDiscord();
    const records: PollEvent[] = [];

    await runPoll({
      clients: { alpha: createTwitter({ posts: [{ id: "2" }] }) },
      config: {
        sources: { alpha: { handle: "alpha" } },
        destinations: [{ channelId: "1001", sourceIds: ["alpha"] }],
      },
      discord,
      recordEvent: (event) => records.push(event),
      state,
    });

    expect(discord.calls).toEqual([]);
    expect(records.at(-1)).toMatchObject({ event: "poll.source.failed", sourceId: "alpha" });
  });
});

const runPoll = async (input: {
  clients: Record<string, FakeTwitter>;
  config: TwimesConfig;
  discord?: FakeDiscord;
  recordEvent?: (event: PollEvent) => void;
  state: FakeState;
}) => {
  await pollAndForward({
    createTwitterClient: (sourceId) => {
      const client = input.clients[sourceId];
      if (client === undefined) {
        throw new Error(`missing client: ${sourceId}`);
      }
      return client;
    },
    discord: input.discord ?? createDiscord(),
    now: () => NOW,
    recordEvent: input.recordEvent ?? (() => undefined),
    routing: createTwimesRouting(input.config),
    state: input.state,
  });
};

const authorization = (userId: string): SourceAuthorization => ({
  accessToken: `access-${userId}`,
  expiresAt: NOW + 3_600_000,
  refreshToken: `refresh-${userId}`,
  tokenType: "bearer",
  userId,
});

type FakeTwitter = TwitterPollingClient & {
  listCalls: Parameters<TwitterPollingClient["listUserPosts"]>[0][];
  refreshCalls: string[];
};

const createTwitter = (options: {
  error?: Error;
  onRefresh?: () => Promise<void> | void;
  posts?: Array<{ id: string }>;
  refreshedTokens?: Awaited<ReturnType<TwitterPollingClient["refreshTokens"]>>;
}): FakeTwitter => {
  const listCalls: FakeTwitter["listCalls"] = [];
  const refreshCalls: string[] = [];
  return {
    listCalls,
    refreshCalls,
    listUserPosts: async (request) => {
      listCalls.push(request);
      if (options.error !== undefined) {
        throw options.error;
      }
      return options.posts ?? [];
    },
    refreshTokens: async (refreshToken) => {
      refreshCalls.push(refreshToken);
      await options.onRefresh?.();
      return (
        options.refreshedTokens ?? {
          accessToken: "refreshed-access",
          expiresAt: NOW + 3_600_000,
          refreshToken: "refreshed-refresh",
          tokenType: "bearer",
        }
      );
    },
  };
};

type FakeDiscord = DiscordMessenger & {
  calls: Array<[string, string]>;
};

const createDiscord = (
  options: { events?: string[]; failChannelId?: string } = {},
): FakeDiscord => {
  const calls: Array<[string, string]> = [];
  return {
    calls,
    sendStatusUrl: async (channelId, url) => {
      calls.push([channelId, url]);
      options.events?.push(`send:${channelId}:${url.split("/").at(-1)}`);
      if (channelId === options.failChannelId) {
        throw new Error("Discord failed");
      }
    },
  };
};

type FakeState = SourceStateStore & {
  authorizations: Record<string, SourceAuthorization>;
  lastSeenIds: Record<string, string>;
};

const createState = (options: {
  authorizations?: Record<string, SourceAuthorization>;
  events?: string[];
  failCheckpointSourceId?: string;
  lastSeenIds?: Record<string, string>;
}): FakeState => {
  const state: FakeState = {
    authorizations: structuredClone(options.authorizations ?? {}),
    lastSeenIds: structuredClone(options.lastSeenIds ?? {}),
    clearOAuthSetupState: async () => undefined,
    getAuthorization: async (sourceId) => state.authorizations[sourceId],
    getLastSeenPostId: async (sourceId) => state.lastSeenIds[sourceId],
    getOAuthSetupState: async () => undefined,
    setAuthorization: async (sourceId, value) => {
      state.authorizations[sourceId] = structuredClone(value);
    },
    setLastSeenPostId: async (sourceId, postId) => {
      if (sourceId === options.failCheckpointSourceId) {
        throw new Error("checkpoint failed");
      }
      options.events?.push(`checkpoint:${sourceId}:${postId}`);
      state.lastSeenIds[sourceId] = postId;
    },
    setOAuthSetupState: async () => undefined,
  };
  return state;
};
