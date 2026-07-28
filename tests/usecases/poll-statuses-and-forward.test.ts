import { beforeEach, describe, expect, it, vi } from "vitest";

import { createTwimesRouting, type TwimesConfig } from "../../src/config";
import type { DiscordMessenger } from "../../src/services/discord-messenger";
import type { FxTwitterService, FxTwitterStatus } from "../../src/services/fxtwitter";
import type { SnapshotStore, Snapshots } from "../../src/state/snapshots";
import { pollStatusesAndForward } from "../../src/usecases/poll-statuses-and-forward";

describe("pollStatusesAndForward", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  it("fetches a shared handle once and forwards new statuses oldest-first to channels in order", async () => {
    const events: string[] = [];
    const snapshots = createInMemorySnapshotStore(
      {
        shared: ["status:1"],
      },
      { events },
    );
    const fxtwitter = createFakeFxTwitter({
      shared: [status("status:3"), status("repost:2"), status("status:1")],
    });
    const discord = createFakeDiscord({ events });

    await runPoll({
      config: {
        destinations: [
          { channelId: "channel-1", handles: ["shared"] },
          { channelId: "channel-2", handles: ["shared"] },
        ],
      },
      discord,
      fxtwitter,
      snapshots,
    });

    expect(fxtwitter.handles).toEqual(["shared"]);
    expect(discord.calls).toEqual([
      ["channel-1", "https://fxtwitter.com/example/status/2"],
      ["channel-2", "https://fxtwitter.com/example/status/2"],
      ["channel-1", "https://fxtwitter.com/example/status/3"],
      ["channel-2", "https://fxtwitter.com/example/status/3"],
    ]);
    expect(snapshots.value).toEqual({
      shared: ["status:3", "repost:2", "status:1"],
    });
    expect(events).toEqual(["save", "send", "send", "send", "send"]);
  });

  it("stores the first page, including an empty page, without forwarding", async () => {
    const snapshots = createInMemorySnapshotStore();
    const fxtwitter = createFakeFxTwitter({
      empty: [],
      first: [status("status:2"), status("status:1")],
    });
    const discord = createFakeDiscord();

    await runPoll({
      config: {
        destinations: [{ channelId: "channel", handles: ["first", "empty"] }],
      },
      discord,
      fxtwitter,
      snapshots,
    });

    expect(discord.calls).toEqual([]);
    expect(snapshots.value).toEqual({
      empty: [],
      first: ["status:2", "status:1"],
    });
  });

  it("uses an existing handle snapshot when a new destination is added", async () => {
    const snapshots = createInMemorySnapshotStore({
      exact: ["status:1"],
    });
    const discord = createFakeDiscord();

    await runPoll({
      config: {
        destinations: [
          { channelId: "existing", handles: ["exact"] },
          { channelId: "new", handles: ["exact"] },
        ],
      },
      discord,
      fxtwitter: createFakeFxTwitter({
        exact: [status("status:2"), status("status:1")],
      }),
      snapshots,
    });

    expect(discord.calls).toEqual([
      ["existing", "https://fxtwitter.com/example/status/2"],
      ["new", "https://fxtwitter.com/example/status/2"],
    ]);
  });

  it("removes snapshots for handles no longer referenced", async () => {
    const snapshots = createInMemorySnapshotStore({
      removed: ["status:9"],
      retained: ["status:1"],
    });

    await runPoll({
      config: {
        destinations: [{ channelId: "channel", handles: ["retained"] }],
      },
      fxtwitter: createFakeFxTwitter({
        retained: [status("status:1")],
      }),
      snapshots,
    });

    expect(snapshots.value).toEqual({
      retained: ["status:1"],
    });
    expect(snapshots.history[0]).toEqual({
      retained: ["status:1"],
    });
  });

  it("keeps unreferenced snapshots in later saves when cleanup fails", async () => {
    const snapshots = createInMemorySnapshotStore(
      {
        removed: ["status:9"],
        retained: ["status:1"],
      },
      { failFirstSave: true },
    );

    await runPoll({
      config: {
        destinations: [{ channelId: "channel", handles: ["retained"] }],
      },
      fxtwitter: createFakeFxTwitter({
        retained: [status("status:2"), status("status:1")],
      }),
      snapshots,
    });

    expect(snapshots.value).toEqual({
      removed: ["status:9"],
      retained: ["status:2", "status:1"],
    });
    expect(console.error).toHaveBeenCalledTimes(1);
  });

  it("continues with other handles after a fetch or snapshot save failure", async () => {
    const snapshots = createInMemorySnapshotStore(
      {
        fetchFails: ["status:1"],
        saveFails: ["status:1"],
        succeeds: ["status:1"],
      },
      { failWhenHandle: "saveFails" },
    );
    const fxtwitter = createFakeFxTwitter(
      {
        saveFails: [status("status:2"), status("status:1")],
        succeeds: [status("status:2"), status("status:1")],
      },
      { failHandle: "fetchFails" },
    );
    const discord = createFakeDiscord();

    await runPoll({
      config: {
        destinations: [
          {
            channelId: "channel",
            handles: ["fetchFails", "saveFails", "succeeds"],
          },
        ],
      },
      discord,
      fxtwitter,
      snapshots,
    });

    expect(fxtwitter.handles).toEqual(["fetchFails", "saveFails", "succeeds"]);
    expect(discord.calls).toEqual([["channel", "https://fxtwitter.com/example/status/2"]]);
    expect(snapshots.value).toEqual({
      fetchFails: ["status:1"],
      saveFails: ["status:1"],
      succeeds: ["status:2", "status:1"],
    });
    expect(console.error).toHaveBeenCalledTimes(2);
  });

  it("continues after a destination fails and does not retry it on the next poll", async () => {
    const snapshots = createInMemorySnapshotStore({
      handle: ["status:1"],
    });
    const fxtwitter = createFakeFxTwitter({
      handle: [status("status:2"), status("status:1")],
    });
    const discord = createFakeDiscord({
      failCall: ["channel-1", "https://fxtwitter.com/example/status/2"],
    });
    const config: TwimesConfig = {
      destinations: [
        { channelId: "channel-1", handles: ["handle"] },
        { channelId: "channel-2", handles: ["handle"] },
      ],
    };

    await runPoll({ config, discord, fxtwitter, snapshots });
    await runPoll({ config, discord, fxtwitter, snapshots });

    expect(discord.calls).toEqual([
      ["channel-1", "https://fxtwitter.com/example/status/2"],
      ["channel-2", "https://fxtwitter.com/example/status/2"],
    ]);
    expect(console.error).toHaveBeenCalledTimes(1);
  });
});

