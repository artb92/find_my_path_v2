import type { ArcCosts } from "./roads.costs";
import { TRAFFIC_LIGHTS, type RoadGraph } from "./roads.graph";
import { createQueue, LIGHT_COST, RIDDEN_COST } from "./roads.search";

/** The cheapest ride between one junction and every other within reach. */
export interface Tree {
  cost: Float32Array;
  lengthM: Float32Array;
  /** What the ride costs on the flat: its length when it's all quiet lanes. */
  flatCost: Float32Array;
  upM: Float32Array;
  /** The arc next to each junction on its ride, or -1. */
  arc: Int32Array;
  /** Rides to the root rather than from it. */
  toRoot: boolean;
}

interface Options {
  maxLengthM: number;
  blocked: Set<number>;
  /** 1 for each edge the rest of the loop rides. */
  ridden?: Uint8Array;
  /** A tree for the rest of the way: junctions too far to get there within `maxLengthM` are left out. */
  onward?: Tree;
}

/**
 * Grows trees over junctions. Turns are ignored, which makes it fast enough to look at every road
 * around; the loop chosen is then ridden by the exact search.
 */
export function createTreeSearch(graph: RoadGraph) {
  const { net, arcs, headOf, tailOf, rideable, firstOut, arcsOut } = graph;
  const nodes = net.nodeLon.length;
  const firstIn = new Uint32Array(nodes + 1);
  for (let arc = 0; arc < arcs; arc++) if (rideable(arc)) firstIn[headOf(arc) + 1]!++;
  for (let n = 0; n < nodes; n++) firstIn[n + 1]! += firstIn[n]!;
  const arcsIn = new Uint32Array(firstIn[nodes]!);
  const filled = firstIn.slice();
  for (let arc = 0; arc < arcs; arc++) if (rideable(arc)) arcsIn[filled[headOf(arc)]!++] = arc;
  const queue = createQueue();
  const spare: Tree[] = [];

  function emptyTree(toRoot: boolean): Tree {
    const tree = spare.pop() ?? {
      cost: new Float32Array(nodes),
      lengthM: new Float32Array(nodes),
      flatCost: new Float32Array(nodes),
      upM: new Float32Array(nodes),
      arc: new Int32Array(nodes),
      toRoot,
    };
    tree.cost.fill(Infinity);
    tree.lengthM.fill(Infinity);
    tree.toRoot = toRoot;
    return tree;
  }

  return {
    grow(root: number, toRoot: boolean, { costs, flat }: ArcCosts, { maxLengthM, blocked, ridden, onward }: Options): Tree {
      const tree = emptyTree(toRoot);
      const { cost, lengthM, flatCost, upM, arc } = tree;
      const [first, list, nextOf] = toRoot ? [firstIn, arcsIn, tailOf] : [firstOut, arcsOut, headOf];
      cost[root] = lengthM[root] = flatCost[root] = upM[root] = 0;
      arc[root] = -1;
      queue.clear();
      queue.push(0, root);
      while (queue.size > 0) {
        const key = queue.lowest;
        const node = queue.pop();
        // Costs are kept in single precision: an older, higher entry is one well above.
        if (key > cost[node]! * 1.000001 + 1e-6 || lengthM[node]! + (onward ? onward.lengthM[node]! : 0) > maxLengthM) continue;
        const light = net.nodeFlags[node]! & TRAFFIC_LIGHTS ? LIGHT_COST : 0;
        for (let k = first[node]!; k < first[node + 1]!; k++) {
          const a = list[k]!;
          const edge = a >> 1;
          const again = ridden?.[edge] ? RIDDEN_COST : 1;
          const next = nextOf(a);
          const total = cost[node]! + light + costs[a]! * again;
          if (total >= cost[next]! || (blocked.size > 0 && blocked.has(edge))) continue;
          cost[next] = total;
          lengthM[next] = lengthM[node]! + net.edgeLengthM[edge]!;
          flatCost[next] = flatCost[node]! + light + flat[edge]! * again;
          upM[next] = upM[node]! + (a & 1 ? net.edgeDownDm[edge]! : net.edgeUpDm[edge]!) / 10;
          arc[next] = a;
          queue.push(cost[next]!, next);
        }
      }
      return tree;
    },
    /** The edges between a junction and the root, nearest the junction first. */
    edgesTo({ arc, toRoot }: Tree, node: number): number[] {
      const edges: number[] = [];
      for (let a = arc[node]!; a !== -1; a = arc[toRoot ? headOf(a) : tailOf(a)]!) edges.push(a >> 1);
      return edges;
    },
    /** Gives a tree's memory back for the next one. */
    release: (tree: Tree) => void spare.push(tree),
  };
}
