# FindMyPath

Describe a bike ride in plain words ("80 km loop from Versailles with 500 m of climbing") and get a route on a map, its elevation profile, and a GPX file for Garmin, Strava or Komoot.

Coverage: Île-de-France for now; all of France later.

## Run it locally

Needs Docker. From the repo root:

```sh
docker compose up --build
```

Then open http://localhost:3000.

The first start downloads the routing data for Île-de-France (about 300 MB) and the local language model (about 2 GB). The app is up once the `api` container starts; later starts take seconds.

Optional settings (another model, Claude instead of the local model, a different port) go in a `.env` file: see `.env.example`.

## How it works

```
text ──► intent (start, finish, stops, places to avoid, direction, distance, climbing, bike)
            │  rules read common phrasings instantly; the local model (Ollama) or Claude
            │  only sees the rest; editable in "Route settings"
            ▼
places ──► coordinates        BAN address base + Photon (OpenStreetMap), typo tolerant
            ▼
planner ──► waypoints ──► BRouter (self-hosted bike routing, elevation included)
            │  loops: tries shapes in every direction (or the one asked), and loops
            │  over known climbs when climbing is asked; tunes their size to hit the
            │  distance, keeps out of avoided places, rejects roads ridden twice;
            │  stops searching after 6 s so a route comes back within 10 s
            ▼
route ──► map, elevation profile, GPX
```

- `apps/web`: Next.js page, MapLibre map, elevation profile, GPX export.
- `apps/api`: Hono API. Modules: `intent` (text to parameters), `geocoding`, `routing` (BRouter adapter), `climbs` (the climb index), `planner` (the route search).
- `packages/shared`: request and response types shared by both.
- `docker/brouter`: BRouter server image; downloads its routing tiles on first start.
- `tools/climbs` → `data/climbs`: every climb in the area (bottom, top, length, gain, grade), found offline from Overture Maps roads and Copernicus elevation. Rebuild with `docker compose run --rm climbs`.
- `tools/places` → `data/places`: places riders name that address searches miss. The cycling rings and climbs are kept by hand in `tools/places/cycling.json` (add one there, with other names for it); parks, forests, castles, monuments, stations and roads called "Côte de …" come from OpenStreetMap (© OpenStreetMap contributors, ODbL). Rebuild with `docker compose run --rm --build places`.
- `tools/roads` → `data/roads`: the road network with climbing, surface, traffic and turn restrictions, for the route engine that will replace BRouter (`apps/api` module `roads`; set `ROUTING_ENGINE=memory` to try it; it searches on up to 4 threads and takes about 700 MB of memory). Build it with `docker compose run --rm roads` (about 400 MB of OpenStreetMap data to download, then a minute). Sources to credit: © OpenStreetMap contributors (ODbL) and IGN RGE ALTI (Licence Ouverte 2.0).

When no route matches the request within 10% on distance and 20% on climbing, the closest one found is returned with a message saying what it misses. Hilly loops chain real climbs, zigzagging between them and riding one twice when there is nothing else around.

## Develop without Docker

```sh
pnpm install
pnpm dev          # web on :3000, api on :8787
pnpm lint && pnpm typecheck && pnpm test
pnpm test:acceptance   # every query in apps/api/test/acceptance/queries.ts, against the running app (docker compose up)
```

The acceptance run ends with quality scores (time, busy, unpaved and repeated roads) to compare engines by, and counts how many of `new-requests.ts` the app reads. Neither can fail the run. Every pull request also runs lint, type checks, unit tests and the build on GitHub.

`pnpm dev` expects BRouter on `localhost:17777` and Ollama on `localhost:11434` (for example `docker compose up brouter ollama`, with their ports published).
