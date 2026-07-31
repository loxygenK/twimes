import { DurableObject } from "cloudflare:workers";

import { TWIMES_CONFIG, TWIMES_ROUTING } from "../config";
import { getTwitterOAuthClientCredentials, parseTwitterOAuthClients, type Env } from "../env";
import { createOAuthSetupHandler } from "../http/oauth-setup";
import { createDiscordMessenger } from "../services/discord-messenger";
import {
  createTwitterClient,
  type TwitterApiCallEvent,
  type TwitterService,
} from "../services/twitter";
import { createDurableObjectSourceStateStore } from "../state/source-state";
import { pollAndForward, type PollEvent } from "../usecases/poll-and-forward";

import { ensurePollingAlarm, runPollingAlarm } from "./alarm-scheduler";

export class TwimesCoordinator extends DurableObject<Env> {
  private readonly discord = createDiscordMessenger(this.env.DISCORD_BOT_TOKEN);
  private readonly state = createDurableObjectSourceStateStore(this.ctx.storage);
  private readonly twitterClients = createSourceTwitterClients(this.env.TWITTER_OAUTH_CLIENTS);
  private readonly oauthSetupHandler = createOAuthSetupHandler({
    ensureAlarm: async () => {
      await ensurePollingAlarm({ now: Date.now, storage: this.ctx.storage });
    },
    publicOrigin: this.env.PUBLIC_ORIGIN,
    recordEvent: recordStructuredEvent,
    setupToken: this.env.OAUTH_SETUP_TOKEN,
    sources: TWIMES_CONFIG.sources,
    state: this.state,
    twitterClients: this.twitterClients,
  });

  override async alarm(): Promise<void> {
    await runPollingAlarm({
      now: Date.now,
      poll: async () => {
        await pollAndForward({
          createTwitterClient: (sourceId) => {
            const twitter = this.twitterClients[sourceId];
            if (twitter === undefined) {
              throw new Error(`Twitter OAuth client is not configured for source ${sourceId}`);
            }
            return twitter;
          },
          discord: this.discord,
          now: Date.now,
          recordEvent: recordStructuredEvent,
          routing: TWIMES_ROUTING,
          state: this.state,
        });
      },
      recordPollFailure: recordAlarmFailure,
      storage: this.ctx.storage,
    });
  }

  override async fetch(request: Request): Promise<Response> {
    return await this.oauthSetupHandler(request);
  }
}

const createSourceTwitterClients = (
  serializedClients: string,
): Readonly<Record<string, TwitterService | undefined>> => {
  const credentialsBySourceId = parseTwitterOAuthClients(serializedClients);
  const clients: Record<string, TwitterService | undefined> = {};

  for (const sourceId of Object.keys(TWIMES_CONFIG.sources)) {
    try {
      const credentials = getTwitterOAuthClientCredentials(credentialsBySourceId, sourceId);
      clients[sourceId] = createTwitterClient({
        ...credentials,
        recordApiCall: (event) => recordTwitterApiEvent(sourceId, event),
      });
    } catch {
      clients[sourceId] = undefined;
    }
  }

  return clients;
};

const recordTwitterApiEvent = (sourceId: string, event: TwitterApiCallEvent): void => {
  recordStructuredEvent({ ...event, sourceId });
};

const recordStructuredEvent = (event: PollEvent | Record<string, unknown>): void => {
  const output = JSON.stringify({ ...event, service: "twimes" });
  if (
    event["ok"] === false ||
    (typeof event.event === "string" && event.event.endsWith(".failed"))
  ) {
    console.error(output);
    return;
  }
  console.log(output);
};

const recordAlarmFailure = (error: unknown): void => {
  recordStructuredEvent({
    errorMessage: error instanceof Error ? error.message : "Unknown alarm polling error",
    errorName: error instanceof Error ? error.name : undefined,
    event: "alarm.poll.failed",
  });
};
