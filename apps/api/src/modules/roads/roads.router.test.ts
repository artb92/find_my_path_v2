import type { LatLon } from "@find-my-path/shared";
import { describe, expect, it } from "vitest";
import type { RoadNetwork } from "./index";
import { createRoadRouter } from "./index";

const CLASSES = ["secondary", "residential", "track"];
const SURFACES = ["paved", "cobbles", "good_gravel", "rough"];

/** Junctions on a grid of about 1 km, named by column and row: [1, 2] is 1 km east and 2 km north of [0, 0]. */
type Spot = [number, number];
interface Street {
  from: Spot;
  to: Spot;
  kind?: string;
  surface?: string;
  oneWay?: boolean;
  climbM?: number;
}

const KM_LAT = 1 / 111.195;
const KM_LON = KM_LAT / Math.cos((48.5 * Math.PI) / 180);
const place = ([x, y]: Spot): LatLon => ({ lon: 2 + x * KM_LON, lat: 48.5 + y * KM_LAT });

function network(streets: Street[], { lights = [], turns = [] }: { lights?: Spot[]; turns?: { before: number; at: Spot; after: number; only?: boolean }[] } = {}): RoadNetwork {
  const spots = [...new Set(streets.flatMap((s) => [s.from.join(), s.to.join()]))];
  const at = (spot: Spot) => spots.indexOf(spot.join());
  const e6 = (deg: number) => Math.round(deg * 1e6);
  const where = spots.map((s) => place(s.split(",").map(Number) as Spot));
  const points = streets.flatMap(({ from, to, climbM = 0 }) =>
    // One every 20 m or so, as tools/roads does on long straights.
    Array.from({ length: 51 }, (_, i) => {
      const [a, b] = [place(from), place(to)];
      return { lon: a.lon + ((b.lon - a.lon) * i) / 50, lat: a.lat + ((b.lat - a.lat) * i) / 50, ele: (climbM * i) / 50 };
    }),
  );
  return {
    bbox: [1.9, 48.4, 2.2, 48.6],
    sourceDate: "",
    classes: CLASSES,
    surfaces: SURFACES,
    nodeLon: Int32Array.from(where, (p) => e6(p.lon)),
    nodeLat: Int32Array.from(where, (p) => e6(p.lat)),
    nodeFlags: Uint8Array.from(spots, (s) => Number(lights.some((l) => l.join() === s))),
    edgeFrom: Uint32Array.from(streets, (s) => at(s.from)),
    edgeTo: Uint32Array.from(streets, (s) => at(s.to)),
    edgeLengthM: Float32Array.from(streets, (s) => 1000 * Math.hypot(s.to[0] - s.from[0], s.to[1] - s.from[1])),
    edgeUpDm: Uint16Array.from(streets, (s) => 10 * (s.climbM ?? 0)),
    edgeDownDm: new Uint16Array(streets.length),
    edgeClass: Uint8Array.from(streets, (s) => CLASSES.indexOf(s.kind ?? "residential")),
    edgeSurface: Uint8Array.from(streets, (s) => SURFACES.indexOf(s.surface ?? "paved")),
    edgeSpeedLimit: new Uint8Array(streets.length),
    edgeFlags: Uint8Array.from(streets, (s) => (s.oneWay ? 1 : 3)),
    edgePoints: Uint32Array.from({ length: streets.length + 1 }, (_, i) => 51 * i),
    pointLon: Int32Array.from(points, (p) => e6(p.lon)),
    pointLat: Int32Array.from(points, (p) => e6(p.lat)),
    pointEleDm: Int16Array.from(points, (p) => 10 * p.ele),
    turns: Uint32Array.from(turns.flatMap((t) => [t.before, at(t.at), t.after, Number(t.only ?? false)])),
  };
}

// A to B is 2 km straight through the middle, or round by the north.
const A: Spot = [0, 0];
const M: Spot = [1, 0];
const B: Spot = [2, 0];
const direct = (street: Partial<Street> = {}): Street[] => [
  { from: A, to: M, ...street },
  { from: M, to: B, ...street },
];
const round: Street[] = [
  { from: A, to: [0, 1] },
  { from: [0, 1], to: [1, 1] },
  { from: [1, 1], to: [2, 1] },
  { from: [2, 1], to: B },
];

