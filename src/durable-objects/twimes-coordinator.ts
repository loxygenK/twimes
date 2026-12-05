import { DurableObject } from "cloudflare:workers";

import { createTwimesRouting, parseTwimesConfig } from "../config";
import { getTwitterOAuthClientCredentials, parseTwitterOAuthClients, type Env } from "../env";
import { createOAuthSetupHandler } from "../http/oauth-setup";
import { createDiscordMessenger } from "../services/discord-messenger";
import { createTwitterClient, type TwitterService } from "../services/twitter";
import { createDurableObjectSourceStateStore } from "../state/source-state";
import { pollAndForward } from "../usecases/poll-and-forward";

import { ensurePollingAlarm, runPollingAlarm } from "./alarm-scheduler";

export class TwimesCoordinator extends DurableObject<Env> {
  private readonly config = parseTwimesConfig(this.env.TWIMES_CONFIG);
  private readonly routing = createTwimesRouting(this.config);
  private readonly discord = createDiscordMessenger(this.env.DISCORD_BOT_TOKEN);
  private readonly state = createDurableObjectSourceStateStore(this.ctx.storage);
  private readonly twitterClients = createSourceTwitterClients(
    this.env.TWITTER_OAUTH_CLIENTS,
    Object.keys(this.config.sources),
  );
  private readonly oauthSetupHandler = createOAuthSetupHandler({
    ensureAlarm: async () => {
      await ensurePollingAlarm({ now: Date.now, storage: this.ctx.storage });
    },
    publicOrigin: this.env.PUBLIC_ORIGIN,
    recordEvent: recordStructuredEvent,
    setupToken: this.env.OAUTH_SETUP_TOKEN,
    sources: this.config.sources,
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
          routing: this.routing,
          state: this.state,
        });
      },
      recordPollFailure: recordAlarmFailure,
      storage: this.ctx.storage,
    });
  }

  override fetch(request: Request): Promise<Response> {
    return this.oauthSetupHandler(request);
  }
}

const createSourceTwitterClients = (
  serializedClients: string,
  sourceIds: readonly string[],
): Readonly<Record<string, TwitterService | undefined>> => {
  const credentialsBySourceId = parseTwitterOAuthClients(serializedClients);
  const clients: Record<string, TwitterService | undefined> = Object.create(null);

  for (const sourceId of sourceIds) {
    try {
      const credentials = getTwitterOAuthClientCredentials(credentialsBySourceId, sourceId);
      clients[sourceId] = createTwitterClient({
        ...credentials,
        recordApiCall: (event) => recordStructuredEvent({ ...event, sourceId }),
      });
    } catch {
      clients[sourceId] = undefined;
    }
  }

  return clients;
};

const recordStructuredEvent = (
  event: Record<string, unknown> & { event: string; message: string },
): void => {
  const output = JSON.stringify({ service: "twimes", ...event });
  if (
    event["ok"] === false ||
    (typeof event["event"] === "string" && event["event"].endsWith(".failed"))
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
    message: "Polling alarm failed",
  });
};
