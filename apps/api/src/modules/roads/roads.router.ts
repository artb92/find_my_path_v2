import type { Bike, LatLon, TrackPoint } from "@find-my-path/shared";
import { DomainError } from "../../lib/errors";
import type { LoopRequest, NoGoZone, Road, RoutedTrack } from "../routing";
import { arcCosts, type ArcCosts } from "./roads.costs";
import type { RoadNetwork } from "./roads.file";
import { createRoadGraph, CYCLE_LANE, TRAFFIC_LIGHTS, type Snap } from "./roads.graph";
import { createLoopSearch } from "./roads.loops";
import { createSearch } from "./roads.search";

/** Places further than this from any road can't be ridden to. */
const MAX_SNAP_M = 1000;
/** A road worse by 1 per metre must be this much closer to be the one a place is on. */
const SNAP_TASTE_M = 25;

const BUSY_CLASSES = new Set(["trunk", "primary", "secondary"]);
const UNPAVED_SURFACES = new Set(["good_gravel", "rough"]);

const KEPT_COSTS = 5;
/** After this long, a part only rides its two best loops. */
const LOOP_BUDGET_MS = 1300;
const FEWEST_LOOPS = 2;

/** A loop search splits into this many parts, each on its own thread. */
export const LOOP_PARTS = 3;
/** What a metre of climbing costs, for each part, by the climbing asked per km. */
const climbTastes = (perKm: number) => (perKm > 9 ? [-10, -25, -45] : perKm < 4 ? [15, 30, 50] : [15, 0, -12]);

/** Routes on the road network held in memory. Every call holds the thread until it's done: see roads.pool.ts. */
export function createRoadRouter(net: RoadNetwork) {
  const graph = createRoadGraph(net);
  const cheapestLeg = createSearch(graph);
  const findLoops = createLoopSearch(graph, (from, to, taste, blocked) => cheapestLeg(from, to, taste, { blocked }));
  const costsByTaste = new Map<string, ArcCosts>();
  /** Recent costs are kept: 10 MB each. */
  function costsFor(bike: Bike, climbing?: number): ArcCosts {
    const key = `${bike} ${climbing}`;
    const costs = costsByTaste.get(key) ?? arcCosts(graph, bike, climbing);
    costsByTaste.delete(key);
    costsByTaste.set(key, costs);
    if (costsByTaste.size > KEPT_COSTS) costsByTaste.delete(costsByTaste.keys().next().value!);
    return costs;
  }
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

  /** `keepMoving` rides no road twice if there's a decent other way. */
  function ride(places: Snap[], taste: ArcCosts, blocked: Set<number>, keepMoving = false): RoutedTrack {
    const ridden = keepMoving ? new Set<number>() : undefined;
    const track: TrackPoint[] = [snapPoint(places[0]!)];
    const roads: Road[] = [roadOf(places[0]!.edge)];
    let trafficLights = 0;
    let arrivedBy: number | undefined;
    for (let i = 1; i < places.length; i++) {
      const [from, to] = [places[i - 1]!, places[i]!];
      const leg = cheapestLeg(from, to, taste, { blocked, arrivedBy, ridden });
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
      for (const arc of ridden ? leg.arcs : []) ridden!.add(arc >> 1);
    }
    return { track, roads, trafficLights };
  }

  return {
    route(points: LatLon[], bike: Bike, avoid: NoGoZone[] = []): RoutedTrack {
      const taste = costsFor(bike);
      const blocked = edgesIn(avoid);
      return ride(points.map((p) => snap(p, taste, blocked)), taste, blocked);
    },
    /** One share of the loops worth a look: call it with every `part` below LOOP_PARTS for all of them. */
    loops({ stops, fixed, distanceM, climbM, headingDeg, bike }: LoopRequest, avoid: NoGoZone[], part: number): RoutedTrack[] {
      const until = Date.now() + LOOP_BUDGET_MS;
      const taste = climbM === null ? costsFor(bike) : costsFor(bike, climbTastes((climbM / distanceM) * 1000)[part]);
      const blocked = edgesIn(avoid);
      const places = stops.map((p) => snap(p, taste, blocked));
      const found = findLoops({ stops: places, fixed: new Set(fixed), distanceM, climbM, headingDeg, taste, blocked, share: { index: part, of: LOOP_PARTS } });
      return found.flatMap((loop, i) => {
        if (i >= FEWEST_LOOPS && Date.now() > until) return [];
        try {
          return [ride(loop, taste, blocked, true)];
        } catch (err) {
          if (err instanceof DomainError) return [];
          throw err;
        }
      });
    },
  };
}

export type RoadRouter = ReturnType<typeof createRoadRouter>;