const runPoll = async (input: {
  config: TwimesConfig;
  discord?: DiscordMessenger;
  fxtwitter: FxTwitterService;
  snapshots: SnapshotStore;
}) => {
  await pollStatusesAndForward({
    discord: input.discord ?? createFakeDiscord(),
    fxtwitter: input.fxtwitter,
    routing: createTwimesRouting(input.config),
    snapshots: input.snapshots,
  });
};

const status = (snapshotKey: FxTwitterStatus["snapshotKey"]): FxTwitterStatus => ({
  snapshotKey,
  url: `https://fxtwitter.com/example/status/${snapshotKey.split(":")[1]}`,
});

type FakeFxTwitter = FxTwitterService & {
  handles: string[];
};

const createFakeFxTwitter = (
  statusesByHandle: Record<string, FxTwitterStatus[]>,
  options: { failHandle?: string } = {},
): FakeFxTwitter => {
  const handles: string[] = [];

  return {
    handles,
    listUserStatuses: async (handle) => {
      handles.push(handle);
      if (handle === options.failHandle) {
        throw new Error("fxtwitter failed");
      }
      return statusesByHandle[handle] ?? [];
    },
  };
};

type FakeDiscord = DiscordMessenger & {
  calls: Array<[string, string]>;
};

const createFakeDiscord = (
  options: { events?: string[]; failCall?: [channelId: string, url: string] } = {},
): FakeDiscord => {
  const calls: Array<[string, string]> = [];

  return {
    calls,
    sendStatusUrl: async (channelId, url) => {
      options.events?.push("send");
      calls.push([channelId, url]);
      if (channelId === options.failCall?.[0] && url === options.failCall[1]) {
        throw new Error("Discord failed");
      }
    },
  };
};

type InMemorySnapshotStore = SnapshotStore & {
  history: Snapshots[];
  value: Snapshots;
};

const createInMemorySnapshotStore = (
  initialValue: Snapshots = {},
  options: { events?: string[]; failFirstSave?: boolean; failWhenHandle?: string } = {},
): InMemorySnapshotStore => {
  let failFirstSave = options.failFirstSave ?? false;
  const store: InMemorySnapshotStore = {
    history: [],
    value: structuredClone(initialValue),

    getSnapshots: async () => structuredClone(store.value),

    setSnapshots: async (snapshots) => {
      options.events?.push("save");
      if (failFirstSave) {
        failFirstSave = false;
        throw new Error("snapshot save failed");
      }

      const failedHandle = options.failWhenHandle;
      if (
        failedHandle !== undefined &&
        snapshots[failedHandle]?.[0] !== store.value[failedHandle]?.[0]
      ) {
        throw new Error("snapshot save failed");
      }

      store.value = structuredClone(snapshots);
      store.history.push(structuredClone(snapshots));
    },
  };

  return store;
};
