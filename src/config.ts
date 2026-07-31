export type TwitterSource = {
  handle: string;
};

export type TwimesConfig = {
  sources: Record<string, TwitterSource>;
  destinations: Array<{
    channelId: string;
    sourceIds: string[];
  }>;
};

export type TwimesRouting = {
  channelIdsBySourceId: ReadonlyMap<string, readonly string[]>;
  sourceIds: readonly string[];
  sourcesById: ReadonlyMap<string, TwitterSource>;
};

const SOURCE_ID_PATTERN = /^[a-z0-9_-]+$/;
const TWITTER_HANDLE_PATTERN = /^[A-Za-z0-9_]+$/;
const DISCORD_CHANNEL_ID_PATTERN = /^[1-9]\d*$/;

export const createTwimesRouting = (config: TwimesConfig): TwimesRouting => {
  const configuredSourceIds = Object.keys(config.sources);
  const sourceIds: string[] = [];
  const sourcesById = new Map<string, TwitterSource>();
  const sourceIdByNormalizedHandle = new Map<string, string>();

  for (const sourceId of configuredSourceIds) {
    if (!SOURCE_ID_PATTERN.test(sourceId)) {
      throw new Error(`Invalid source ID: ${sourceId}`);
    }

    const source = config.sources[sourceId];
    if (source === undefined || !TWITTER_HANDLE_PATTERN.test(source.handle)) {
      throw new Error(`Invalid handle for source ${sourceId}`);
    }

    const normalizedHandle = source.handle.toLowerCase();
    const duplicateSourceId = sourceIdByNormalizedHandle.get(normalizedHandle);
    if (duplicateSourceId !== undefined) {
      throw new Error(
        `Duplicate handle for sources ${duplicateSourceId} and ${sourceId}: ${source.handle}`,
      );
    }

    sourceIdByNormalizedHandle.set(normalizedHandle, sourceId);
    sourcesById.set(sourceId, source);
  }

  const channelIds = new Set<string>();
  const channelIdsBySourceId = new Map<string, string[]>();

  for (const sourceId of configuredSourceIds) {
    channelIdsBySourceId.set(sourceId, []);
  }

  for (const destination of config.destinations) {
    if (!DISCORD_CHANNEL_ID_PATTERN.test(destination.channelId)) {
      throw new Error(`Invalid Discord channel ID: ${destination.channelId}`);
    }
    if (channelIds.has(destination.channelId)) {
      throw new Error(`Duplicate Discord channel ID: ${destination.channelId}`);
    }
    channelIds.add(destination.channelId);

    const destinationSourceIds = new Set<string>();
    for (const sourceId of destination.sourceIds) {
      if (destinationSourceIds.has(sourceId)) {
        throw new Error(
          `Duplicate source ID in Discord channel ${destination.channelId}: ${sourceId}`,
        );
      }
      destinationSourceIds.add(sourceId);

      const routedChannelIds = channelIdsBySourceId.get(sourceId);
      if (routedChannelIds === undefined) {
        throw new Error(
          `Unknown source ID in Discord channel ${destination.channelId}: ${sourceId}`,
        );
      }
      if (routedChannelIds.length === 0) {
        sourceIds.push(sourceId);
      }
      routedChannelIds.push(destination.channelId);
    }
  }

  return {
    channelIdsBySourceId,
    sourceIds,
    sourcesById,
  };
};

export const TWIMES_CONFIG: TwimesConfig = {
  sources: {
    su8ru_n: {
      handle: "su8ru_n",
    },
    su8ru_c: {
      handle: "su8ru_c",
    },
  },
  destinations: [
    {
      channelId: "1017369261984993310",
      sourceIds: ["su8ru_n", "su8ru_c"],
    },
  ],
};

export const TWIMES_ROUTING = createTwimesRouting(TWIMES_CONFIG);
