# twimes

Forward posts from multiple X handles to Discord through fxtwitter and Cloudflare Workers.

```text
fxtwitter timelines (one request per unique handle)
  -> Durable Object alarm (every 10 seconds)
  -> Discord destinations
```

## Setup

### Destinations

Edit `TWIMES_CONFIG` in `src/config.ts`:

```ts
export const TWIMES_CONFIG: TwimesConfig = {
  destinations: [
    {
      channelId: "1017369261984993310",
      handles: ["su8ru_n", "another_handle"],
    },
    {
      channelId: "another-discord-channel-id",
      handles: ["su8ru_n"],
    },
  ],
};
```

Handles are used exactly as written and are not normalized. Duplicate channel IDs and duplicate
handles within one destination are rejected. A handle shared by multiple destinations is fetched
once, then routed to each configured channel in order.

### Workers secrets

For local development, create `.dev.vars`:

```dotenv
DISCORD_BOT_TOKEN=...
```

For production, store the same token as a Workers secret:

```bash
pnpm wrangler secret put DISCORD_BOT_TOKEN
```

### Discord permissions

```text
Send Messages
Embed Links
```

## Start polling

### Local

```bash
pnpm dev
curl -i -X POST "http://localhost:8787/start"
```

### Production

```bash
curl -i -X POST "https://<worker-url>/start"
```

`POST /start` requires no authentication and returns `204 No Content`. If no alarm exists, it
schedules the first alarm for one second later. If an alarm already exists, it leaves that alarm
unchanged. The request does not poll fxtwitter directly.

Call this endpoint after deployment and whenever the alarm has stopped.

## Polling behavior

- Every alarm schedules the next alarm 10 seconds later before polling.
- Each unique handle is fetched once from the first fxtwitter statuses page with `count=100` and
  replies included.
- Normal posts, replies, quotes, and reposts are forwarded as `fxtwitter.com` status URLs.
- The first successful fetch for a handle only saves its snapshot and sends nothing.
- Later polls save the current snapshot, then reverse the new entries from the API response before
  sending each one to its configured destinations.
- A fetch, response validation, or snapshot save failure skips that handle while the remaining
  handles continue.
- A final Discord send failure is discarded without rolling back the snapshot, so the remaining
  posts and destinations continue and the failed send is not retried on the next poll.
- Delivery is best effort. Discord SDK retries and old entries reappearing on the first page can
  produce duplicate messages.
- Polling only compares the current first page, so it does not backfill posts that have already
  fallen off that page.
- Adding a new handle starts with a silent first snapshot. Adding another destination for an
  existing handle only receives future differences. Snapshots for handles no longer referenced by
  any destination are deleted.

## Development

```bash
pnpm dev
pnpm test
pnpm typecheck
pnpm lint
pnpm format:check
```

## License

MIT
