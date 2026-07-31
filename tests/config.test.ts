import { describe, expect, it } from "vitest";

import { createTwimesRouting } from "../src/config";

describe("createTwimesRouting", () => {
  it("routes one source to multiple destinations in configuration order", () => {
    const routing = createTwimesRouting({
      sources: {
        alpha: { handle: "alpha_handle" },
        beta: { handle: "beta_handle" },
      },
      destinations: [
        { channelId: "1001", sourceIds: ["beta", "alpha"] },
        { channelId: "1002", sourceIds: ["alpha"] },
      ],
    });

    expect(routing.sourceIds).toEqual(["beta", "alpha"]);
    expect([...routing.sourcesById]).toEqual([
      ["alpha", { handle: "alpha_handle" }],
      ["beta", { handle: "beta_handle" }],
    ]);
    expect([...routing.channelIdsBySourceId]).toEqual([
      ["alpha", ["1001", "1002"]],
      ["beta", ["1001"]],
    ]);
  });

  it("rejects invalid source IDs and handles", () => {
    expect(() =>
      createTwimesRouting({
        sources: { "invalid.source": { handle: "example" } },
        destinations: [],
      }),
    ).toThrow("Invalid source ID: invalid.source");

    expect(() =>
      createTwimesRouting({
        sources: { example: { handle: "@example" } },
        destinations: [],
      }),
    ).toThrow("Invalid handle for source example");
  });

  it("rejects unknown and duplicate source references", () => {
    expect(() =>
      createTwimesRouting({
        sources: { known: { handle: "known" } },
        destinations: [{ channelId: "1001", sourceIds: ["unknown"] }],
      }),
    ).toThrow("Unknown source ID in Discord channel 1001: unknown");

    expect(() =>
      createTwimesRouting({
        sources: { known: { handle: "known" } },
        destinations: [{ channelId: "1001", sourceIds: ["known", "known"] }],
      }),
    ).toThrow("Duplicate source ID in Discord channel 1001: known");
  });

  it("rejects duplicate destination channel IDs", () => {
    expect(() =>
      createTwimesRouting({
        sources: { first: { handle: "first" }, second: { handle: "second" } },
        destinations: [
          { channelId: "1001", sourceIds: ["first"] },
          { channelId: "1001", sourceIds: ["second"] },
        ],
      }),
    ).toThrow("Duplicate Discord channel ID: 1001");
  });

  it("rejects an invalid destination channel ID", () => {
    expect(() =>
      createTwimesRouting({
        sources: { known: { handle: "known" } },
        destinations: [{ channelId: "", sourceIds: ["known"] }],
      }),
    ).toThrow("Invalid Discord channel ID");
  });

  it("rejects duplicate handles across sources case-insensitively", () => {
    expect(() =>
      createTwimesRouting({
        sources: {
          first: { handle: "Example" },
          second: { handle: "example" },
        },
        destinations: [],
      }),
    ).toThrow("Duplicate handle for sources first and second: example");
  });

  it("does not poll sources without a destination", () => {
    const routing = createTwimesRouting({
      sources: {
        routed: { handle: "routed" },
        unused: { handle: "unused" },
      },
      destinations: [{ channelId: "1001", sourceIds: ["routed"] }],
    });

    expect(routing.sourceIds).toEqual(["routed"]);
    expect(routing.sourcesById.has("unused")).toBe(true);
  });
});
