import type { Bike } from "@find-my-path/shared";
import { CYCLE_LANE, CYCLE_ROUTE, type RoadGraph } from "./roads.graph";

interface Taste {
  /** Cost of a metre on each class of road: 1 is a quiet country lane. */
  classes: Record<string, number>;
  /** On each surface, times the class. */
  surfaces: Record<string, number>;
  /** What a metre of climbing costs, in metres of flat road. */
  climbing: number;
}

const QUIET = { unclassified: 1, residential: 1.15, living_street: 1.3, service: 1.5, pedestrian: 2.5 };

const TASTES: Record<Bike, Taste> = {
  road: {
    classes: { trunk: 8, primary: 2.6, secondary: 1.6, tertiary: 1.05, ...QUIET, cycleway: 1.1, track: 1.3, path: 1.6 },
    surfaces: { paved: 1, cobbles: 2, good_gravel: 3, rough: 7 },
    climbing: 15,
  },
  gravel: {
    classes: { trunk: 8, primary: 3.5, secondary: 2.4, tertiary: 1.5, ...QUIET, unclassified: 1.3, residential: 1.5, cycleway: 1.1, track: 1, path: 1.15 },
    surfaces: { paved: 1, cobbles: 1.4, good_gravel: 0.85, rough: 1 },
    climbing: 8,
  },
  trekking: {
    classes: { trunk: 8, primary: 3, secondary: 1.9, tertiary: 1.2, ...QUIET, cycleway: 0.95, track: 1.15, path: 1.3 },
    surfaces: { paved: 1, cobbles: 1.4, good_gravel: 1.1, rough: 2 },
    climbing: 10,
  },
};

/** A cycle lane takes away this much of what makes a road worse than a quiet lane. */
const LANE_RELIEF = 0.6;
const CYCLE_ROUTE_BONUS = 0.93;
/** km/h: above this a road without a cycle lane is fast. */
const FAST = 70;
const FAST_PENALTY = 1.15;

/** However much climbing is wanted, a metre still costs this share of what it does on the flat. */
const LEAST_SHARE = 0.35;
/** No ride is all steep climbs. Counting on this much instead makes searches for hills several times faster. */
const HILLY_SHARE = 0.7;

/**
 * What riding each arc costs this bike, in metres of quiet flat road; the lowest cost per metre guides
 * the search. `climbing` replaces what a metre up costs: below zero, hills are sought out.
 */
export function arcCosts({ net, arcs }: RoadGraph, bike: Bike, climbing = TASTES[bike].climbing) {
  const { classes, surfaces } = TASTES[bike];
  const byClass = net.classes.map((name) => classes[name]!);
  const bySurface = net.surfaces.map((name) => surfaces[name]!);
  const costs = new Float32Array(arcs);
  const flat = new Float32Array(arcs / 2);
  let lowest = Infinity;
  for (let e = 0; e < arcs / 2; e++) {
    const flags = net.edgeFlags[e]!;
    let perMetre = byClass[net.edgeClass[e]!]!;
    if (flags & CYCLE_LANE) perMetre = Math.min(perMetre, 1 + (perMetre - 1) * (1 - LANE_RELIEF));
    else if (net.edgeSpeedLimit[e]! > FAST) perMetre *= FAST_PENALTY;
    if (flags & CYCLE_ROUTE) perMetre *= CYCLE_ROUTE_BONUS;
    perMetre *= bySurface[net.edgeSurface[e]!]!;
    lowest = Math.min(lowest, perMetre);
    flat[e] = net.edgeLengthM[e]! * perMetre;
    costs[2 * e] = Math.max(LEAST_SHARE * flat[e]!, flat[e]! + (climbing * net.edgeUpDm[e]!) / 10);
    costs[2 * e + 1] = Math.max(LEAST_SHARE * flat[e]!, flat[e]! + (climbing * net.edgeDownDm[e]!) / 10);
  }
  return { costs, flat, lowest: climbing < 0 ? HILLY_SHARE * lowest : lowest };
}

export type ArcCosts = ReturnType<typeof arcCosts>;
