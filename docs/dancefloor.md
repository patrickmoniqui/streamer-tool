# Dancefloor: setup and internals

Dancefloor displays stick figures with Twitch avatar heads on a transparent OBS
browser source. Settings are at `/dancefloor/`; each channel has a permanent
`/dancefloor/<channel>` OBS URL. Dancers stay on a single row and shrink to fit.

## Connect and receive events

1. Run `npm run dev`, which initializes local storage and starts the Worker and Vite.
2. Open `http://localhost:5173/dancefloor/` and click **Connect with Twitch**.
3. Allow the Twitch sign-in popup, select your triggers, and **Save changes**.
4. Confirm the status says **Listening for Twitch events**.
5. Copy the OBS URL into a 1920 × 1080 Browser Source.
6. Once the status says **Listening for Twitch events in the background**, close settings if desired.

Each channel's Durable Object connects to `wss://eventsub.wss.twitch.tv/ws` and
subscribes with the streamer's user access token after the welcome message.
Settings starts the connection once; closing settings, signing out of the browser
by closing the tab, or closing OBS does not stop it. **Stop background connection**
or the shared account's **Disconnect** button stops it explicitly. OBS polls its
public snapshot every two seconds and contains no credentials.

The same Twitch application/public Client ID and Globe popup callback are used.
Register the exact Globe settings URL in Twitch (including
`http://localhost:5173/globe/` for local work). Optional `VITE_TWITCH_CLIENT_ID` /
`VITE_TWITCH_REDIRECT_URI` overrides follow Globe's rules. If overriding the Client
ID, set the Worker's `TWITCH_CLIENT_ID` to match. No Twitch client secret, webhook,
HTTPS tunnel, or separate OAuth callback is needed.

The browser-tab session still supports navigating between tools. For background
events, the owner-authenticated connect endpoint encrypts the validated token
with AES-GCM and channel-specific authenticated data before storing it in the
Durable Object. The encryption key is a Worker secret; tokens never enter public
snapshots, OBS links, D1 profiles, or logs. Open settings once after upgrading from
the browser receiver to start the background connection.

Enable the reward trigger, choose the existing reward, and **Save changes**.
After the background status says **Listening**, redeem the reward. The live floor
shows the current OBS dancers; simulation buttons remain local. Connection status
and last-event feedback are supplied by the backend.

The receiver handles keepalives, reconnect backoff, and Twitch-directed socket
handoffs. Minute alarms restore the connection following an object restart;
dancer/queue timers also advance without OBS. Tokens are validated at least hourly
while active. The current implicit OAuth flow has no refresh token: expiration or
revocation stops the receiver and requests sign-in again. A temporary network
failure retries automatically. Twitch cannot replay notifications missed during
an actual network outage; closing settings is no longer a network outage.

Outgoing Durable Object WebSockets do not hibernate and count toward Cloudflare
active-duration usage. Disabling all triggers closes the socket; stopping the
background connection also deletes its encrypted credential.

## Triggers, appearance, and queue

Independent triggers: existing custom rewards, Bits amounts per cheer,
new non-gift subscriptions, resub chat announcements, and gift givers once per
gift event/batch. All start off. Each defaults to 60 seconds; Bits default to a
100-Bit minimum. Requested scopes are `channel:read:redemptions`, `bits:read`, and
`channel:read:subscriptions`. Redemptions are observed without fulfilling or
refunding them. Anonymous events use a generic avatar and “Anonymous” label.

Use **+ Add variant** under an enabled trigger to assign different durations (1–600 seconds).
For example, 100 Bits → 120 seconds and 1,000 Bits → 600 seconds. Only the highest
matching threshold applies to each cheer; durations do not stack across variants.
New subscriptions and resubs can use Any tier, Tier 1 / Prime, Tier 2, or Tier 3;
an exact tier overrides the Any tier fallback. Gift variants combine a minimum
batch count and tier: the highest matching count wins, then an exact tier breaks
a tie. A gift batch awards one duration to its giver, never one per recipient.
Channel point variants select different existing rewards. Duplicate conditions
are rejected. Up to 20 variants are supported per trigger (four tier choices for
subs/resubs). Existing saved single rules retain their behavior. Click **Save
changes** to apply variants to the background receiver and OBS.

Each viewer has one dancer. Repeat events extend their remaining stay to at most
ten minutes. The floor defaults to 20 dancers (configurable 1–50). Up to 100
viewers can wait in FIFO order for at most two minutes. Queued repeat events add
time without changing their position or wait deadline; admission grants their
full pending dance time. New admissions are dropped when the queue is full.
Reducing capacity removes the oldest active dancers. **Clear live floor** removes
active/queued dancers and resets counts.

