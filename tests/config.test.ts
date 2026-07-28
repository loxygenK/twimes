import { describe, expect, it } from "vitest";

import { createTwimesRouting, TWIMES_CONFIG } from "../src/config";

describe("TWIMES_CONFIG", () => {
  it("contains the existing Discord channel and handle", () => {
    expect(TWIMES_CONFIG).toEqual({
      destinations: [
        {
          channelId: "1017369261984993310",
          handles: ["su8ru_n"],
        },
      ],
    });
  });
});

describe("createTwimesRouting", () => {
  it("deduplicates handles across destinations while preserving configuration order", () => {
    const routing = createTwimesRouting({
      destinations: [
        {
          channelId: "channel-1",
          handles: ["zeta", "alpha"],
        },
        {
          channelId: "channel-2",
          handles: ["alpha", "beta"],
        },
      ],
    });

    expect(routing.handles).toEqual(["zeta", "alpha", "beta"]);
    expect([...routing.channelIdsByHandle]).toEqual([
      ["zeta", ["channel-1"]],
      ["alpha", ["channel-1", "channel-2"]],
      ["beta", ["channel-2"]],
    ]);
  });

  it("rejects duplicate channel IDs by exact match", () => {
    expect(() =>
      createTwimesRouting({
        destinations: [
          {
            channelId: "channel-1",
            handles: ["first"],
          },
          {
            channelId: "channel-1",
            handles: ["second"],
          },
        ],
      }),
    ).toThrow("Duplicate Discord channel ID: channel-1");
  });

  it("rejects duplicate handles within a destination by exact match", () => {
    expect(() =>
      createTwimesRouting({
        destinations: [
          {
            channelId: "channel-1",
            handles: ["Example", "Example"],
          },
        ],
      }),
    ).toThrow("Duplicate handle in Discord channel channel-1: Example");
  });

  it("does not normalize handles", () => {
    const routing = createTwimesRouting({
      destinations: [
        {
          channelId: "channel-1",
          handles: ["Example", "example", "@example", " example "],
        },
      ],
    });

    expect(routing.handles).toEqual(["Example", "example", "@example", " example "]);
  });
});
