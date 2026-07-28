import { describe, expect, it, vi } from "vitest";

import { createDurableObjectSnapshotStore } from "../../src/state/snapshots";

describe("createDurableObjectSnapshotStore", () => {
  it("reads and writes all snapshots under one storage key", async () => {
    const get = vi.fn(async () => ({
      first: ["status:1"],
    }));
    const put = vi.fn(async () => undefined);
    const store = createDurableObjectSnapshotStore({ get, put });

    await expect(store.getSnapshots()).resolves.toEqual({
      first: ["status:1"],
    });

    await store.setSnapshots({
      first: ["status:2", "repost:1"],
      second: [],
    });

    expect(get).toHaveBeenCalledWith("snapshots");
    expect(put).toHaveBeenCalledWith("snapshots", {
      first: ["status:2", "repost:1"],
      second: [],
    });
  });

  it("returns an empty record before the first snapshot is stored", async () => {
    const store = createDurableObjectSnapshotStore({
      get: vi.fn(async () => undefined),
      put: vi.fn(async () => undefined),
    });

    await expect(store.getSnapshots()).resolves.toEqual({});
  });
});
