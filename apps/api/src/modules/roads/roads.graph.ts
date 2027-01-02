import type { LatLon } from "@find-my-path/shared";
import type { RoadNetwork } from "./roads.file";

export const FORWARD = 1;
export const BACKWARD = 2;
export const CYCLE_LANE = 4;
export const CYCLE_ROUTE = 8;
export const TRAFFIC_LIGHTS = 1;

/** About 280 by 180 m: a handful of roads each. */
const CELL_E6 = 2500;
const METRES_PER_E6 = 0.111195;

/** A place on a road: `share` of the way along the edge, drawn between points `after` and `after` + 1. */
export interface Snap {
  edge: number;
  share: number;
  after: number;
  lon: number;
  lat: number;
  distanceM: number;
}

/**
 * The network ready to search. Each edge gives two arcs, one per riding direction: arc 2e rides
 * edge e as drawn, arc 2e + 1 rides it back. Searching arcs rather than junctions lets a turn have
 * a cost, or be forbidden.
 */
export function createRoadGraph(net: RoadNetwork) {
  const edges = net.edgeFrom.length;
  const nodes = net.nodeLon.length;
  const headOf = (arc: number) => (arc & 1 ? net.edgeFrom[arc >> 1]! : net.edgeTo[arc >> 1]!);
  const tailOf = (arc: number) => (arc & 1 ? net.edgeTo[arc >> 1]! : net.edgeFrom[arc >> 1]!);
  const rideable = (arc: number) => (net.edgeFlags[arc >> 1]! & (arc & 1 ? BACKWARD : FORWARD)) !== 0;

  /** The arcs leaving node n are arcsOut[firstOut[n]] to arcsOut[firstOut[n + 1]]. */
  const firstOut = new Uint32Array(nodes + 1);
  for (let arc = 0; arc < 2 * edges; arc++) if (rideable(arc)) firstOut[tailOf(arc) + 1]!++;
  for (let n = 0; n < nodes; n++) firstOut[n + 1]! += firstOut[n]!;
  const arcsOut = new Uint32Array(firstOut[nodes]!);
  const filled = firstOut.slice();
  for (let arc = 0; arc < 2 * edges; arc++) if (rideable(arc)) arcsOut[filled[tailOf(arc)]!++] = arc;

  const metresPerLonE6 = METRES_PER_E6 * Math.cos((((net.bbox[1] + net.bbox[3]) / 2) * Math.PI) / 180);
  const bearing = (from: number, to: number) => {
    const turn = Math.atan2((net.pointLon[to]! - net.pointLon[from]!) * metresPerLonE6, (net.pointLat[to]! - net.pointLat[from]!) * METRES_PER_E6);
    return Math.round((turn / (2 * Math.PI)) * 256) & 255;
  };
  /** Compass bearings as drawn, in 256ths of a turn, when leaving `edgeFrom` and when reaching `edgeTo`. */
  const bearingOut = new Uint8Array(edges);
  const bearingIn = new Uint8Array(edges);
  for (let e = 0; e < edges; e++) {
    const first = net.edgePoints[e]!;
    const last = net.edgePoints[e + 1]! - 1;
    bearingOut[e] = bearing(first, first + 1);
    bearingIn[e] = bearing(last - 1, last);
  }

  const forbidden = forbiddenTurns();
  /** Arcs that can't be followed by every other one at their end: a quick check before looking in `forbidden`. */
  const restricted = new Uint8Array(2 * edges);
  for (const arc of forbidden.keys()) restricted[arc] = 1;

  function forbiddenTurns() {
    const out = new Map<number, Set<number>>();
    for (let i = 0; i < net.turns.length; i += 4) {
      const [before, node, after, only] = net.turns.subarray(i, i + 4) as unknown as [number, number, number, number];
      const from = net.edgeTo[before] === node ? 2 * before : 2 * before + 1;
      const to = net.edgeFrom[after] === node ? 2 * after : 2 * after + 1;
      const barred = out.get(from) ?? new Set<number>();
      if (only) {
        for (let k = firstOut[node]!; k < firstOut[node + 1]!; k++) if (arcsOut[k] !== to) barred.add(arcsOut[k]!);
      } else barred.add(to);
      out.set(from, barred);
    }
    return out;
  }

  const westE6 = net.bbox[0] * 1e6;
  const southE6 = net.bbox[1] * 1e6;
  const cols = Math.ceil((net.bbox[2] * 1e6 - westE6) / CELL_E6) + 1;
  const rows = Math.ceil((net.bbox[3] * 1e6 - southE6) / CELL_E6) + 1;
  const colOf = (lonE6: number) => Math.floor((lonE6 - westE6) / CELL_E6);
  const rowOf = (latE6: number) => Math.floor((latE6 - southE6) / CELL_E6);

  /** The edges with a point in cell c are cellEdges[firstInCell[c]] to cellEdges[firstInCell[c + 1]]. */
  const firstInCell = new Uint32Array(cols * rows + 1);
  const eachCell = (visit: (cell: number, edge: number) => void) => {
    for (let e = 0; e < edges; e++) {
      let previous = -1;
      for (let p = net.edgePoints[e]!; p < net.edgePoints[e + 1]!; p++) {
        const cell = rowOf(net.pointLat[p]!) * cols + colOf(net.pointLon[p]!);
        if (cell !== previous) visit((previous = cell), e);
      }
    }
  };
  eachCell((cell) => firstInCell[cell + 1]!++);
  for (let c = 0; c < cols * rows; c++) firstInCell[c + 1]! += firstInCell[c]!;
  const cellEdges = new Uint32Array(firstInCell[cols * rows]!);
  const placed = firstInCell.slice();
  eachCell((cell, edge) => (cellEdges[placed[cell]!++] = edge));

  /** Every edge that may pass within `radiusM` of the place, each once. */
  function edgesNear({ lat, lon }: LatLon, radiusM: number): Set<number> {
    // Points are at most 40 m apart, so an edge can cross a cell's corner without a point in it.
    const reach = radiusM + 40;
    const dLon = reach / metresPerLonE6;
    const dLat = reach / METRES_PER_E6;
    const found = new Set<number>();
    for (let row = Math.max(0, rowOf(lat * 1e6 - dLat)); row <= Math.min(rows - 1, rowOf(lat * 1e6 + dLat)); row++) {
      for (let col = Math.max(0, colOf(lon * 1e6 - dLon)); col <= Math.min(cols - 1, colOf(lon * 1e6 + dLon)); col++) {
        const cell = row * cols + col;
        for (let k = firstInCell[cell]!; k < firstInCell[cell + 1]!; k++) found.add(cellEdges[k]!);
      }
    }
    return found;
  }

  /** The closest place to `p` on an edge. */
  function snapTo(p: LatLon, edge: number): Snap {
    const px = p.lon * 1e6;
    const py = p.lat * 1e6;
    let best = { distanceM: Infinity, after: 0, t: 0 };
    for (let i = net.edgePoints[edge]!; i < net.edgePoints[edge + 1]! - 1; i++) {
      const ax = (net.pointLon[i]! - px) * metresPerLonE6;
      const ay = (net.pointLat[i]! - py) * METRES_PER_E6;
      const dx = (net.pointLon[i + 1]! - px) * metresPerLonE6 - ax;
      const dy = (net.pointLat[i + 1]! - py) * METRES_PER_E6 - ay;
      const t = Math.min(1, Math.max(0, -(ax * dx + ay * dy) / Math.max(dx * dx + dy * dy, 1e-9)));
      const distanceM = Math.hypot(ax + t * dx, ay + t * dy);
      if (distanceM < best.distanceM) best = { distanceM, after: i, t };
    }
    const { after, t, distanceM } = best;
    let beforeM = 0;
    let totalM = 0;
    for (let i = net.edgePoints[edge]!; i < net.edgePoints[edge + 1]! - 1; i++) {
      const m = Math.hypot((net.pointLon[i + 1]! - net.pointLon[i]!) * metresPerLonE6, (net.pointLat[i + 1]! - net.pointLat[i]!) * METRES_PER_E6);
      beforeM += i < after ? m : i === after ? t * m : 0;
      totalM += m;
    }
    return {
      edge,
      share: totalM > 0 ? beforeM / totalM : 0,
      after,
      lon: (net.pointLon[after]! + t * (net.pointLon[after + 1]! - net.pointLon[after]!)) / 1e6,
      lat: (net.pointLat[after]! + t * (net.pointLat[after + 1]! - net.pointLat[after]!)) / 1e6,
      distanceM,
    };
  }

  return { net, arcs: 2 * edges, headOf, tailOf, rideable, firstOut, arcsOut, bearingOut, bearingIn, restricted, forbidden, edgesNear, snapTo, metresPerLonE6, metresPerLatE6: METRES_PER_E6 };
}

export type RoadGraph = ReturnType<typeof createRoadGraph>;
