import type { Bike, LatLon, TrackPoint } from "@find-my-path/shared";
import { DomainError } from "../../lib/errors";
import type { NoGoZone, Road, RoutedTrack, RoutingAdapter } from "../routing";
import { arcCosts, type ArcCosts } from "./roads.costs";
import { loadRoadNetwork, type RoadNetwork } from "./roads.file";
import { createRoadGraph, CYCLE_LANE, TRAFFIC_LIGHTS, type Snap } from "./roads.graph";
import { createSearch } from "./roads.search";

/** Places further than this from any road can't be ridden to. */
const MAX_SNAP_M = 1000;
/** A road worse by 1 per metre must be this much closer to be the one a place is on. */
const SNAP_TASTE_M = 25;

const BUSY_CLASSES = new Set(["trunk", "primary", "secondary"]);
const UNPAVED_SURFACES = new Set(["good_gravel", "rough"]);

const CREDIT = "Roads © OpenStreetMap contributors. Elevation: IGN RGE ALTI";

/** Routes on the road network held in memory. */
export function createRoadRouter(net: RoadNetwork): RoutingAdapter {
  const graph = createRoadGraph(net);
  const cheapestLeg = createSearch(graph);
  const costsByBike = new Map<Bike, ArcCosts>();
  const costsFor = (bike: Bike) => costsByBike.get(bike) ?? costsByBike.set(bike, arcCosts(graph, bike)).get(bike)!;
  const busyClass = net.classes.map((name) => BUSY_CLASSES.has(name));
  const unpavedSurface = net.surfaces.map((name) => UNPAVED_SURFACES.has(name));

  function snap(p: LatLon, { costs }: ArcCosts, blocked: Set<number>): Snap {
    for (const radiusM of [100, 300, MAX_SNAP_M]) {
      let best: Snap | null = null;
      let bestScore = Infinity;
      for (const edge of graph.edgesNear(p, radiusM)) {
        if (blocked.has(edge)) continue;
        const found = graph.snapTo(p, edge);
        if (found.distanceM > radiusM) continue;
        const perMetre = Math.min(costs[2 * edge]!, costs[2 * edge + 1]!) / Math.max(net.edgeLengthM[edge]!, 1);
        const score = found.distanceM + SNAP_TASTE_M * perMetre;
        if (score < bestScore) [best, bestScore] = [found, score];
      }
      if (best) return best;
    }
    throw new DomainError("no_route", "One of the points is too far from any rideable road.");
  }

  function edgesIn(zones: NoGoZone[]): Set<number> {
    const inside = zones.flatMap((zone) => [...graph.edgesNear(zone, zone.radiusM)].filter((edge) => graph.snapTo(zone, edge).distanceM < zone.radiusM));
    return new Set(inside);
  }

  const roadOf = (edge: number): Road => ({
    busy: busyClass[net.edgeClass[edge]!]! && !(net.edgeFlags[edge]! & CYCLE_LANE),
    unpaved: unpavedSurface[net.edgeSurface[edge]!]!,
  });

  /** The points of an arc strictly between two places on it, or its ends, in riding order. */
  function pointsAlong(arc: number, from: Snap | null, to: Snap | null): number[] {
    const edge = arc >> 1;
    const back = (arc & 1) === 1;
    const [low, high] = back ? [to, from] : [from, to];
    const first = low ? low.after + 1 : net.edgePoints[edge]!;
    const last = high ? high.after : net.edgePoints[edge + 1]! - 1;
    const points = Array.from({ length: Math.max(0, last - first + 1) }, (_, i) => first + i);
    return back ? points.reverse() : points;
  }

  const trackPoint = (p: number): TrackPoint => [net.pointLon[p]! / 1e6, net.pointLat[p]! / 1e6, net.pointEleDm[p]! / 10];
  function snapPoint({ lon, lat, after }: Snap): TrackPoint {
    const [aLon, aLat, aEle] = trackPoint(after);
    const [bLon, bLat, bEle] = trackPoint(after + 1);
    const span = Math.hypot(bLon - aLon, bLat - aLat);
    const t = span > 0 ? Math.hypot(lon - aLon, lat - aLat) / span : 0;
    return [lon, lat, aEle + t * (bEle - aEle)];
  }

  return {
    credit: CREDIT,
    async route(points, bike, { avoid = [], signal } = {}): Promise<RoutedTrack> {
      const taste = costsFor(bike);
      const blocked = edgesIn(avoid);
      const places = points.map((p) => snap(p, taste, blocked));
      const track: TrackPoint[] = [snapPoint(places[0]!)];
      const roads: Road[] = [roadOf(places[0]!.edge)];
      let trafficLights = 0;
      let arrivedBy: number | undefined;
      for (let i = 1; i < places.length; i++) {
        // A search holds the thread: between two, timers and other riders get their turn.
        await new Promise(setImmediate);
        signal?.throwIfAborted();
        const [from, to] = [places[i - 1]!, places[i]!];
        const leg = cheapestLeg(from, to, taste, { blocked, arrivedBy });
        if (!leg) throw new DomainError("no_route", "The routing engine couldn't connect these points.");
        leg.arcs.forEach((arc, k) => {
          const isLast = k === leg.arcs.length - 1;
          const road = roadOf(arc >> 1);
          const add = (p: TrackPoint) => {
            const [lon, lat] = track.at(-1)!;
            if (p[0] === lon && p[1] === lat) return;
            track.push(p);
            roads.push(road);
          };
          for (const p of pointsAlong(arc, k === 0 ? from : null, isLast ? to : null)) add(trackPoint(p));
          if (isLast) add(snapPoint(to));
          else if (net.nodeFlags[graph.headOf(arc)]! & TRAFFIC_LIGHTS) trafficLights++;
        });
        arrivedBy = leg.arcs.at(-1);
      }
      return { track, roads, trafficLights };
    },
  };
}

/**
 * The router for a file tools/roads builds. Without the file the app still starts: route requests say
 * what's missing, and the first one after the file is built loads it.
 */
export async function openRoadRouter(path: string): Promise<RoutingAdapter> {
  let router: Promise<RoutingAdapter> | null = null;
  const open = () =>
    (router ??= loadRoadNetwork(path)
      .then(createRoadRouter)
      .catch((err: NodeJS.ErrnoException) => {
        router = null;
        if (err.code !== "ENOENT") throw err;
        console.warn(`No road map file at ${path}. Build it with: docker compose run --rm roads`);
        throw new DomainError("upstream_unavailable", "The road map file is missing. Build it with: docker compose run --rm roads");
      }));
  await open().catch((err) => {
    if (!(err instanceof DomainError)) throw err;
  });
  return { credit: CREDIT, route: async (...args) => (await open()).route(...args) };
}
