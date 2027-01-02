import type { ArcCosts } from "./roads.costs";
import type { RoadGraph, Snap } from "./roads.graph";
import type { Leg } from "./roads.search";
import { createTreeSearch, type Tree } from "./roads.trees";

export interface LoopSearch {
  /** The start, then the places to pass in order; the loop ends where it starts. */
  stops: Snap[];
  /** Legs to ride as they are, by the index of the stop they end at. */
  fixed: Set<number>;
  distanceM: number;
  climbM: number | null;
  headingDeg: number | null;
  taste: ArcCosts;
  blocked: Set<number>;
  /** Looks at one share of the possible turning places, so several threads can split them. */
  share: { index: number; of: number };
}

/** A loop's first turning place is this far out by road, as a share of its length. */
const OUT = { min: 0.18, middle: 0.3, max: 0.42 };
const SECTORS = 12;
/** First turning places tried, across all the shares. */
const MAX_TURNS = 15;
const LOOPS_FOUND = 5;
/** Estimates this far from the distance asked aren't worth riding. */
const DISTANCE_SLACK = 0.12;
/** Two loops whose second turning places are this close, as a share of the length, are the same one. */
const SAME_LOOP = 0.05;
/** Once past this, the best loops so far are used. */
const BUDGET_MS = 1000;

interface Found {
  stops: Snap[];
  score: number;
  turn: number;
}

/**
 * Finds loops of about the distance and climbing asked. It knows the road distance, climbing and
 * quietness of the ride to every junction around, so it picks turning places by what the whole loop
 * would be like, where drawing a shape on the map first can only hope for the best.
 */
