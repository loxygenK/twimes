import { Hono } from "hono";

import type { Env } from "./env";

export { TwimesCoordinator } from "./durable-objects/twimes-coordinator";

export const app = new Hono<{ Bindings: Env }>();

app.get("/", (c) => c.text("ok"));
app.get("/setup", (c) => forwardToCoordinator(c.env, c.req.raw));
app.post("/setup/start", (c) => forwardToCoordinator(c.env, c.req.raw));
app.get("/setup/callback", (c) => forwardToCoordinator(c.env, c.req.raw));

export default {
  fetch: app.fetch,
} satisfies ExportedHandler<Env>;

const forwardToCoordinator = (env: Env, request: Request): Promise<Response> => {
  const id = env.TWIMES_COORDINATOR.idFromName("default");
  return env.TWIMES_COORDINATOR.get(id).fetch(request);
};
