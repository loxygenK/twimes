export type TwimesConfig = {
  destinations: Array<{
    channelId: string;
    handles: string[];
  }>;
};

export type TwimesRouting = {
  channelIdsByHandle: ReadonlyMap<string, readonly string[]>;
  handles: readonly string[];
};

export const createTwimesRouting = (config: TwimesConfig): TwimesRouting => {
  const channelIds = new Set<string>();
  const channelIdsByHandle = new Map<string, string[]>();

  for (const destination of config.destinations) {
    if (channelIds.has(destination.channelId)) {
      throw new Error(`Duplicate Discord channel ID: ${destination.channelId}`);
    }
    channelIds.add(destination.channelId);

    const destinationHandles = new Set<string>();
    for (const handle of destination.handles) {
      if (destinationHandles.has(handle)) {
        throw new Error(`Duplicate handle in Discord channel ${destination.channelId}: ${handle}`);
      }
      destinationHandles.add(handle);

      const routedChannelIds = channelIdsByHandle.get(handle);
      if (routedChannelIds === undefined) {
        channelIdsByHandle.set(handle, [destination.channelId]);
      } else {
        routedChannelIds.push(destination.channelId);
      }
    }
  }

  return {
    channelIdsByHandle,
    handles: [...channelIdsByHandle.keys()],
  };
};

export const TWIMES_CONFIG: TwimesConfig = {
  destinations: [
    {
      channelId: "1017369261984993310",
      handles: ["su8ru_n", "su8ru_c"],
    },
  ],
};

export const TWIMES_ROUTING = createTwimesRouting(TWIMES_CONFIG);
