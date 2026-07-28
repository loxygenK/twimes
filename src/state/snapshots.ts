export type Snapshots = Record<string, string[]>;

export type SnapshotStore = {
  getSnapshots: () => Promise<Snapshots>;
  setSnapshots: (snapshots: Snapshots) => Promise<void>;
};

const SNAPSHOTS_KEY = "snapshots";

type SnapshotStorage = {
  get: (key: string) => Promise<Snapshots | undefined>;
  put: (key: string, value: Snapshots) => Promise<void>;
};

export const createDurableObjectSnapshotStore = (storage: SnapshotStorage): SnapshotStore => {
  return {
    getSnapshots: async () => {
      return (await storage.get(SNAPSHOTS_KEY)) ?? {};
    },

    setSnapshots: async (snapshots) => {
      await storage.put(SNAPSHOTS_KEY, snapshots);
    },
  };
};
