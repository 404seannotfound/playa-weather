# Playa Weather

Weather for the Mars College campus near Bombay Beach, California, as a **community extension for
[mars-mcp](https://github.com/mars-college/mars-mcp)**. Once Mars approves it, every Martian's agent gets
`ext_playa-weather__forecast`, `__alerts`, `__conditions`, `__sky` and `__quakes`.

It is a stateless MCP server (Streamable HTTP, plain JSON responses) on Cloudflare Workers.

| Tool | What it returns | Source |
|---|---|---|
| `forecast` | Next 7 days in day/night periods with the forecaster's detailed text; `hourly: true` (+ `hours`, 1–48) for hour by hour | National Weather Service, Phoenix office, grid PSR 25,72 |
| `alerts` | Active watches, warnings and advisories (flash flood, wind, dust, freeze…) with what to do | National Weather Service |
| `conditions` | Temperature, feels-like, humidity, wind and gusts, sky, and estimated rain over the last 24/48/72 h (is the lake bed muddy?) | Open-Meteo model estimate, not an on-site gauge |
| `sky` | Sunrise, sunset, solar noon, daylight, moon phase, next new/quarter/full moons (moon raves); optional `date` | Computed locally, no network |
| `quakes` | Earthquakes near camp, which sits at the southern end of the San Andreas Fault: how many, the strongest and the most recent, with magnitude, time, depth, felt reports, and distance and direction from camp. `days` (1–30, default 7), `radius_km` (5–100, default 50), `min_magnitude` (default 1) | U.S. Geological Survey; one cached 100 km / 30-day window, filtered on the Worker |

## How Mars calls it

Per call, Mars sends `initialize` → `notifications/initialized` → `tools/list` → `tools/call`, all within
8 seconds and 256 KiB. Discovery is anonymous. `tools/call` carries `Authorization: Bearer <Ed25519 JWT>`
signed by Mars. This Worker checks it: `typ: mars-extension+jwt`, `alg: EdDSA`, `iss` = `MARS_ISSUER`,
`aud` = this endpoint's URL, `ext` = the slug, `exp = iat + 60`, against the keys at
`<MARS_ISSUER>/extensions/jwks.json`, fetched at most once a minute and cached for 10. Anything else gets a 401.
The tools are read-only and serve public data, so `jti` replay tracking is left out on purpose.

The Worker never redirects or compresses responses (Mars refuses both). It caches upstream answers per
isolate, uses 3-second upstream timeouts, and serves a clearly flagged stale copy if a weather service is down.

Mars re-reviews an extension whenever a tool's name, title, description, schema or annotations change.
Keep those static in `src/tools.ts` and put live data only in results.

## Configuration (`wrangler.jsonc` vars)

| Var | Default | Notes |
|---|---|---|
| `MARS_ISSUER` | `https://mcp.mars.college` | Unset means tool calls need no token. Use that for local experiments only. |
| `EXTENSION_SLUG` | `playa-weather` | Must equal the slug you submit. |
| `EXTENSION_URL` | empty | Empty: this Worker's own URL + `/mcp`. Set it only if Mars calls a different URL than the Worker sees. |
| `LATITUDE`, `LONGITUDE`, `PLACE_NAME`, `TIME_ZONE` | Bombay Beach | The campus location is not public, so the town is used. |

## Develop and test

```sh
npm install
npm test            # 42 unit tests: astronomy vs USNO, token rules, quake filtering, MCP shape vs the MCP SDK schemas Mars uses
npm run typecheck
npm run dev         # local Workers runtime at http://localhost:8787/mcp
```

It was also verified end to end in the local Workers runtime with mars-mcp's own extension client
(`src/extension-remote.ts`, unmodified) and tokens signed the way mars-mcp signs them, against the live
weather services.

## Deploy and submit

```sh
env -u CLOUDFLARE_API_TOKEN CI=true npx wrangler deploy
```

Then sign in to Mars MCP with Discord and call `extension_submit`:

```json
{ "slug": "playa-weather", "name": "Playa Weather",
  "description": "Forecast, alerts, recent rain, and sun and moon times for the Mars campus near Bombay Beach.",
  "url": "https://playa-weather.<your-subdomain>.workers.dev/mcp" }
```

Check `/extensions` or `extensions_list` for the review result.

Data: National Weather Service and U.S. Geological Survey (public domain); Open-Meteo (CC BY 4.0, credited in every `conditions` result).

## License

MIT. See [LICENSE](LICENSE).
