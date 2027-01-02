import type { Bike, LatLon, TrackPoint } from "@find-my-path/shared";
import { DomainError } from "../../lib/errors";
import { fetchWithTimeout } from "../../lib/http";
import { BrouterResponseSchema } from "./routing.schema";

/** A circle the route must not enter. */
export interface NoGoZone extends LatLon {
  radiusM: number;
}

export interface RouteOptions {
  avoid?: NoGoZone[];
  signal?: AbortSignal;
}

export interface Road {
  /** Trunk, primary or secondary, with no cycle lane. */
  busy: boolean;
  unpaved: boolean;
}

export interface RoutedTrack {
  track: TrackPoint[];
  /** The road leading to each point of the track. */
  roads: Road[];
  /** Traffic lights along the way: stop-and-go riding, and a sign of a dense town centre. */
  trafficLights: number;
}

export interface LoopRequest {
  /** The start, then the places to pass, in order. */
  stops: LatLon[];
  /** Legs to ride as they are, by the index of the stop they end at. */
  fixed: number[];
  distanceM: number;
  climbM: number | null;
  /** Compass bearing to head towards. */
  headingDeg: number | null;
  bike: Bike;
}

export interface RoutingAdapter {
  /** Who to credit for the roads and elevation. */
  credit: string;
  /** Rideable track through the given points, in order. */
  route(points: LatLon[], bike: Bike, options?: RouteOptions): Promise<RoutedTrack>;
  /** Loops found on the road network itself, for engines that can. None when nothing fits. */
  loops?(request: LoopRequest, options?: RouteOptions): Promise<RoutedTrack[]>;
}

/**
 * Stock BRouter profiles: all keep bikes off motorways; fastbike prefers smooth paved roads, trekking accepts good
 * tracks. Out of the box fastbike and trekking barely mind traffic, and gravel is as happy on tarmac as on tracks.
 */
const BROUTER_PROFILES: Record<Bike, { profile: string; settings: Record<string, string> }> = {
  road: { profile: "fastbike", settings: { consider_traffic: "1" } },
  gravel: { profile: "gravel", settings: { prefer_unpaved_paths: "1" } },
  trekking: { profile: "trekking", settings: { consider_traffic: "1" } },
};

const TIMEOUT_MS = 45_000;

/**
 * BRouter's second, exact search pass costs ~3x the time through dense towns like Paris, for routes
 * that come out within 0.1% of the same cost on Île-de-France roads. The planner tries many shapes
 * within 10 s, so it skips that pass.
 */
const SKIP_EXACT_PASS = "-1";

export function createBrouterAdapter(baseUrl: string): RoutingAdapter {
  return {
    credit: "Roads © OpenStreetMap contributors",
    async route(points, bike, { avoid = [], signal } = {}) {
      const url = new URL(`${baseUrl.replace(/\/$/, "")}/brouter`);
      url.searchParams.set("lonlats", points.map((p) => `${p.lon.toFixed(6)},${p.lat.toFixed(6)}`).join("|"));
      const { profile, settings } = BROUTER_PROFILES[bike];
      url.searchParams.set("profile", profile);
      for (const [name, value] of Object.entries(settings)) url.searchParams.set(`profile:${name}`, value);
      url.searchParams.set("alternativeidx", "0");
      url.searchParams.set("format", "geojson");
      url.searchParams.set("profile:pass2coefficient", SKIP_EXACT_PASS);
      if (avoid.length) {
        url.searchParams.set("nogos", avoid.map((z) => `${z.lon.toFixed(6)},${z.lat.toFixed(6)},${Math.round(z.radiusM)}`).join("|"));
      }

      const res = await fetchWithTimeout(url.toString(), { timeoutMs: TIMEOUT_MS, signal, service: "The routing engine" });
      if (!res.ok) {
        const detail = await res.text().catch(() => "");
        console.warn(`BRouter ${res.status}: ${detail.slice(0, 300)}`);
        if (/datafile .* not found/i.test(detail)) {
          throw new DomainError("upstream_unavailable", "The routing engine is missing the map data for this area.");
        }
        if (/lookup version mismatch/i.test(detail)) {
          throw new DomainError("upstream_unavailable", "The routing engine is out of date for its map data.");
        }
        if (/not mapped|island/i.test(detail)) {
          throw new DomainError("no_route", "One of the points is too far from any rideable road.");
        }
        throw new DomainError("no_route", "The routing engine couldn't connect these points.");
      }
      const body = BrouterResponseSchema.parse(await res.json());
      const feature = body.features[0]!;
      let lastEle = 0;
      const track = feature.geometry.coordinates.map(([lon, lat, ele]): TrackPoint => {
        if (ele !== undefined) lastEle = ele;
        return [lon!, lat!, lastEle];
      });
      const messages = feature.properties?.messages ?? [];
      return { track, roads: roadsAlong(track, messages), trafficLights: countTrafficLights(messages) };
    },
  };
}

