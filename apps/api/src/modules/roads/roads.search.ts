import type { ArcCosts } from "./roads.costs";
import { TRAFFIC_LIGHTS, type RoadGraph, type Snap } from "./roads.graph";

/** In metres of quiet flat road. */
export const LIGHT_COST = 80;
/** A right angle costs this much, anything gentler than 45° nothing. */
const TURN_COST = 35;
/** Turning back at a place to pass: only when going on would be a real detour. */
const TURN_BACK_COST = 400;
/** How many times its cost a road takes once the ride has been along it. */
export const RIDDEN_COST = 4;

export interface Leg {
  /** The arcs ridden, in order; the first and last ones only in part. */
  arcs: number[];
  cost: number;
}

/** A 4-way heap of arcs by estimated cost. Arcs are pushed again rather than moved. */
export function createQueue() {
  let keys = new Float64Array(1 << 16);
  let values = new Uint32Array(1 << 16);
  let size = 0;
  return {
    clear: () => void (size = 0),
    get size() {
      return size;
    },
    get lowest() {
      return keys[0]!;
    },
    push(key: number, value: number) {
      if (size === keys.length) {
        const [oldKeys, oldValues] = [keys, values];
        keys = new Float64Array(2 * size);
        keys.set(oldKeys);
        values = new Uint32Array(2 * size);
        values.set(oldValues);
      }
      let i = size++;
      while (i > 0) {
        const up = (i - 1) >> 2;
        if (keys[up]! <= key) break;
        keys[i] = keys[up]!;
        values[i] = values[up]!;
        i = up;
      }
      keys[i] = key;
      values[i] = value;
    },
    pop(): number {
      const top = values[0]!;
      const key = keys[--size]!;
      const value = values[size]!;
      let i = 0;
      for (;;) {
        const first = 4 * i + 1;
        if (first >= size) break;
        let least = first;
        for (let c = first + 1; c < Math.min(first + 4, size); c++) if (keys[c]! < keys[least]!) least = c;
        if (keys[least]! >= key) break;
        keys[i] = keys[least]!;
        values[i] = values[least]!;
        i = least;
      }
      keys[i] = key;
      values[i] = value;
      return top;
    },
  };
}

/** Finds the cheapest ride between two places. Its working memory is reused, so one search runs at a time. */
export function createSearch(graph: RoadGraph) {
  const { net, arcs, headOf, rideable, firstOut, arcsOut, bearingIn, bearingOut, restricted, forbidden } = graph;
  const costTo = new Float64Array(arcs);
  const cameFrom = new Int32Array(arcs);
  /** Which search last wrote an arc's cost, and which one last settled it: nothing to clear between searches. */
  const reachedIn = new Uint32Array(arcs);
  const settledIn = new Uint32Array(arcs);
  let search = 0;
  const queue = createQueue();

  const TURN_COSTS = Float64Array.from({ length: 256 }, (_, turn) => TURN_COST * Math.max(0, Math.min(turn, 256 - turn) / 32 - 1));
  function turnCost(from: number, to: number) {
    const arriving = from & 1 ? bearingOut[from >> 1]! + 128 : bearingIn[from >> 1]!;
    const leaving = to & 1 ? bearingIn[to >> 1]! + 128 : bearingOut[to >> 1]!;
    return TURN_COSTS[(leaving - arriving) & 255]!;
  }

  /**
   * `blocked` edges are left out. `arrivedBy` is the arc ridden into the start, when the ride
   * comes from somewhere: turning back there costs extra. So does going again along `ridden` edges.
   */
  return function cheapestLeg(start: Snap, end: Snap, { costs, lowest }: ArcCosts, { blocked, arrivedBy, ridden }: { blocked?: Set<number>; arrivedBy?: number; ridden?: Set<number> } = {}): Leg | null {
    search++;
    queue.clear();
    const endLon = end.lon * 1e6;
    const endLat = end.lat * 1e6;
    /** Never more than what's left to ride: the straight line, at the cost of the best road. */
    const remaining = (arc: number) => {
      const node = headOf(arc);
      return 0.985 * lowest * Math.hypot((net.nodeLon[node]! - endLon) * graph.metresPerLonE6, (net.nodeLat[node]! - endLat) * graph.metresPerLatE6);
    };
    const shareRidden = (arc: number, share: number) => (arc & 1 ? 1 - share : share);
    let best = Infinity;
    let lastBefore = -1;
    let lastArc = -1;

    for (const arc of [2 * start.edge, 2 * start.edge + 1]) {
      if (!rideable(arc)) continue;
      const turnBack = arrivedBy !== undefined && arrivedBy === (arc ^ 1) ? TURN_BACK_COST : 0;
      const from = shareRidden(arc, start.share);
      if (arc >> 1 === end.edge && shareRidden(arc, end.share) >= from) {
        const cost = turnBack + costs[arc]! * (shareRidden(arc, end.share) - from);
        if (cost < best) [best, lastBefore, lastArc] = [cost, -1, arc];
      }
      costTo[arc] = turnBack + costs[arc]! * (1 - from);
      cameFrom[arc] = -1;
      reachedIn[arc] = search;
      queue.push(costTo[arc]! + remaining(arc), arc);
    }

    while (queue.size > 0 && queue.lowest < best) {
      const arc = queue.pop();
      if (settledIn[arc] === search) continue;
      settledIn[arc] = search;
      const node = headOf(arc);
      const soFar = costTo[arc]! + (net.nodeFlags[node]! & TRAFFIC_LIGHTS ? LIGHT_COST : 0);
      const barred = restricted[arc] ? forbidden.get(arc) : undefined;
      for (let k = firstOut[node]!; k < firstOut[node + 1]!; k++) {
        const next = arcsOut[k]!;
        if (next === (arc ^ 1) || barred?.has(next) || blocked?.has(next >> 1)) continue;
        const entering = soFar + turnCost(arc, next);
        if (next >> 1 === end.edge) {
          const cost = entering + costs[next]! * shareRidden(next, end.share);
          if (cost < best) [best, lastBefore, lastArc] = [cost, arc, next];
        }
        if (settledIn[next] === search) continue;
        const cost = entering + costs[next]! * (ridden?.has(next >> 1) ? RIDDEN_COST : 1);
        if (reachedIn[next] === search && cost >= costTo[next]!) continue;
        costTo[next] = cost;
        cameFrom[next] = arc;
        reachedIn[next] = search;
        queue.push(cost + remaining(next), next);
      }
    }
    if (lastArc === -1) return null;
    const path = [lastArc];
    for (let arc = lastBefore; arc !== -1; arc = cameFrom[arc]!) path.push(arc);
    return { arcs: path.reverse(), cost: best };
  };
}
