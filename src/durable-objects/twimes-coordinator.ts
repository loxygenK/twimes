import { DurableObject } from "cloudflare:workers";

import { TWIMES_ROUTING } from "../config";
import type { Env } from "../env";
import { createDiscordMessenger } from "../services/discord-messenger";
import { createFxTwitterClient } from "../services/fxtwitter";
import { createDurableObjectSnapshotStore } from "../state/snapshots";
import { pollStatusesAndForward } from "../usecases/poll-statuses-and-forward";

import { ensurePollingAlarm, runPollingAlarm } from "./alarm-scheduler";

export class TwimesCoordinator extends DurableObject<Env> {
  private readonly discord = createDiscordMessenger(this.env.DISCORD_BOT_TOKEN);
  private readonly fxtwitter = createFxTwitterClient();
  private readonly snapshots = createDurableObjectSnapshotStore(this.ctx.storage);

  override async alarm(): Promise<void> {
    await runPollingAlarm({
      now: Date.now,
      poll: async () => {
        await pollStatusesAndForward({
          discord: this.discord,
          fxtwitter: this.fxtwitter,
          routing: TWIMES_ROUTING,
          snapshots: this.snapshots,
        });
      },
      recordPollFailure: recordAlarmFailure,
      storage: this.ctx.storage,
    });
  }

  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "POST" && url.pathname === "/start") {
      await ensurePollingAlarm({
        now: Date.now,
        storage: this.ctx.storage,
      });
      return new Response(null, { status: 204 });
    }

    return new Response("Not found", { status: 404 });
  }
}

const recordAlarmFailure = (error: unknown): void => {
  console.error(
    JSON.stringify({
      event: "alarm_poll",
      errorMessage: error instanceof Error ? error.message : String(error),
      errorName: error instanceof Error ? error.name : undefined,
      message: "Alarm polling failed",
      service: "twimes",
    }),
  );
};
