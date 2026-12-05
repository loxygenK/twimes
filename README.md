# twimes

Forward posts from multiple X accounts to Discord with Cloudflare Workers.

```text
X API user timelines (OAuth 2.0 client and token per source)
  -> Durable Object alarm (every 10 seconds)
  -> source checkpoint
  -> Discord destinations
```

X API is used for OAuth account verification and fetching posts. The fxtwitter API is not used;
Discord messages contain `fxtwitter.com` status URLs only for embeds.

## Configure sources and destinations

Copy the [example configuration](./twimes.config.example.json) to a Git-ignored file.

```bash
cp twimes.config.example.json twimes.config.json
```

Edit `twimes.config.json`. Give each X account a stable key in `sources` and set its `handle`.
For each Discord destination, set `channelId` to the channel ID as a quoted string and list the
source keys to forward in `sourceIds`. Keep OAuth credentials in the separate `TWITTER_OAUTH_CLIENTS`
secret.

- A source ID contains lowercase letters, digits, `_`, or `-`.
- A handle contains only letters, digits, and `_`, without a leading `@`.
- A Discord channel ID is a decimal Snowflake.
- A source is fetched once per poll and routed to its destinations in configuration order.
- A source that is not referenced by any destination remains available in `/setup` but is not
  polled.
- Unknown source IDs, duplicate source IDs within one destination, and duplicate channel IDs are
  rejected at startup.

## Create an X App for each source

Each source uses the OAuth client issued from that source account.

1. Create one X Developer App per source account.
2. Enable OAuth 2.0 and choose a confidential client type, such as Web App or Automated App/bot.
3. Give the App read access.
4. Register this exact callback URL in every App:

   ```text
   ${PUBLIC_ORIGIN}/setup/callback
   ```

5. Save each App's OAuth 2.0 Client ID and Client Secret.

For Owned Read pricing, all three identities must be the same source account:

- the owner of the X Developer App;
- the X user authorizing the App in `/setup`;
- the user ID used with `GET /2/users/{id}/tweets`.

Twimes verifies the latter two through `/2/users/me`, but X does not expose the App owner through
this flow. The operator must therefore guarantee that each `TWITTER_OAUTH_CLIENTS` key contains the
client issued by the corresponding source account. See the
[X API pricing documentation](https://docs.x.com/x-api/getting-started/pricing#owned-reads).

Twimes requests only these scopes:

```text
tweet.read users.read offline.access
```

X requires exact callback URL matching. See the
[X OAuth 2.0 Authorization Code with PKCE documentation](https://docs.x.com/fundamentals/authentication/oauth-2-0/authorization-code).

## Configure Cloudflare

Set the five Workers secrets for your deployment.

```bash
pnpm wrangler secret put DISCORD_BOT_TOKEN
pnpm wrangler secret put OAUTH_SETUP_TOKEN
pnpm wrangler secret put PUBLIC_ORIGIN
pnpm wrangler secret put TWIMES_CONFIG < twimes.config.json
pnpm wrangler secret put TWITTER_OAUTH_CLIENTS
```

- `DISCORD_BOT_TOKEN` is shared by all destinations.
- `OAUTH_SETUP_TOKEN` protects the browser setup form. Use a long random value.
- `PUBLIC_ORIGIN` is the deployed HTTPS origin without a path or trailing slash, for example
  `https://twimes.example.workers.dev`.
- `TWIMES_CONFIG` contains the routing JSON. To update routes, edit your local file and run
  `pnpm wrangler secret put TWIMES_CONFIG < twimes.config.json` again.
- `TWITTER_OAUTH_CLIENTS` is one JSON object keyed by source ID:

  ```json
  {
    "account_a": {
      "clientId": "...",
      "clientSecret": "..."
    },
    "account_b": {
      "clientId": "...",
      "clientSecret": "..."
    }
  }
  ```

  Every key in `TWIMES_CONFIG.sources` must have an exact matching key in this JSON. A missing or
  invalid entry disables OAuth setup and polling only for that source.

When upgrading a Worker that has routes in `src/config.ts`, copy its existing sources and
destinations into your JSON file and upload `TWIMES_CONFIG` before deploying the updated code.
Keep each account's original source ID. The existing Worker uses that ID to look up both its
OAuth authorization and its last seen post.

The Discord bot needs these permissions:

```text
Send Messages
Embed Links
```

## Connect sources in the browser

Deploy the Worker, then open:

```text
${PUBLIC_ORIGIN}/setup
```

For each source:

1. Select the source ID.
2. Enter `OAUTH_SETUP_TOKEN`.
3. Sign in to X as the configured source account and approve access.

Twimes reads `/2/users/me` after authorization. It stores the token only when the returned username
matches the configured handle. Reauthorization must also return the same user ID, so an existing
source cannot be rebound to another account.

Successful authorization starts the Durable Object alarm if it is not already running. There is no
manual `/start` endpoint.

## Polling behavior

- Each alarm schedules the next alarm 10 seconds later before making external requests.
- Sources are processed sequentially.
- The first successful fetch requests five posts, saves the highest ID, and sends nothing.
- Later fetches request at most 100 posts with `since_id`.
- Returned posts are filtered against the saved ID and sorted by numeric post ID in ascending order.
- The highest eligible ID is saved before any Discord message is sent.
- Normal posts, replies, quotes, and reposts are all included.
- A source failure does not stop later sources. A destination failure does not stop later
  destinations or sources.
- X and Discord requests have no application-level retry, pagination, backfill, or delivery ledger.

Delivery is best effort and at-most-once oriented. A process stop or Discord failure after the
checkpoint can lose a delivery, and more than 100 new posts between polls can be missed. A failed
delivery is not retried by Twimes.

## Logs

Structured logs include the source ID, returned and eligible counts, returned ID range, checkpoint,
and destination result. OAuth codes, state, PKCE verifier, tokens, client secrets, authorization
headers, and X response bodies are not logged. Every event has a short `message` for the Cloudflare
Observability log title and a stable `event` value for filtering.

Main event names:

```text
oauth.setup.started
oauth.setup.completed
oauth.setup.failed
x.timeline.received
poll.source.checkpointed
discord.forward.completed
discord.forward.failed
poll.source.failed
```

## Local development

Create `.dev.vars` with the five required values. Put each JSON value on a single line and use
development accounts and channels.

```dotenv
DISCORD_BOT_TOKEN="..."
OAUTH_SETUP_TOKEN="..."
PUBLIC_ORIGIN="http://127.0.0.1:8787"
TWIMES_CONFIG='{"sources":{"account_a":{"handle":"account_a"}},"destinations":[{"channelId":"123456789012345678","sourceIds":["account_a"]}]}'
TWITTER_OAUTH_CLIENTS='{"account_a":{"clientId":"...","clientSecret":"..."}}'
```

Then start the local Worker:

```bash
pnpm dev
```

Register `http://127.0.0.1:8787/setup/callback` in the X Apps used for local testing, then open
`http://127.0.0.1:8787/setup`. X requires `127.0.0.1` rather than `localhost` for local callbacks.
Plain HTTP is accepted only for loopback hosts.

Local authorization starts real 10-second X API polling and can send real Discord messages. Use
development X Apps and destinations when testing.

```bash
pnpm test
pnpm typecheck
pnpm lint
pnpm format:check
```

## License

MIT
