# Keylight Stream Tools

Free browser-source overlays for Twitch streamers. Set one up on a web page, copy its link into OBS, and go live.

**Use them at [stream.keylight.ca](https://stream.keylight.ca).** You don't need to install anything, and Twitch sign-in is only needed for Globe Check-In and Dancefloor.

## The tools

### Game Score

A live scorebug for the game you're watching on stream.

- **Sports:** NHL, soccer, NFL, college football (NCAAF) and UFL.
- **Follows your teams:** pick one or more teams, or leave it on Auto and it shows the best live or upcoming game. When several games are live it shows them together, or rotates through them in the compact layout.
- **During the game:** score, period or quarter, and clock. For hockey: power plays, empty nets, penalties and the goal scorer with assists. For football: possession, and down and distance.
- **Goal celebrations:** a full-scorebug animation when your team scores (Logo Storm, Arena Jumbotron or Logo Rain), with an optional goal horn. Football gets TOUCHDOWN! and FIELD GOAL!
- **Looks:** four styles (Broadcast, Classic, Minimal, Arena) and two layouts (stacked or a compact bar).
- **Before and after:** countdown to puck drop or kickoff, records, TV networks, pregame stats (NHL), and the final score until the next game.
- **Languages:** English and French, picked from the browser's language (add `&lang=fr` or `&lang=en` to the link to force one).

Open [stream.keylight.ca/game-score](https://stream.keylight.ca/game-score/), choose a sport and team, and copy the link into an OBS **Browser** source.

| | Stacked layout | Compact layout |
|---|---|---|
| **NHL** | <img src="docs/images/game-score-nhl-stacked.png" alt="NHL final score, stacked layout: Boston 1, Carolina 4, with shots on goal and the last goal scorer" width="320"> | <img src="docs/images/game-score-nhl-compact.png" alt="NHL compact bar before puck drop: Columbus at New York Rangers with a countdown and both records" width="420"> |
| **NFL** | <img src="docs/images/game-score-nfl-stacked.png" alt="NFL live score, stacked layout: Giants 7, Seahawks 17 in the second quarter, 2nd and goal in the red zone" width="320"> | <img src="docs/images/game-score-nfl-compact.png" alt="NFL compact bar: Giants 7, Seahawks 17, second quarter, Giants ball on 2nd and goal" width="420"> |
| **Soccer** | <img src="docs/images/game-score-soccer-stacked.png" alt="Soccer full-time score, stacked layout: Bournemouth 1, Arsenal 4" width="320"> | <img src="docs/images/game-score-soccer-compact.png" alt="Soccer compact bar at full time: Bournemouth 1, Arsenal 4" width="420"> |

### Globe Check-In

A spinning 3D globe that fills up as viewers type `!checkin <city>` in your Twitch chat. New check-ins can rotate into view and zoom in, and countries light up as people from them check in. Connect your Twitch account at [stream.keylight.ca/globe](https://stream.keylight.ca/globe/), save your look, and use the permanent link `stream.keylight.ca/globe/<your-channel>` in OBS.

<img src="docs/images/globe.png" alt="3D globe with viewer names pinned on Montréal, Toronto, Vancouver, New York, Mexico City, São Paulo and Europe, and the countries they're in highlighted" width="420">

### Dancefloor

Turns channel point rewards, Bits, subscriptions and gift subs into dancing stick figures that wear the viewer's Twitch avatar. Each trigger has its own dance time, with a queue when the floor is full. Connect at [stream.keylight.ca/dancefloor](https://stream.keylight.ca/dancefloor/). Your overlay keeps listening for Twitch events after you close the settings page.

The screenshots use real games; the globe's viewer names are made up. All three tools are experimental. Feedback and bug reports are welcome in [Issues](../../issues).

## Where the data comes from

- **NHL:** the NHL's public web API.
- **Soccer, NFL, college football, UFL:** ESPN's public scoreboards.
- **Globe locations:** [OpenStreetMap](https://www.openstreetmap.org/copyright) (Nominatim), cached so each place is looked up once.
- **Twitch:** sign-in, chat and EventSub, through Twitch's official APIs.

Scores can trail the TV broadcast by a few seconds. The CFL isn't supported yet because no free live CFL feed is available.

This project isn't affiliated with or endorsed by the NHL, NFL, NCAA, UFL, ESPN or Twitch. Team names and logos belong to their owners and are shown only to identify the teams in a game.

## Privacy

The tools collect as little as they need to work and to fix problems:

- **No account is needed** for Game Score. Its links carry a random install ID so that loads from the same setup can be counted together. It isn't tied to your name.
- **Usage and error data:** which tool and settings are in use, the app version, errors the overlay hit, and approximate location (country, region, city), internet provider and browser type, as reported by Cloudflare. If you type your Twitch channel in setup, it's stored with your overlay.
- **IP addresses aren't stored.** For debugging, only a shortened network prefix (the first three parts of an IPv4 address, or the first three groups of an IPv6 one) is kept, as a keyed hash that only the site's admin page shows. Cloudflare keeps a 1% sample of request logs for 7 days, and the admin can look those up when debugging.
- **Twitch sign-in** stays in your browser tab and is never put in OBS links. For Dancefloor's background listener, the Twitch token is stored encrypted on the server until you disconnect.
- **Globe check-ins** store the viewer's Twitch name and the place they typed, until the streamer clears them.

## For developers

The frontend is React, TypeScript and Vite, hosted on GitHub Pages. The backend is a Cloudflare Worker with D1 and a Durable Object.

```bash
npm install
npm run dev   # Worker on :8787 and the app on http://localhost:5173
```

| Path | Contents |
|---|---|
| `src/` | React pages, overlay components and shared code |
| `worker/` | Cloudflare Worker: sports proxy, Twitch, profiles, analytics, Dancefloor rooms |
| `game-score/`, `globe/`, `dancefloor/`, `admin/` | HTML entry pages for each tool |
| `scripts/` | Local test scripts (Twitch is mocked) |
| `docs/` | Detailed guides |

- [Running and deploying your own copy](docs/self-hosting.md): setup, configuration, secrets, sports routes, admin page
- [Globe Check-In internals](docs/globe.md)
- [Dancefloor internals](docs/dancefloor.md)

## Credits

Built by **DJMoneyKey**: [Twitch](https://www.twitch.tv/djmoneykey) · [Instagram](https://instagram.com/dj_moneykey) · [GitHub](https://github.com/patrickmoniqui)
