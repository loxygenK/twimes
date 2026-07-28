import { MessageFlags, Routes } from "discord-api-types/v10";
import { describe, expect, it, vi } from "vitest";

import { createDiscordMessenger } from "../../src/services/discord-messenger";

describe("createDiscordMessenger", () => {
  it("uses the injected REST client for every destination", async () => {
    const rest = {
      post: vi.fn(async () => ({})),
    };
    const messenger = createDiscordMessenger("bot-token", rest);

    await messenger.sendStatusUrl("channel-1", "https://fxtwitter.com/example/status/1");
    await messenger.sendStatusUrl("channel-2", "https://fxtwitter.com/example/status/1");

    expect(rest.post).toHaveBeenNthCalledWith(1, Routes.channelMessages("channel-1"), {
      body: {
        allowed_mentions: {
          parse: [],
        },
        content: "https://fxtwitter.com/example/status/1",
        flags: MessageFlags.SuppressNotifications,
      },
    });
    expect(rest.post).toHaveBeenNthCalledWith(2, Routes.channelMessages("channel-2"), {
      body: {
        allowed_mentions: {
          parse: [],
        },
        content: "https://fxtwitter.com/example/status/1",
        flags: MessageFlags.SuppressNotifications,
      },
    });
  });
});
