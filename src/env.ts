import type { TwimesCoordinator } from "./durable-objects/twimes-coordinator";

export type Env = {
  DISCORD_BOT_TOKEN: string;
  TWIMES_COORDINATOR: DurableObjectNamespace<TwimesCoordinator>;
};