async function ride(net: RoadNetwork, spots: Spot[], options?: Parameters<ReturnType<typeof createRoadRouter>["route"]>[2], bike: "road" | "gravel" = "road") {
  const routed = await createRoadRouter(net).route(spots.map(place), bike, options);
  const lats = routed.track.map(([, lat]) => (lat - 48.5) / KM_LAT);
  const km = routed.track.reduce((sum, [lon, lat], i) => {
    const [fromLon, fromLat] = routed.track[i - 1] ?? [lon, lat];
    return sum + Math.hypot((lon - fromLon) / KM_LON, (lat - fromLat) / KM_LAT);
  }, 0);
  return { ...routed, km, goesRound: Math.max(...lats) > 0.9 };
}

describe("createRoadRouter", () => {
  it("rides straight there, with one road per point", async () => {
    const { km, goesRound, track, roads } = await ride(network([...direct(), ...round]), [A, B]);
    expect(goesRound).toBe(false);
    expect(km).toBeCloseTo(2, 1);
    expect(roads).toHaveLength(track.length);
  });

  it("starts and stops part way along a street", async () => {
    const net = network([...direct(), ...round]);
    expect((await ride(net, [[0.25, 0], [1.5, 0]])).km).toBeCloseTo(1.25, 1);
    expect((await ride(net, [[0.25, 0], [0.75, 0]])).km).toBeCloseTo(0.5, 1);
    expect((await ride(net, [[0.75, 0], [0.25, 0]])).km).toBeCloseTo(0.5, 1);
  });

  it("goes round rather than against a one-way street", async () => {
    const net = network([...direct({ oneWay: true }), ...round]);
    expect((await ride(net, [A, B])).goesRound).toBe(false);
    expect((await ride(net, [B, A])).goesRound).toBe(true);
    // Behind on the same one-way street: all the way round the block.
    expect((await ride(net, [[1.75, 0], [1.25, 0]])).goesRound).toBe(true);
  });

  it("respects turn restrictions", async () => {
    expect((await ride(network([...direct(), ...round], { turns: [{ before: 0, at: M, after: 1 }] }), [A, B])).goesRound).toBe(true);
    const up: Street = { from: M, to: [1, 1] };
    const only = network([...direct(), ...round, up], { turns: [{ before: 0, at: M, after: 6, only: true }] });
    expect((await ride(only, [A, B])).goesRound).toBe(true);
    expect((await ride(only, [B, A])).goesRound).toBe(false);
  });

  it("stays out of places to avoid", async () => {
    const net = network([...direct(), ...round]);
    expect((await ride(net, [A, B], { avoid: [{ ...place(M), radiusM: 300 }] })).goesRound).toBe(true);
    await expect(ride(network(direct()), [A, B], { avoid: [{ ...place(M), radiusM: 300 }] })).rejects.toMatchObject({ code: "no_route" });
  });

  it("picks the road that suits the bike", async () => {
    const net = network([...direct({ kind: "track", surface: "rough" }), ...round]);
    expect((await ride(net, [A, B])).goesRound).toBe(true);
    const gravel = await ride(net, [A, B], {}, "gravel");
    expect(gravel.goesRound).toBe(false);
    expect(gravel.roads[5]).toEqual({ busy: false, unpaved: true });
  });

  it("goes round a climb that costs more than the detour", async () => {
    expect((await ride(network([...direct({ climbM: 20 }), ...round]), [A, B])).goesRound).toBe(false);
    expect((await ride(network([...direct({ climbM: 150 }), ...round]), [A, B])).goesRound).toBe(true);
  });

  it("counts the lights and gives elevation", async () => {
    const { trafficLights, track } = await ride(network(direct({ climbM: 20 }), { lights: [M] }), [A, [1.5, 0]]);
    expect(trafficLights).toBe(1);
    expect(track.at(-1)![2]).toBeCloseTo(10, 0);
  });

  it("carries on from a place to pass instead of turning back", async () => {
    const block: Street[] = [...direct(), { from: M, to: [1, 1] }, { from: [1, 1], to: [0, 1] }, { from: A, to: [0, 1] }];
    // Almost half way round the block and home: turning back is barely shorter.
    const { track } = await ride(network(block), [M, [0.05, 1], M]);
    const keys = track.map(([lon, lat]) => `${lon.toFixed(5)},${lat.toFixed(5)}`);
    expect(new Set(keys).size).toBeGreaterThan(0.9 * keys.length);
  });

  it("refuses a place with no road around", async () => {
    await expect(ride(network(direct()), [A, [1, 5]])).rejects.toMatchObject({ code: "no_route" });
  });

  it("stops between legs when the request is dropped", async () => {
    await expect(ride(network(direct()), [A, B], { signal: AbortSignal.abort() })).rejects.toThrow();
  });
});
