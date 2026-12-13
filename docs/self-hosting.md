# Running and deploying Keylight Stream Tools

This guide is for developers who want to run the tools locally or deploy their own copy.
The tool-specific guides are in [globe.md](globe.md) and [dancefloor.md](dancefloor.md).

## How it fits together

| Part | Where it runs | What it does |
|---|---|---|
| Frontend (`src/`, the `*.html` entry pages) | Any static host; production uses GitHub Pages | Settings pages and the OBS overlay pages (React + Vite) |
| Worker (`worker/`) | Cloudflare Workers | Sports data proxy, Twitch sign-in checks, saved settings, analytics, admin API |
| D1 database (`ANALYTICS_DB`) | Cloudflare D1 | Saved profiles, Globe check-ins, analytics, overlay presence |
| Durable Object (`DANCEFLOOR_ROOMS`) | Cloudflare | One room per Dancefloor channel, holding its Twitch EventSub connection |

The frontend can't call the sports feeds directly, so every overlay goes through the Worker.

## Run it locally

```bash
npm install
npm run dev
```

`npm run dev` starts the Worker on `http://127.0.0.1:8787` and Vite on `http://localhost:5173`, sets up the local Dancefloor tables, and forwards every `/api/*` request to the local Worker. It also creates a local Dancefloor encryption key in the git-ignored `worker/.dev.vars`.

For frontend-only work, run `npm run dev:frontend`. Twitch and Dancefloor features then need a Worker running separately.

### Use the deployed Worker from a local frontend

To always use it:

```bash
VITE_API_BASE_URL=https://your-worker-subdomain.workers.dev/api npm run dev:frontend
```

To switch only when you ask for it, put `VITE_CLOUD_API_BASE_URL=https://your-worker-subdomain.workers.dev/api` in `.env.local`, then add `?backend=cloud` to a local page URL, for example `http://localhost:5173/globe/overlay.html?backend=cloud`.

## Deploy

1. Create a D1 database and put its ID in `worker/wrangler.toml` under the `ANALYTICS_DB` binding:

   ```bash
   npx wrangler d1 create nhl-live-feed-analytics
   ```

2. Apply the schemas. Most tables and columns are also created on demand, but run these once on a new database:

   ```bash
   npx wrangler d1 execute ANALYTICS_DB --remote --config worker/wrangler.toml --file worker/sql/analytics.sql
   npx wrangler d1 execute ANALYTICS_DB --remote --config worker/wrangler.toml --file worker/sql/globe.sql
   npx wrangler d1 execute ANALYTICS_DB --remote --config worker/wrangler.toml --file worker/sql/game_score_profiles.sql
   npx wrangler d1 execute ANALYTICS_DB --remote --config worker/wrangler.toml --file worker/sql/dancefloor.sql
   ```

3. Set the Worker secrets (see the table below), then deploy the Worker:

   ```bash
   npm run deploy:worker
   ```

4. Build the frontend with your Worker's URL and publish `dist/`:

   ```bash
   VITE_API_BASE_URL=https://your-worker-subdomain.workers.dev/api npm run build
   ```

### GitHub Actions

Pushing to `main` runs two workflows:

- **Deploy Worker:** applies the Dancefloor schema, sets `DANCEFLOOR_ENCRYPTION_KEY`, deploys the Worker, and moves the Durable Object rollout to 100%. It needs the repository secrets `CLOUDFLARE_API_TOKEN` and `DANCEFLOOR_ENCRYPTION_KEY`.
- **Deploy Pages:** builds the frontend and publishes it to GitHub Pages. It reads the repository variables `VITE_API_BASE_URL`, plus `VITE_TWITCH_CLIENT_ID` and `VITE_TWITCH_REDIRECT_URI` if you override them.

## Configuration

Secrets are set with `npx wrangler secret put <NAME> --config worker/wrangler.toml` and never go in a file in this repository. Non-secret settings are in `[vars]` in `worker/wrangler.toml`.

### Worker secrets

| Name | Needed for | Notes |
|---|---|---|
| `DANCEFLOOR_ENCRYPTION_KEY` | Dancefloor | At least 32 random characters. Keep it stable: changing it means every streamer has to reconnect. |
| `ANALYTICS_READ_TOKEN` | Admin page | Bearer token for the admin page and analytics API. |
| `NETWORK_HASH_SECRET` | Admin page | Key for the shortened, hashed network shown in the admin Users table. Without it the column stays empty. |
| `CF_OBSERVABILITY_TOKEN` | Admin page | Cloudflare API token with **Workers Observability Read**, for the admin "Logged requests" lookup. |
| `DISCORD_ALERT_WEBHOOK_URL` | Optional | Discord webhook that receives error-spike alerts. |
| `TWITCH_CLIENT_SECRET`, `TWITCH_SESSION_SECRET` | Optional Twitch gate | Only when the Game Score Twitch gate is turned on (below). |