const BUSY = /\bhighway=(?:trunk|primary|secondary)(?:_link)?(?!\S)/;
const CYCLE_LANE = /\bcycleway(?::\w+)?=(?:lane|track|share_busway|opposite_lane|opposite_track)(?!\S)/;
const PAVED = /\bsurface=(?:paved|asphalt|concrete|paving_stones|sett|cobblestone|metal|wood)(?!\S)|\btracktype=grade1(?!\S)/;
const UNPAVED = /\bhighway=(?:track|path|bridleway)(?!\S)|\bsurface=/;

export const roadOf = (wayTags: string): Road => ({
  busy: BUSY.test(wayTags) && !CYCLE_LANE.test(wayTags),
  unpaved: UNPAVED.test(wayTags) && !PAVED.test(wayTags),
});

/** Each message row covers the track up to the point it names, in millionths of a degree. */
function roadsAlong(track: TrackPoint[], [header, ...rows]: string[][]): Road[] {
  const [lon, lat, tags] = ["Longitude", "Latitude", "WayTags"].map((name) => header?.indexOf(name) ?? -1) as [number, number, number];
  const stretches = rows.map((row) => ({ end: `${row[lon]},${row[lat]}`, road: roadOf(row[tags] ?? "") }));
  let at = 0;
  return track.map(([x, y], i) => {
    const { end, road } = stretches[at] ?? { end: "", road: roadOf("") };
    if (i > 0 && at < stretches.length - 1 && end === `${Math.round(x * 1e6)},${Math.round(y * 1e6)}`) at++;
    return road;
  });
}

function countTrafficLights([header, ...rows]: string[][]): number {
  const column = header?.indexOf("NodeTags") ?? -1;
  if (column < 0) return 0;
  return rows.filter((row) => /traffic_signals/.test(row[column] ?? "")).length;
}

/** Straight lines densified every ~50 m, with elevation from `elevationAt`. Ignores no-go zones. For tests. */
export function createFakeRoutingAdapter(
  elevationAt: (p: LatLon) => number = () => 0,
  roadAt: (p: TrackPoint) => Road = () => ({ busy: false, unpaved: false }),
): RoutingAdapter & { calls: LatLon[][]; avoided: NoGoZone[][] } {
  const calls: LatLon[][] = [];
  const avoided: NoGoZone[][] = [];
  return {
    credit: "Fake roads",
    calls,
    avoided,
    async route(points, _bike, { avoid = [] } = {}) {
      calls.push(points);
      avoided.push(avoid);
      const track: TrackPoint[] = [];
      for (let i = 0; i < points.length - 1; i++) {
        const a = points[i]!;
        const b = points[i + 1]!;
        const approxM = Math.hypot((b.lat - a.lat) * 111_000, (b.lon - a.lon) * 73_000);
        const steps = Math.max(1, Math.round(approxM / 50));
        for (let s = i === 0 ? 0 : 1; s <= steps; s++) {
          const p = { lat: a.lat + ((b.lat - a.lat) * s) / steps, lon: a.lon + ((b.lon - a.lon) * s) / steps };
          track.push([p.lon, p.lat, elevationAt(p)]);
        }
      }
      return { track, roads: track.map(roadAt), trafficLights: 0 };
    },
  };
}