export function createLoopSearch(graph: RoadGraph, ride: (from: Snap, to: Snap, taste: ArcCosts, blocked: Set<number>) => Leg | null) {
  const { net, firstOut, arcsOut } = graph;
  const nodes = net.nodeLon.length;
  const trees = createTreeSearch(graph);
  const ridden = new Uint8Array(net.edgeFrom.length);
  const seen = new Uint8Array(net.edgeFrom.length);

  const nodeNear = ({ edge, share }: Snap) => {
    const end = share < 0.5 ? net.edgeFrom[edge]! : net.edgeTo[edge]!;
    return firstOut[end + 1]! > firstOut[end]! ? end : share < 0.5 ? net.edgeTo[edge]! : net.edgeFrom[edge]!;
  };

  /** A junction as a place to ride through: the very beginning of a road leaving it. */
  function snapAt(node: number): Snap {
    const arc = arcsOut[firstOut[node]!]!;
    const edge = arc >> 1;
    const atStart = !(arc & 1);
    return {
      edge,
      share: atStart ? 0 : 1,
      after: atStart ? net.edgePoints[edge]! : net.edgePoints[edge + 1]! - 2,
      lon: net.nodeLon[node]! / 1e6,
      lat: net.nodeLat[node]! / 1e6,
      distanceM: 0,
    };
  }

  const eastM = (a: number, b: number) => (net.nodeLon[b]! - net.nodeLon[a]!) * graph.metresPerLonE6;
  const northM = (a: number, b: number) => (net.nodeLat[b]! - net.nodeLat[a]!) * graph.metresPerLatE6;
  const bearing = (a: number, b: number) => ((Math.atan2(eastM(a, b), northM(a, b)) * 180) / Math.PI + 360) % 360;
  const offCourse = (from: number, to: number, headingDeg: number | null) =>
    headingDeg === null ? 0 : Math.abs(((bearing(from, to) - headingDeg + 540) % 360) - 180);

  /** Lower is better: how far from what was asked, then how unpleasant the roads are. */
  function score({ distanceM, climbM }: LoopSearch, lengthM: number, upM: number, flatCost: number) {
    const climbMiss = climbM === null ? 0 : Math.abs(upM - climbM) / Math.max(climbM, 100);
    return 6 * Math.max(0, Math.abs(lengthM - distanceM) / distanceM - 0.02) + 3 * Math.max(0, climbMiss - 0.05) + 0.8 * (flatCost / lengthM - 1);
  }

  /** Share of the ride out to a junction that the ride on from it goes back along. */
  function doublingBack(out: Tree, back: Tree, node: number): number {
    const there = trees.edgesTo(out, node);
    for (const edge of there) seen[edge] = 1;
    let againM = 0;
    for (const edge of trees.edgesTo(back, node)) if (seen[edge]) againM += net.edgeLengthM[edge]!;
    for (const edge of there) seen[edge] = 0;
    return againM / (out.lengthM[node]! + back.lengthM[node]!);
  }

  interface Rest {
    lengthM: number;
    upM: number;
    flatCost: number;
  }

  /** The best places to turn between two ends, when the rest of the loop is known. */
  function turnsBetween(search: LoopSearch, out: Tree, back: Tree, rest: Rest, start: number, keep: number) {
    const { distanceM, headingDeg } = search;
    const shortest = 0.1 * (distanceM - rest.lengthM);
    // The best junction of each patch of ground, so the shortlist isn't all one village.
    const patchM = SAME_LOOP * distanceM;
    const best = new Map<number, { node: number; score: number }>();
    for (let node = 0; node < nodes; node++) {
      if (out.cost[node] === Infinity || back.cost[node] === Infinity) continue;
      const lengthM = rest.lengthM + out.lengthM[node]! + back.lengthM[node]!;
      if (Math.abs(lengthM - distanceM) > DISTANCE_SLACK * distanceM || out.lengthM[node]! < shortest || back.lengthM[node]! < shortest) continue;
      if (headingDeg !== null && offCourse(start, node, headingDeg) > 60) continue;
      const s = score(search, lengthM, rest.upM + out.upM[node]! + back.upM[node]!, rest.flatCost + out.flatCost[node]! + back.flatCost[node]!);
      const patch = Math.round(eastM(start, node) / patchM) * 1000 + Math.round(northM(start, node) / patchM);
      const held = best.get(patch);
      if (!held || s < held.score) best.set(patch, { node, score: s });
    }
    return [...best.values()]
      .sort((a, b) => a.score - b.score)
      .slice(0, 40)
      .map(({ node, score }) => ({ node, score: score + 3 * doublingBack(out, back, node) }))
      .sort((a, b) => a.score - b.score)
      .slice(0, keep);
  }

  const mark = (edges: Iterable<number>, value: 0 | 1) => {
    for (const edge of edges) ridden[edge] = value;
  };

  /** Loops with nowhere to pass: out to one turning place, across to a second, and back. */
  function openLoops(search: LoopSearch, until: number): Found[] {
    const { stops, distanceM, climbM, headingDeg, taste, blocked, share } = search;
    const start = nodeNear(stops[0]!);
    const out = trees.grow(start, false, taste, { maxLengthM: OUT.max * distanceM, blocked });
    const home = trees.grow(start, true, taste, { maxLengthM: 0.5 * distanceM, blocked });
    const perKm = climbM === null ? 0 : (climbM / distanceM) * 1000;
    const best = new Map<number, { node: number; score: number }>();
    for (let node = 0; node < nodes; node++) {
      const lengthM = out.lengthM[node]!;
      if (out.cost[node] === Infinity || home.cost[node] === Infinity || lengthM < OUT.min * distanceM || lengthM > OUT.max * distanceM) continue;
      if (headingDeg !== null && offCourse(start, node, headingDeg) > 50) continue;
      const climbMiss = climbM === null ? 0 : Math.abs((out.upM[node]! / lengthM) * 1000 - perKm) / Math.max(perKm, 3);
      const s = out.flatCost[node]! / lengthM + 0.8 * climbMiss;
      const sector = 2 * Math.floor((bearing(start, node) / 360) * SECTORS) + Number(lengthM > OUT.middle * distanceM);
      const held = best.get(sector);
      if (!held || s < held.score) best.set(sector, { node, score: s });
    }
    const turns = [...best.values()]
      .sort((a, b) => a.score - b.score)
      .slice(0, climbM === null ? MAX_TURNS : MAX_TURNS / share.of)
      // Each share looks at different hills when there's climbing to find, and at different sides otherwise.
      .filter((_, i) => climbM !== null || i % share.of === share.index);
    const found: Found[] = [];
    for (const { node } of turns) {
      if (found.length && Date.now() > until) break;
      const edges = trees.edgesTo(out, node);
      mark(edges, 1);
      const across = trees.grow(node, false, taste, { maxLengthM: (1 + DISTANCE_SLACK) * distanceM - out.lengthM[node]!, blocked, ridden, onward: home });
      mark(edges, 0);
      const rest = { lengthM: out.lengthM[node]!, upM: out.upM[node]!, flatCost: out.flatCost[node]! };
      for (const turn of turnsBetween(search, across, home, rest, start, 2)) {
        found.push({ stops: [stops[0]!, snapAt(node), snapAt(turn.node), stops[0]!], score: turn.score + 2 * retraced(edges, home, turn.node), turn: turn.node });
      }
      trees.release(across);
    }
    trees.release(out);
    trees.release(home);
    return found;
  }

  /** Share of a ride out that the ride home repeats. */
  function retraced(edges: number[], home: Tree, node: number): number {
    const back = new Set(trees.edgesTo(home, node));
    let [againM, totalM] = [0, 0];
    for (const edge of edges) {
      totalM += net.edgeLengthM[edge]!;
      if (back.has(edge)) againM += net.edgeLengthM[edge]!;
    }
    return againM / Math.max(totalM, 1);
  }

  /** Loops with places to pass: ridden in order, with one leg let out to make up the distance. */
  function loopsThrough(search: LoopSearch, until: number): Found[] {
    const { stops, fixed, distanceM, climbM, taste, blocked, share } = search;
    const around = [...stops, stops[0]!];
    const legs = around.slice(1).map((to, i) => {
      const leg = ride(around[i]!, to, taste, blocked);
      const arcs = leg?.arcs ?? [];
      const sum = (of: (arc: number) => number) => arcs.reduce((total, arc) => total + of(arc), 0);
      return {
        index: i + 1,
        arcs,
        lengthM: sum((a) => net.edgeLengthM[a >> 1]!),
        upM: sum((a) => (a & 1 ? net.edgeDownDm[a >> 1]! : net.edgeUpDm[a >> 1]!) / 10),
        flatCost: sum((a) => taste.flat[a >> 1]!),
      };
    });
    const totalM = legs.reduce((sum, leg) => sum + leg.lengthM, 0);
    const direct: Found = { stops: around, score: Infinity, turn: -1 };
    if (totalM > 0.97 * distanceM) return share.index === 0 ? [direct] : [];
    const free = legs
      .filter((leg) => !fixed.has(leg.index))
      .sort((a, b) => b.lengthM - a.lengthM)
      .slice(0, 3)
      .filter((_, i) => climbM !== null || i % share.of === share.index);
    const found: Found[] = [];
    for (const leg of free) {
      if (found.length && Date.now() > until) break;
      const others = legs.filter((l) => l !== leg);
      const rest = {
        lengthM: totalM - leg.lengthM,
        upM: others.reduce((sum, l) => sum + l.upM, 0),
        flatCost: others.reduce((sum, l) => sum + l.flatCost, 0),
      };
      const edges = others.flatMap((l) => l.arcs.map((a) => a >> 1));
      mark(edges, 1);
      const options = { maxLengthM: (1 + DISTANCE_SLACK) * distanceM - rest.lengthM, blocked, ridden };
      const out = trees.grow(nodeNear(around[leg.index - 1]!), false, taste, options);
      const back = trees.grow(nodeNear(around[leg.index]!), true, taste, { ...options, onward: out });
      mark(edges, 0);
      for (const turn of turnsBetween({ ...search, headingDeg: null }, out, back, rest, nodeNear(stops[0]!), 3)) {
        found.push({ stops: [...around.slice(0, leg.index), snapAt(turn.node), ...around.slice(leg.index)], score: turn.score, turn: turn.node });
      }
      trees.release(out);
      trees.release(back);
    }
    return found.length || share.index > 0 ? found : [direct];
  }

  /** The stops of the most promising loops, best first. */
  return function findLoops(search: LoopSearch): Snap[][] {
    const until = Date.now() + BUDGET_MS;
    const found = search.stops.length === 1 ? openLoops(search, until) : loopsThrough(search, until);
    const kept: Found[] = [];
    for (const loop of found.sort((a, b) => a.score - b.score)) {
      if (kept.length === LOOPS_FOUND) break;
      const isNew = kept.every((k) => Math.hypot(eastM(k.turn, loop.turn), northM(k.turn, loop.turn)) > SAME_LOOP * search.distanceM || k.stops.length !== loop.stops.length);
      if (isNew) kept.push(loop);
    }
    return kept.map((loop) => loop.stops);
  };
}