Configure size, names, accent color, transparent background, and an optional floor
image. Stick figures use Twitch profile pictures as circular heads and a set of
original dance animations. A seeded random
assignment chooses a move for each admission and keeps it stable across snapshot
updates and time extensions. Stick figures, avatar outlines, and names use each
viewer’s Twitch chat color, cached for one hour. Viewers without a color, anonymous
supporters, and failed lookups use a stable generated color. Names remain optional; reduced-motion preferences
show a static pose.
The live floor shows the current OBS dancers; simulation buttons open a local
preview. **Save changes** publishes appearance and triggers, and
**Test in OBS** sends a manual dancer using saved settings. Only changes to saved
subscription rules restart the socket; appearance and duration changes apply
without interrupting the listener.

## Deployment and API

Deploy the Worker and static frontend as usual. Initialize these additive tables
before the first Worker deployment (the Worker workflow does this automatically):

```bash
npx wrangler d1 execute ANALYTICS_DB --remote --config worker/wrangler.toml --file worker/sql/dancefloor.sql
npm run deploy:worker
npm run build
```

Keep `DANCEFLOOR_ROOMS` and its existing SQLite migration. D1 stores profiles and
avatar/chat-color caches; the channel room stores dancers, alarms, connection
status, and the encrypted Twitch credential. Existing profiles and OBS links stay
valid. The legacy webhook endpoint returns 410.

Production requires a strong random `DANCEFLOOR_ENCRYPTION_KEY` Worker secret.
The GitHub Worker workflow provisions it from the repository secret of the same
name before deployment. It also explicitly assigns the deployed version at 100%
to complete the Durable Object rollout. Settings retries automatically if it
reaches a room still running the previous version. For a manual deployment, provision it with
`npx wrangler secret put DANCEFLOOR_ENCRYPTION_KEY --config worker/wrangler.toml`.
Keep the key stable across deployments; replacing it requires owners to reconnect.
Never use a `VITE_` variable for this key. `npm run dev` generates a separate key in
the ignored `worker/.dev.vars` file automatically, without replacing other values.

`GET /api/dancefloor/channels/:channel/snapshot` is public and returns appearance,
active dancers, absolute expiries, server time, revision, queue/drop counts, and non-secret connection status.
Other endpoints validate the broadcaster's Bearer token and select the channel
from its verified Twitch identity:

- `GET /api/dancefloor/me`: saved configuration and floor snapshot
- `POST /api/dancefloor/me/connect`: start/resume the encrypted background connection
- `POST /api/dancefloor/me/disconnect`: stop it and delete the stored credential
- `GET /api/dancefloor/me/rewards`: existing channel rewards
- `PUT /api/dancefloor/me/profile`: validate/save configuration
- `POST /api/dancefloor/me/events`: relay a WebSocket notification
- `POST /api/dancefloor/me/test`: add a 60-second broadcaster dancer
- `POST /api/dancefloor/me/clear`: clear floor and queue

The relay accepts only authenticated owner requests. It checks channel/event
metadata, applies the saved trigger rules and duration, resolves avatars itself,
and deduplicates message IDs in the room. This is an owner-controlled relay;
relayed browser notifications are not server-signed Twitch webhooks.

## Verification and troubleshooting

```bash
node scripts/test-twitch-eventsub.mjs
node scripts/test-dancefloor.mjs
node scripts/test-twitch-popup.mjs
node scripts/test-twitch-connect.mjs
node scripts/test-globe-profiles.mjs
npm run build
```

Tests mock Twitch and WebSocket traffic and use temporary local D1/room storage.
They cover all triggers, caps, queue expiry, duplicate delivery, server filtering,
ownership, restart recovery, handoffs, reconnects, failed relay delivery, token
expiry/revocation, encryption, background-only delivery, backend restart recovery,
explicit disconnect, and popup validation/cleanup.

- If port 8787 refuses connections, stop the old Vite process and run `npm run dev`
  again so both services start. Frontend-only mode is `npm run dev:frontend`.
- If sign-in cannot open, allow popups for the site. An invalid redirect error
  requires registering the exact Globe callback URL in Twitch.
- If subscriptions fail, reconnect to grant the requested scopes, check the
  selected reward is enabled, and inspect the backend connection status in settings.
- If settings fail to save, verify the Worker is running, D1 is initialized, and
  its public Client ID matches the frontend's override.

Before wider release, validate real rewards, cheers, sub variants, and gifts on
one connected channel. Verify transparent rendering and crowded layouts in OBS,
then close settings and confirm new events still reach OBS. Browser
visual inspection and live Twitch validation require an available browser and
channel; automated tests do not substitute for those checks.
