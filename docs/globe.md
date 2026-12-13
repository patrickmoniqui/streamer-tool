# Globe Check-In: setup and internals

The Globe settings page has a **Connect with Twitch** button. Sign-in selects
the verified Twitch channel and loads its saved settings. Choose the appearance,
click **Save changes**, then copy the permanent OBS URL:

```text
https://your-domain/globe/yourusername
```

The URL stays the same when settings change. The overlay loads its channel's
saved settings and checks for updates every five seconds. Labels, animations,
background transparency, and globe color update without replacing the OBS link.
The **Zoom animation** toggle is off by default. When enabled, new check-ins
rotate into view, zoom in briefly, then return to the normal view. It also works
when **Animate new check-ins** is off. `!checkin me` does not trigger zoom.
The zoom toggle is saved with the other settings and uses the same permanent URL.
Countries with check-ins use the configured globe color at 30% opacity inside
their highlighted borders, including the current animated
check-in before its marker is placed. Highlights follow the marker list and clear
when the corresponding check-ins are removed.
The link becomes available after settings have been saved. Changes in the preview
remain drafts until **Save changes** succeeds. Legacy query-string overlay links
continue to work, with explicit query settings retained as overrides.

Globe's direct sign-in runs entirely in the browser using Twitch's implicit OAuth flow.
The public Client ID supplied for this app is included by default; no client
secret or Worker OAuth callback configuration is required for globe sign-in.
The app validates the returned token with Twitch and saves the expiring credential
in session storage for this browser tab. The launcher, Globe, and Dancefloor reuse
that session across navigation and reloads, validating it with Twitch before
restoring the connection and hourly while settings remain open. Disconnect removes
the shared session; expired or revoked tokens require sign-in again. Closing the
tab ends the session. Tokens are removed from the callback address immediately
and never enter OBS links or public profiles. Browser storage must be available
to retain sign-in across pages. Draft globe settings are saved locally; published
settings are stored in the Worker's D1 database.

The Worker exposes public `GET /api/globe/profiles/:channel` and authenticated
`PUT /api/globe/profiles/:channel`. Every save validates the Bearer token directly with Twitch and checks that the account owns the channel. Settings are keyed by
Twitch user ID, and the public username selects the overlay profile. The Worker
uses the supplied public Client ID by default; if you override the frontend's
`VITE_TWITCH_CLIENT_ID`, set the same `TWITCH_CLIENT_ID` on the Worker. No client
secret is required for this API. Configure `VITE_API_BASE_URL` and the Worker's
`ANALYTICS_DB` binding as for globe markers.

The `globe_profiles` table is included in `worker/sql/globe.sql` and is also created
on demand. To initialize it explicitly:

```bash
npx wrangler d1 execute nhl-live-feed-analytics --remote --file worker/sql/globe.sql
```

In the Twitch developer console, register the exact globe settings URL under
**OAuth Redirect URLs**, for example:

```text
https://stream.keylight.ca/globe/
http://localhost:5173/globe/
```

Use the actual deployed URL, including any repository prefix and trailing slash.
By default the app uses the current settings page's URL without its query or
fragment. An extensionless `/globe` path is normalized to `/globe/`. If you use
`/globe/index.html`, register that exact URL too or configure a canonical redirect.

Optional frontend overrides:

```bash
VITE_TWITCH_CLIENT_ID=6vii4ube47seid33yqelo7gdh3cxz9
VITE_TWITCH_REDIRECT_URI=https://stream.keylight.ca/globe/
```

A configured redirect must be a globe settings page on the same app origin with
no query or fragment. GitHub Pages builds read these overrides from repository
variables. Changing them requires rebuilding the frontend. Existing Worker-backed
Game Score sign-in and saved profiles remain separate.

Run the mocked OAuth, rendered link controls, and chat connection regression
checks with `node scripts/test-twitch-connect.mjs`. Run the local Worker/D1 profile
checks with `node scripts/test-globe-profiles.mjs`; all Twitch responses are mocked.
