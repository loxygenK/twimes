import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { createTwimesRouting, parseTwimesConfig } from "../src/config";

describe("parseTwimesConfig", () => {
  it("loads the sample configuration as a Worker secret", () => {
    const sample = readFileSync(new URL("../twimes.config.example.json", import.meta.url), "utf8");
    const routing = createTwimesRouting(parseTwimesConfig(sample));

    expect(routing.channelIdsBySourceId.get("account_a")).toEqual([
      "123456789012345678",
      "234567890123456789",
    ]);
    expect(routing.channelIdsBySourceId.get("account_b")).toEqual(["123456789012345678"]);
  });

  it("rejects invalid JSON", () => {
    expect(() => parseTwimesConfig("{")).toThrow("TWIMES_CONFIG must be valid JSON");
  });

  it.each([
    [null, "sources object and a destinations array"],
    [{ sources: [], destinations: [] }, "sources object and a destinations array"],
    [{ sources: {} }, "sources object and a destinations array"],
    [{ sources: { main: { handle: 123 } }, destinations: [] }, "sources.main.handle"],
    [{ sources: {}, destinations: [null] }, "destinations[0].channelId"],
    [
      { sources: {}, destinations: [{ channelId: 123, sourceIds: [] }] },
      "destinations[0].channelId",
    ],
    [
      { sources: {}, destinations: [{ channelId: "123", sourceIds: "main" }] },
      "destinations[0].sourceIds",
    ],
    [
      { sources: {}, destinations: [{ channelId: "123", sourceIds: [1] }] },
      "destinations[0].sourceIds",
    ],
  ] as const)("rejects malformed configuration %j", (value, field) => {
    expect(() => parseTwimesConfig(JSON.stringify(value))).toThrow(field);
  });
});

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
