import { REST } from "@discordjs/rest";
import {
  MessageFlags,
  Routes,
  type RESTPostAPIChannelMessageJSONBody,
} from "discord-api-types/v10";

const REQUEST_TIMEOUT_MS = 15_000;

export type DiscordMessenger = {
  sendStatusUrl: (channelId: string, url: string) => Promise<void>;
};

export type DiscordRestClient = {
  post: (
    route: `/${string}`,
    options: { body: RESTPostAPIChannelMessageJSONBody },
  ) => Promise<unknown>;
};

export const createDiscordMessenger = (
  botToken: string,
  rest: DiscordRestClient = new REST({
    timeout: REQUEST_TIMEOUT_MS,
    version: "10",
  }).setToken(botToken),
): DiscordMessenger => {
  return {
    sendStatusUrl: async (channelId, url) => {
      await rest.post(Routes.channelMessages(channelId), {
        body: {
          allowed_mentions: {
            parse: [],
          },
          content: url,
          flags: MessageFlags.SuppressNotifications,
        },
      });
    },
  };
};