### Worker variables (`[vars]`)

| Name | Purpose |
|---|---|
| `ADMIN_TWITCH_LOGINS` | Comma-separated Twitch logins that can open the admin page with **Connect with Twitch** instead of the read token. |
| `CF_ACCOUNT_ID` | Cloudflare account that holds the Worker's logs, for the "Logged requests" lookup. |
| `ADMIN_DASHBOARD_URL` | Optional link back to the admin page in Discord alerts. |
| `TWITCH_CLIENT_ID` | Only if you override the frontend's `VITE_TWITCH_CLIENT_ID`; the two must match. |
| `SOCCER_SCOREBOARD_URL` | Optional override of the ESPN soccer scoreboard URL. |
| `TWITCH_GATE_ENABLED` and the other `TWITCH_*` values | Optional Twitch gate (below). |

### Frontend variables (`VITE_*`)

| Name | Purpose |
|---|---|
| `VITE_API_BASE_URL` | Worker URL ending in `/api`. Required in production. |
| `VITE_CLOUD_API_BASE_URL` | Local development only: the Worker used with `?backend=cloud`. |
| `VITE_TWITCH_CLIENT_ID` | Twitch application Client ID. The app's public ID is the default. |
| `VITE_TWITCH_REDIRECT_URI` | Twitch sign-in redirect; defaults to the Globe settings page URL. |
| `VITE_ENABLE_TWITCH_GATE`, `VITE_TWITCH_AUTH_BASE` | Optional Twitch gate (below). |

Register every Globe settings URL you use (for example `https://your-domain/globe/` and `http://localhost:5173/globe/`) as an **OAuth Redirect URL** in the Twitch developer console. All three tools sign in through it.

## Sports data

| Sport | Source | Worker routes |
|---|---|---|
| NHL | NHL web API (`api-web.nhle.com`) | `/api/schedule/now`, `/api/score/now` (also under `/api/nhl/`) |
| Soccer | ESPN soccer scoreboard | `/api/soccer/schedule/:date`, `/api/soccer/score/:date` |
| NFL, college football, UFL | ESPN football scoreboards | `/api/nfl/…`, `/api/ncaaf/…`, `/api/ufl/…` (`score/now`, `schedule/now`) |

The ESPN feeds are converted to the same game shape as the NHL's and cached by the Worker. Each feed is read at most once every few seconds per Cloudflare data centre, however many overlays are open. Football routes return the league's current week, so an overlay shows the next game all week.

## Admin page

`/admin/` isn't linked from the public pages. It accepts either the `ANALYTICS_READ_TOKEN` or a Twitch login listed in `ADMIN_TWITCH_LOGINS`. It shows usage, live overlays, errors, health checks and the Users table.

## Optional Twitch gate for Game Score

Turned off in production. When on, Game Score settings require a Twitch sign-in, and saved settings get a permanent `?profile=<id>` OBS link. Only viewers who follow the channel in `TWITCH_BROADCASTER_ID` (a numeric user ID) get through.

To turn it on, set `VITE_ENABLE_TWITCH_GATE=true` and `VITE_TWITCH_AUTH_BASE` in the frontend build. In the Worker, set `TWITCH_GATE_ENABLED = "true"`, `TWITCH_ALLOWED_ORIGIN`, `TWITCH_REDIRECT_URI` (the Worker's `/auth/twitch/callback`), `TWITCH_SUCCESS_REDIRECT_URL` and `TWITCH_BROADCASTER_ID`, plus the two secrets above. Register the Worker callback URL with Twitch.

## Versioning

The settings pages show `vX.Y.Z` from `package.json` and `build N` from the Pages workflow run number.

- `npm run version:patch`: fixes and small changes
- `npm run version:minor`: new features
- `npm run version:major`: changes that break existing OBS links or settings

## Tests

```bash
npm run build
node scripts/test-twitch-connect.mjs
node scripts/test-twitch-popup.mjs
node scripts/test-twitch-eventsub.mjs
node scripts/test-globe-profiles.mjs
node scripts/test-dancefloor.mjs
```

The scripts mock Twitch and use temporary local storage, so they need no account.
