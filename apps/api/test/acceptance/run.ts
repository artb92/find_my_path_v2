/**
 * Runs every acceptance query against a running app and checks what was read, the route, and the
 * 10-second promise. Needs the real stack: docker compose up (or pnpm dev with BRouter and Ollama).
 *   pnpm test:acceptance [base URL, default http://localhost:3000/api] [text filter]
 */
import type { ApiError, Compass, LatLon, ParseResponse, PlaceRef, Route, RouteIntent } from "@find-my-path/shared";
import { NEW_REQUESTS, type NewRequest } from "./new-requests";
import { CASES, type AcceptanceCase } from "./queries";

const BASE = process.argv[2] ?? "http://localhost:3000/api";
const FILTER = process.argv[3]?.toLowerCase();
const LIMIT_MS = 10_000;
const TOLERANCE = { distance: 0.1, elevation: 0.2, elevationMinM: 60 };
const COMPASS_DEG: Record<Compass, number> = { N: 0, NE: 45, E: 90, SE: 135, S: 180, SW: 225, W: 270, NW: 315 };

class RequestFailed extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

async function post<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`${BASE}/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const json = (await res.json()) as T | ApiError;
  if (!res.ok) throw new RequestFailed((json as ApiError).error.code, (json as ApiError).error.message);
  return json as T;
}

function haversineKm(a: LatLon, b: LatLon) {
  const rad = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lon - a.lon) / 2) ** 2;
  return 12_742 * Math.asin(Math.sqrt(h));
}

const percent = (share: number) => `${Math.round(share * 100)}%`;
const closestKm = (route: Route, p: LatLon) => Math.min(...route.track.map(([lon, lat]) => haversineKm(p, { lat, lon })));
/** Times the route comes within 100 m of a spot, having been more than 400 m away in between. */
function visitsTo(route: Route, p: LatLon): number {
  let visits = 0;
  let away = true;
  for (const [lon, lat] of route.track) {
    const km = haversineKm(p, { lat, lon });
    if (away && km < 0.1) [visits, away] = [visits + 1, false];
    else if (km > 0.4) away = true;
  }
  return visits;
}
const placeText = (ref: PlaceRef | null) => (ref === null ? null : ref.type === "pin" ? `pin:${ref.label}` : ref.text);
const has = (text: string | null, name: string) => text !== null && text.toLowerCase().includes(name.toLowerCase());

function checkReading(intent: RouteIntent, reads: NonNullable<AcceptanceCase["reads"]>): string[] {
  const problems: string[] = [];
  const expect = (ok: boolean, what: string, got: unknown) => ok || problems.push(`read ${what} as ${JSON.stringify(got)}`);
  if (reads.start !== undefined) expect(has(placeText(intent.start), reads.start), "start", placeText(intent.start));
  if (reads.end !== undefined) expect(reads.end === null ? intent.end === null : has(placeText(intent.end), reads.end), "end", placeText(intent.end));
  const vias = intent.via.map((v) => placeText(v.place));
  for (const name of reads.via ?? []) expect(vias.some((v) => has(v, name)), `via ${name}`, vias);
  const avoided = intent.avoid.map(placeText);
  for (const name of reads.avoid ?? []) expect(avoided.some((a) => has(a, name)), `avoid ${name}`, avoided);
  for (const key of ["distanceKm", "elevationGainM", "direction", "bike", "outAndBack"] as const) {
    if (reads[key] !== undefined) expect(intent[key] === reads[key], key, intent[key]);
  }
  return problems;
}

function checkRoute(route: Route, c: AcceptanceCase): string[] {
  const problems: string[] = [];
  const { distanceKm, elevationGainM } = route.targets;
  const mayMiss = c.closestM !== undefined;
  if (mayMiss && route.ascentM < c.closestM!) problems.push(`the closest route climbs ${route.ascentM} m, at least ${c.closestM} m is possible`);
  if (route.missed && !mayMiss) problems.push(`missed the request: ${route.missed}`);
  if (!mayMiss && distanceKm !== null && Math.abs(route.distanceM / 1000 - distanceKm) > TOLERANCE.distance * distanceKm) {
    problems.push(`${(route.distanceM / 1000).toFixed(0)} km instead of ${distanceKm} km`);
  }
  if (!mayMiss && elevationGainM !== null && Math.abs(route.ascentM - elevationGainM) > Math.max(TOLERANCE.elevation * elevationGainM, TOLERANCE.elevationMinM)) {
    problems.push(`${route.ascentM} m of climbing instead of ${elevationGainM} m`);
  }
  const { busy, unpaved } = route.quality;
  if (c.busyAtMost !== undefined && busy > c.busyAtMost) problems.push(`${percent(busy)} on busy roads, at most ${percent(c.busyAtMost)} is fine`);
  if (c.unpavedAtLeast !== undefined && unpaved < c.unpavedAtLeast) problems.push(`${percent(unpaved)} unpaved, at least ${percent(c.unpavedAtLeast)} is possible`);
  for (const p of c.passes ?? []) {
    const km = closestKm(route, p);
    if (km > (p.nearKm ?? 1.5)) problems.push(`passes ${km.toFixed(1)} km from ${p.name}`);
  }
  if (c.rides) {
    const visits = visitsTo(route, c.rides);
    // Other roads of the ride may come by once more.
    if (visits < c.rides.times || visits > c.rides.times + 1) problems.push(`comes by ${c.rides.name} ${visits} times instead of ${c.rides.times}`);
  }
  for (const p of c.avoids ?? []) {
    const km = closestKm(route, p);
    if (km < 1) problems.push(`goes within ${km.toFixed(1)} km of ${p.name}`);
  }
  if (c.heads) {
    const start = route.waypoints[0]!;
    const far = route.track.reduce((a, b) => (haversineKm(start, { lat: b[1], lon: b[0] }) > haversineKm(start, { lat: a[1], lon: a[0] }) ? b : a));
    const x = (far[0] - start.lon) * Math.cos((start.lat * Math.PI) / 180);
    const bearing = ((Math.atan2(x, far[1] - start.lat) * 180) / Math.PI + 360) % 360;
    const off = Math.abs(((bearing - COMPASS_DEG[c.heads] + 540) % 360) - 180);
    if (off > 60) problems.push(`heads ${bearing.toFixed(0)}° instead of ${c.heads}`);
  }
  return problems;
}

interface Result {
  ok: boolean;
  line: string;
  ms: number;
  route?: Route;
}

async function run(c: AcceptanceCase): Promise<Result> {
  const pins = c.pins ?? [];
  const started = performance.now();
  let problems: string[] = [];
  let summary = "";
  let route: Route | undefined;
  try {
    const { intent } = await post<ParseResponse>("intent", { query: c.query, pins });
    problems = c.reads ? checkReading(intent, c.reads) : [];
    route = await post<Route>("routes", { intent, pins });
    summary = `${(route.distanceM / 1000).toFixed(0)} km, ${route.ascentM} m up${route.missed ? " (closest found)" : ""}, ${percent(route.quality.busy)} busy roads, ${percent(route.quality.unpaved)} unpaved, ${percent(route.quality.repeated)} repeated`;
    problems.push(...checkRoute(route, c));
    if (c.fails) problems.push(`expected ${c.fails}, got a route`);
  } catch (err) {
    if (!(err instanceof RequestFailed)) throw err;
    summary = `${err.code}: ${err.message}`;
    if (err.code !== c.fails) problems.push(c.fails ? `expected ${c.fails}` : "no route");
  }
  const ms = performance.now() - started;
  if (ms > LIMIT_MS) problems.push(`took more than ${LIMIT_MS / 1000} s`);
  const ok = problems.length === 0;
  return { ok, ms, route, line: `${ok ? "ok  " : "FAIL"} ${(ms / 1000).toFixed(1).padStart(4)} s  ${c.query}\n            ${summary}${ok ? "" : `\n            ✗ ${problems.join("\n            ✗ ")}`}` };
}

const cases = CASES.filter((c) => !FILTER || c.query.toLowerCase().includes(FILTER));
const results: Result[] = [];
for (const c of cases) {
  results.push(await run(c));
  console.log(results.at(-1)!.line);
}
const failures = results.filter((r) => !r.ok).length;
console.log(`\n${cases.length - failures}/${cases.length} acceptance queries pass`);

/** Scores to compare engines by. They don't fail the run. */
function scoreLine(name: string, group: Result[]) {
  if (group.length === 0) return;
  const mean = (of: (route: Route) => number) => percent(group.reduce((sum, r) => sum + of(r.route!), 0) / group.length);
  const times = group.map((r) => r.ms / 1000).sort((a, b) => a - b);
  console.log(
    `${name} (${group.length}): median ${times[times.length >> 1]!.toFixed(1)} s, slowest ${times.at(-1)!.toFixed(1)} s, ` +
      `${mean((r) => r.quality.busy)} busy roads, ${mean((r) => r.quality.unpaved)} unpaved, ${mean((r) => r.quality.repeated)} repeated`,
  );
}
const loops = results.filter((r) => r.route?.isLoop);
scoreLine("Loops", loops);
scoreLine("Loops with climbing asked", loops.filter((r) => r.route!.targets.elevationGainM !== null));
scoreLine("From A to B", results.filter((r) => r.route && !r.route.isLoop));

/** Requests the app should learn to read. Reported, not required, until it does. */
async function readNew({ query, reads, asks = [] }: NewRequest): Promise<"full" | "warned" | "misread"> {
  try {
    const { intent, notes } = await post<ParseResponse>("intent", { query, pins: [] });
    const problems = checkReading(intent, reads);
    // "Contains the name" is enough for the queries above; here extra words in a place are a misreading.
    if (reads.start && placeText(intent.start)?.toLowerCase() !== reads.start.toLowerCase()) problems.push(`read start as ${placeText(intent.start)}`);
    const extra = [...intent.via.map((v) => placeText(v.place)), ...intent.avoid.map(placeText)].length - (reads.via?.length ?? 0) - (reads.avoid?.length ?? 0);
    if (extra > 0) problems.push("read a place that isn't one");
    if (problems.length === 0 && asks.length === 0) return "full";
    return notes.length ? "warned" : "misread";
  } catch (err) {
    if (err instanceof RequestFailed) return "warned";
    throw err;
  }
}
if (!FILTER) {
  const readings: string[] = [];
  for (const request of NEW_REQUESTS) {
    const reading = await readNew(request);
    readings.push(reading);
    if (reading === "misread") console.log(`misread without a warning: ${request.query}`);
  }
  const count = (kind: string) => readings.filter((r) => r === kind).length;
  console.log(`New requests (${readings.length}): ${count("full")} read in full, ${count("warned")} with a warning, ${count("misread")} misread without one`);
}
process.exitCode = failures ? 1 : 0;
