import type { TwimesRouting } from "../config";
import type { OAuthTokenSet, SourceAuthorization } from "../domain/oauth";
import {
  buildPostEmbedUrl,
  comparePostIds,
  getLatestPostId,
  sortPostsAscending,
  type Post,
} from "../domain/post";
import type { DiscordMessenger } from "../services/discord-messenger";
import type { SourceStateStore } from "../state/source-state";

const REFRESH_BEFORE_MS = 60_000;

export type TwitterPollingClient = {
  listUserPosts: (options: {
    accessToken: string;
    maxResults: 5 | 100;
    sinceId?: string;
    userId: string;
  }) => Promise<Post[]>;
  refreshTokens: (refreshToken: string) => Promise<OAuthTokenSet>;
};

export type PollEvent = Record<string, unknown> & {
  event: string;
  sourceId: string;
};

export const pollAndForward = async (input: {
  createTwitterClient: (sourceId: string) => TwitterPollingClient;
  discord: DiscordMessenger;
  now: () => number;
  recordEvent?: (event: PollEvent) => void;
  routing: TwimesRouting;
  state: SourceStateStore;
}): Promise<void> => {
  const recordEvent = input.recordEvent ?? recordPollEvent;

  for (const sourceId of input.routing.sourceIds) {
    recordEvent({ event: "poll.source.started", sourceId });

    try {
      await pollSource({ ...input, recordEvent, sourceId });
    } catch (error) {
      recordEvent({
        errorMessage: error instanceof Error ? error.message : "Unknown polling error",
        errorName: error instanceof Error ? error.name : undefined,
        event: "poll.source.failed",
        sourceId,
      });
    }
  }
};

const pollSource = async (input: {
  createTwitterClient: (sourceId: string) => TwitterPollingClient;
  discord: DiscordMessenger;
  now: () => number;
  recordEvent: (event: PollEvent) => void;
  routing: TwimesRouting;
  sourceId: string;
  state: SourceStateStore;
}): Promise<void> => {
  const source = input.routing.sourcesById.get(input.sourceId);
  if (source === undefined) {
    throw new Error(`Source configuration was not found for ${input.sourceId}`);
  }

  const twitter = input.createTwitterClient(input.sourceId);
  let authorization = await input.state.getAuthorization(input.sourceId);
  if (authorization === undefined) {
    throw new Error(`OAuth authorization is not configured for source ${input.sourceId}`);
  }

  if (authorization.expiresAt <= input.now() + REFRESH_BEFORE_MS) {
    const authorizationBeforeRefresh = authorization;
    const refreshedTokens = await twitter.refreshTokens(authorization.refreshToken);
    const currentAuthorization = await input.state.getAuthorization(input.sourceId);
    if (currentAuthorization === undefined) {
      throw new Error(`OAuth authorization disappeared for source ${input.sourceId}`);
    }

    if (isSameAuthorization(currentAuthorization, authorizationBeforeRefresh)) {
      authorization = {
        ...refreshedTokens,
        userId: authorizationBeforeRefresh.userId,
      };
      await input.state.setAuthorization(input.sourceId, authorization);
    } else {
      authorization = currentAuthorization;
    }
  }

  const lastSeenId = await input.state.getLastSeenPostId(input.sourceId);
  const posts = await twitter.listUserPosts({
    accessToken: authorization.accessToken,
    maxResults: lastSeenId === undefined ? 5 : 100,
    sinceId: lastSeenId,
    userId: authorization.userId,
  });
  const eligiblePosts =
    lastSeenId === undefined
      ? posts
      : posts.filter((post) => comparePostIds(post.id, lastSeenId) > 0);
  const sortedPosts = sortPostsAscending(eligiblePosts);
  const nextLastSeenId = getLatestPostId(sortedPosts);

  input.recordEvent({
    eligibleCount: sortedPosts.length,
    event: "x.timeline.received",
    newestReturnedId: getLatestPostId(posts),
    oldestReturnedId: sortPostsAscending(posts)[0]?.id,
    returnedCount: posts.length,
    sinceId: lastSeenId,
    sourceId: input.sourceId,
    nextLastSeenId,
  });

  if (nextLastSeenId === undefined) {
    return;
  }

  await input.state.setLastSeenPostId(input.sourceId, nextLastSeenId);
  input.recordEvent({
    event: "poll.source.checkpointed",
    lastSeenPostId: nextLastSeenId,
    sourceId: input.sourceId,
  });

  if (lastSeenId === undefined) {
    return;
  }

  const channelIds = input.routing.channelIdsBySourceId.get(input.sourceId) ?? [];
  for (const post of sortedPosts) {
    const url = buildPostEmbedUrl(source.handle, post.id);
    for (const channelId of channelIds) {
      try {
        await input.discord.sendStatusUrl(channelId, url);
        input.recordEvent({
          channelId,
          event: "discord.forward.completed",
          postId: post.id,
          sourceId: input.sourceId,
        });
      } catch (error) {
        input.recordEvent({
          channelId,
          errorMessage: error instanceof Error ? error.message : "Unknown Discord error",
          errorName: error instanceof Error ? error.name : undefined,
          event: "discord.forward.failed",
          postId: post.id,
          sourceId: input.sourceId,
        });
      }
    }
  }
};

const isSameAuthorization = (left: SourceAuthorization, right: SourceAuthorization): boolean =>
  left.accessToken === right.accessToken &&
  left.refreshToken === right.refreshToken &&
  left.expiresAt === right.expiresAt &&
  left.scope === right.scope &&
  left.tokenType === right.tokenType &&
  left.userId === right.userId;

const recordPollEvent = (event: PollEvent): void => {
  const output = JSON.stringify({ ...event, service: "twimes" });
  if (event.event.endsWith(".failed")) {
    console.error(output);
    return;
  }
  console.log(output);
};
