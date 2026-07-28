import type { TwimesRouting } from "../config";
import type { DiscordMessenger } from "../services/discord-messenger";
import type { FxTwitterService, FxTwitterStatus } from "../services/fxtwitter";
import type { SnapshotStore, Snapshots } from "../state/snapshots";

export type PollStatusesAndForwardInput = {
  discord: DiscordMessenger;
  fxtwitter: FxTwitterService;
  routing: TwimesRouting;
  snapshots: SnapshotStore;
};

export const pollStatusesAndForward = async (input: PollStatusesAndForwardInput): Promise<void> => {
  let snapshots = await input.snapshots.getSnapshots();
  snapshots = await removeUnreferencedSnapshots(input, snapshots);

  for (const handle of input.routing.handles) {
    const previousSnapshot = snapshots[handle];

    try {
      const statuses = await input.fxtwitter.listUserStatuses(handle);
      const nextSnapshots = {
        ...snapshots,
        [handle]: statuses.map((status) => status.snapshotKey),
      };

      await input.snapshots.setSnapshots(nextSnapshots);
      snapshots = nextSnapshots;

      if (previousSnapshot === undefined) {
        continue;
      }

      const previousKeys = new Set(previousSnapshot);
      const newStatuses = statuses.filter((status) => !previousKeys.has(status.snapshotKey));
      await forwardStatuses(input, handle, newStatuses.reverse());
    } catch (error) {
      recordFailure({
        error,
        event: "handle_poll_failed",
        handle,
      });
    }
  }
};

const removeUnreferencedSnapshots = async (
  input: PollStatusesAndForwardInput,
  snapshots: Snapshots,
): Promise<Snapshots> => {
  const referencedHandles = new Set(input.routing.handles);
  const remainingSnapshots = Object.fromEntries(
    Object.entries(snapshots).filter(([handle]) => referencedHandles.has(handle)),
  );

  if (Object.keys(remainingSnapshots).length === Object.keys(snapshots).length) {
    return snapshots;
  }

  try {
    await input.snapshots.setSnapshots(remainingSnapshots);
    return remainingSnapshots;
  } catch (error) {
    recordFailure({
      error,
      event: "snapshot_cleanup_failed",
    });
    return snapshots;
  }
};

const forwardStatuses = async (
  input: PollStatusesAndForwardInput,
  handle: string,
  statuses: FxTwitterStatus[],
): Promise<void> => {
  const channelIds = input.routing.channelIdsByHandle.get(handle) ?? [];

  for (const status of statuses) {
    for (const channelId of channelIds) {
      try {
        await input.discord.sendStatusUrl(channelId, status.url);
      } catch (error) {
        recordFailure({
          channelId,
          error,
          event: "discord_send_failed",
          handle,
          snapshotKey: status.snapshotKey,
        });
      }
    }
  }
};

const recordFailure = (failure: {
  channelId?: string;
  error: unknown;
  event: "discord_send_failed" | "handle_poll_failed" | "snapshot_cleanup_failed";
  handle?: string;
  snapshotKey?: string;
}): void => {
  const { error, ...context } = failure;

  console.error(
    JSON.stringify({
      ...context,
      errorMessage: error instanceof Error ? error.message : String(error),
      errorName: error instanceof Error ? error.name : undefined,
      service: "twimes",
    }),
  );
};
