import { Hono } from "hono";

import type { TwimesCoordinator } from "./durable-objects/twimes-coordinator";
import type { Env } from "./env";

export { TwimesCoordinator } from "./durable-objects/twimes-coordinator";

export const app = new Hono<{ Bindings: Env }>();

app.get("/", (c) => c.text("ok"));
app.get("/setup", async (c) => await forwardToCoordinator(c.env, c.req.raw));
app.post("/setup/start", async (c) => await forwardToCoordinator(c.env, c.req.raw));
app.get("/setup/callback", async (c) => await forwardToCoordinator(c.env, c.req.raw));

export default {
  fetch: app.fetch,
} satisfies ExportedHandler<Env>;

const getCoordinator = (env: Env): DurableObjectStub<TwimesCoordinator> => {
  const id = env.TWIMES_COORDINATOR.idFromName("default");
  return env.TWIMES_COORDINATOR.get(id);
};

const forwardToCoordinator = async (env: Env, request: Request): Promise<Response> => {
  return await getCoordinator(env).fetch(request);
};
