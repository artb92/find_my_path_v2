"""Builds the road network file the route engine keeps in memory.

Roads, one-way streets, surfaces and turn restrictions come from an OpenStreetMap extract, elevation
from IGN's RGE ALTI (bare ground, France). The network is cut into edges between junctions; each edge
carries its length, its climbing both ways, and what a rider cares about: road class, surface, speed
limit, cycle lane, cycle route. Only roads that can be reached from, and lead back to, the rest of the
network are kept, so any two points in the file can be connected.

File: "FMPROADS", a uint32 with the size of a JSON header, the header (padded to 8 bytes), then the
arrays it lists, little-endian, each starting on a multiple of 8 bytes.

Credits to show with the routes: © OpenStreetMap contributors (ODbL); IGN RGE ALTI (Licence Ouverte 2.0).

Usage: python build_roads.py --bbox 1.44,48.12,3.56,49.24 --out roads.bin
"""

from __future__ import annotations

import argparse
import json
import os
import struct
import urllib.request
from array import array
from concurrent.futures import ThreadPoolExecutor
from typing import Mapping, NamedTuple

import numpy as np
import osmium
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components

OSM_EXTRACT = "https://download.openstreetmap.fr/extracts/europe/france/ile_de_france-latest.osm.pbf"
IGN_WMS = (
    "https://data.geopf.fr/wms-r/wms?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap"
    "&LAYERS=ELEVATION.ELEVATIONGRIDCOVERAGE.HIGHRES&STYLES=&CRS=EPSG:4326&FORMAT=image/x-bil;bits=32"
    "&BBOX={south:.8f},{west:.8f},{north:.8f},{east:.8f}&WIDTH={width}&HEIGHT={height}"
)

MAGIC = b"FMPROADS"
VERSION = 1

ROAD_CLASSES = ["trunk", "primary", "secondary", "tertiary", "unclassified", "residential", "living_street", "service", "pedestrian", "cycleway", "track", "path"]
CLASS_OF = {name: i for i, name in enumerate(ROAD_CLASSES)}
SURFACES = ["paved", "cobbles", "good_gravel", "rough"]
PAVED, COBBLES, GOOD_GRAVEL, ROUGH = range(4)
SURFACE_OF = {
    **dict.fromkeys(["paved", "asphalt", "concrete", "concrete:plates", "concrete:lanes", "paving_stones", "chipseal", "metal", "wood"], PAVED),
    **dict.fromkeys(["sett", "cobblestone", "unhewn_cobblestone", "cobblestone:flattened"], COBBLES),
    **dict.fromkeys(["compacted", "fine_gravel"], GOOD_GRAVEL),
}

FORWARD, BACKWARD, CYCLE_LANE, CYCLE_ROUTE = 1, 2, 4, 8
TRAFFIC_LIGHTS = 1

GRID_DEG = 1 / 3600
GRID_TILE = 1440
# The longest stretch of road whose slope is taken as even.
MAX_STEP_M = 40
METRES_PER_DEG = 111_195
# Climbing gentler than this is left out, like the wobbles a bike computer ignores: summed over a
# ride's edges, the rest comes within a few percent of the climbing measured on the whole ride.
FLAT_GRADE = 0.01


class Road(NamedTuple):
    road_class: int
    surface: int
    flags: int
    speed_limit: int
    level: bool


def read_road(tags: Mapping[str, str]) -> Road | None:
    """What a way means for a cyclist, or None when it can't be ridden."""
    get = tags.get
    kind = get("highway", "").removesuffix("_link")
    if kind == "road":
        kind = "unclassified"
    if get("area") == "yes" or get("motorroad") == "yes" or get("bicycle") in ("no", "private", "dismount", "use_sidepath"):
        return None
    invited = get("bicycle") in ("yes", "designated", "permissive", "official")
    if not invited and (get("access") in ("no", "private", "military") or get("vehicle") in ("no", "private")):
        return None
    if kind in ("footway", "bridleway"):
        if not invited:
            return None
        kind = "path"
    if kind == "path" and get("bicycle") == "designated":
        kind = "cycleway"
    if kind not in CLASS_OF:
        return None

    surface = SURFACE_OF.get(get("surface", ""))
    if surface is None:
        if get("surface"):
            surface = ROUGH
        elif kind == "track":
            surface = {"grade1": PAVED, "grade2": GOOD_GRAVEL}.get(get("tracktype", ""), ROUGH)
        else:
            surface = ROUGH if kind == "path" else PAVED

    oneway = get("oneway")
    forward, backward = oneway != "-1", oneway not in ("yes", "1", "true") and get("junction") not in ("roundabout", "circular")
    lanes = [get(key, "") for key in ("cycleway", "cycleway:left", "cycleway:right", "cycleway:both")]
    if get("oneway:bicycle") == "no" or any(lane.startswith("opposite") for lane in lanes):
        forward = backward = True
    flags = FORWARD * forward | BACKWARD * backward
    if any(lane in ("lane", "track", "share_busway", "opposite_lane", "opposite_track", "opposite_share_busway") for lane in lanes):
        flags |= CYCLE_LANE

    limit = get("maxspeed", "")
    return Road(
        road_class=CLASS_OF[kind],
        surface=surface,
        flags=flags,
        speed_limit=min(int(limit), 255) if limit.isdecimal() else 0,
        # The ground model gives the river under a bridge and the hill over a tunnel.
        level=get("bridge", "no") != "no" or get("tunnel", "no") not in ("no", "building_passage"),
    )


class Osm(NamedTuple):
    roads: list[Road]
    way_ids: np.ndarray
    """Nodes of every road one after the other; road i has those from starts[i] to starts[i + 1]."""
    refs: np.ndarray
    lon: np.ndarray
    lat: np.ndarray
    starts: np.ndarray
    traffic_lights: np.ndarray
    cycle_route_ways: np.ndarray
    """(way, junction node, way, 1 if it's the only turn allowed) per turn restriction."""
    restrictions: np.ndarray


def read_osm(path: str) -> Osm:
    roads: list[Road] = []
    way_ids, refs, lon, lat, starts = array("q"), array("q"), array("d"), array("d"), array("q", [0])
    lights, route_ways, restrictions = array("q"), array("q"), []
    for item in osmium.FileProcessor(path).with_locations().with_filter(osmium.filter.KeyFilter("highway", "restriction", "restriction:bicycle", "route")):
        if item.is_node():
            if item.tags.get("highway") == "traffic_signals":
                lights.append(item.id)
        elif item.is_way():
            road = read_road(item.tags)
            nodes = [n for n in item.nodes if n.location.valid()] if road else []
            if len(nodes) < 2:
                continue
            roads.append(road)
            way_ids.append(item.id)
            for n in nodes:
                refs.append(n.ref)
                lon.append(n.lon)
                lat.append(n.lat)
            starts.append(len(refs))
        elif item.is_relation():
            if item.tags.get("route") == "bicycle":
                route_ways.extend(m.ref for m in item.members if m.type == "w")
            kind = item.tags.get("restriction:bicycle") or item.tags.get("restriction", "")
            if kind.startswith(("no_", "only_")) and "bicycle" not in item.tags.get("except", ""):
                by_role = {role: [m for m in item.members if m.role == role] for role in ("from", "via", "to")}
                # Turns through a whole street between two junctions are rare; only single junctions are read.
                if all(len(m) == 1 for m in by_role.values()) and by_role["via"][0].type == "n":
                    restrictions.append((by_role["from"][0].ref, by_role["via"][0].ref, by_role["to"][0].ref, kind.startswith("only_")))
    return Osm(
        roads, np.array(way_ids), np.array(refs), np.array(lon), np.array(lat), np.array(starts),
        np.array(lights, "i8"), np.unique(np.array(route_ways, "i8")), np.array(restrictions, "i8").reshape(-1, 4),
    )


class Grid(NamedTuple):
    """Ground elevation in metres, rows from north to south; (west, north) is the outer corner."""

    west: float
    north: float
    z: np.ndarray

    def at(self, lon: np.ndarray, lat: np.ndarray) -> np.ndarray:
        rows, cols = self.z.shape
        x = np.clip((lon - self.west) / GRID_DEG - 0.5, 0, cols - 1.001)
        y = np.clip((self.north - lat) / GRID_DEG - 0.5, 0, rows - 1.001)
        i, j = x.astype(int), y.astype(int)
        fx, fy = x - i, y - j
        top = self.z[j, i] * (1 - fx) + self.z[j, i + 1] * fx
        bottom = self.z[j + 1, i] * (1 - fx) + self.z[j + 1, i + 1] * fx
        return top * (1 - fy) + bottom * fy


def download_grid(west: float, south: float, east: float, north: float) -> Grid:
    cols, rows = round((east - west) / GRID_DEG), round((north - south) / GRID_DEG)
    z = np.zeros((rows, cols), "f4")

    def tile(corner: tuple[int, int]) -> None:
        row, col = corner
        height, width = min(GRID_TILE, rows - row), min(GRID_TILE, cols - col)
        url = IGN_WMS.format(
            south=north - (row + height) * GRID_DEG, north=north - row * GRID_DEG,
            west=west + col * GRID_DEG, east=west + (col + width) * GRID_DEG, width=width, height=height,
        )
        for attempt in range(3):
            try:
                body = urllib.request.urlopen(url, timeout=60).read()
                if len(body) == 4 * width * height:
                    z[row : row + height, col : col + width] = np.frombuffer(body, "<f4").reshape(height, width)
                    return
                error = body[:200].decode(errors="replace")
            except OSError as err:
                error = str(err)
        raise SystemExit(f"IGN elevation tile {corner} failed: {error}")

    with ThreadPoolExecutor(4) as pool:
        list(pool.map(tile, [(r, c) for r in range(0, rows, GRID_TILE) for c in range(0, cols, GRID_TILE)]))
    # The sea and places outside France have no data.
    z[z < -50] = 0
    return Grid(west, north, z)


def distances(lon: np.ndarray, lat: np.ndarray) -> np.ndarray:
    """Metres from each point to the next."""
    dx = np.diff(lon) * np.cos(np.radians((lat[1:] + lat[:-1]) / 2))
    return np.hypot(dx, np.diff(lat)) * METRES_PER_DEG


def build(osm: Osm, grid: Grid, bbox: tuple[float, float, float, float]) -> dict[str, np.ndarray]:
    way_of_point = np.repeat(np.arange(len(osm.roads)), np.diff(osm.starts))
    node_ids, node_of_point, uses = np.unique(osm.refs, return_inverse=True, return_counts=True)
    is_end = np.zeros(len(osm.refs), bool)
    is_end[osm.starts[:-1]] = is_end[osm.starts[1:] - 1] = True
    # An edge runs from one junction (or end of a road) to the next one along the same road.
    cuts = np.flatnonzero(is_end | (uses[node_of_point] > 1))
    same_road = way_of_point[cuts[:-1]] == way_of_point[cuts[1:]]
    first, last = cuts[:-1][same_road], cuts[1:][same_road]
    way = way_of_point[first]
    roads = np.array(osm.roads, "i4")[way]
    a, b, flags = node_of_point[first], node_of_point[last], roads[:, 2]

    west, south, east, north = bbox
    lon, lat = np.empty(len(node_ids)), np.empty(len(node_ids))
    lon[node_of_point], lat[node_of_point] = osm.lon, osm.lat
    inside = (lon >= west) & (lon <= east) & (lat >= south) & (lat <= north)
    keep = inside[a] & inside[b]
    forward, backward = keep & (flags & FORWARD > 0), keep & (flags & BACKWARD > 0)
    tails, heads = np.concatenate([a[forward], b[backward]]), np.concatenate([b[forward], a[backward]])
    links = coo_matrix((np.ones(len(tails), "i1"), (tails, heads)), shape=(len(node_ids),) * 2)
    _, group = connected_components(links, directed=True, connection="strong")
    main = group == np.bincount(group[a[keep]]).argmax()
    keep &= main[a] & main[b]
    first, last, way, roads, a, b, flags = (x[keep] for x in (first, last, way, roads, a, b, flags))

    # Points of each kept edge, ends included, with one added every MAX_STEP_M on long straights.
    count = last - first + 1
    offset = np.concatenate([[0], np.cumsum(count)])
    source = np.arange(offset[-1]) + np.repeat(first - offset[:-1], count)
    edge = np.repeat(np.arange(len(first)), count)
    step = np.append(distances(osm.lon[source], osm.lat[source]), 0)
    step[offset[1:] - 1] = 0
    parts = np.maximum(np.ceil(step / MAX_STEP_M).astype(int), 1)
    at = np.repeat(np.arange(len(source)), parts)
    share = (np.arange(len(at)) - np.repeat(np.cumsum(parts) - parts, parts)) / parts[at]
    following = np.minimum(at + 1, len(source) - 1)
    point_lon = osm.lon[source][at] * (1 - share) + osm.lon[source][following] * share
    point_lat = osm.lat[source][at] * (1 - share) + osm.lat[source][following] * share
    edge = edge[at]
    offset = np.concatenate([[0], np.cumsum(np.bincount(edge, minlength=len(first)))])

    step = np.append(distances(point_lon, point_lat), 0)
    step[offset[1:] - 1] = 0
    length = np.add.reduceat(step, offset[:-1])
    z = grid.at(point_lon, point_lat)
    along = np.concatenate([[0], np.cumsum(step)[:-1]])
    share = (along - along[offset[:-1]][edge]) / np.maximum(length, 0.1)[edge]
    straight = z[offset[:-1]][edge] * (1 - share) + z[offset[1:] - 1][edge] * share
    z = np.round(np.where(roads[edge, 4] > 0, straight, z) * 10)
    rise = np.append(np.diff(z), 0)
    rise[offset[1:] - 1] = 0
    flat = FLAT_GRADE * step * 10

    kept_nodes, ends = np.unique(np.concatenate([a, b]), return_inverse=True)
    a, b = np.split(ends, 2)
    ids = node_ids[kept_nodes]
    flags = flags | np.where(np.isin(osm.way_ids[way], osm.cycle_route_ways), CYCLE_ROUTE, 0)
    # A light mapped just before a junction, in the middle of an edge, counts at the edge's far end.
    lit = np.isin(osm.refs, osm.traffic_lights)
    lights_before = np.concatenate([[0], np.cumsum(lit)])
    mid_lights = lights_before[last] - lights_before[first + 1] > 0
    node_flags = np.isin(ids, osm.traffic_lights) * TRAFFIC_LIGHTS
    node_flags[b[mid_lights]] = TRAFFIC_LIGHTS

    return {
        "nodeLon": np.round(lon[kept_nodes] * 1e6).astype("<i4"),
        "nodeLat": np.round(lat[kept_nodes] * 1e6).astype("<i4"),
        "nodeFlags": node_flags.astype("u1"),
        "edgeFrom": a.astype("<u4"),
        "edgeTo": b.astype("<u4"),
        "edgeLengthM": length.astype("<f4"),
        "edgeUpDm": np.add.reduceat(np.maximum(rise - flat, 0), offset[:-1]).round().astype("<u2"),
        "edgeDownDm": np.add.reduceat(np.maximum(-rise - flat, 0), offset[:-1]).round().astype("<u2"),
        "edgeClass": roads[:, 0].astype("u1"),
        "edgeSurface": roads[:, 1].astype("u1"),
        "edgeSpeedLimit": roads[:, 3].astype("u1"),
        "edgeFlags": flags.astype("u1"),
        "edgePoints": offset.astype("<u4"),
        "pointLon": np.round(point_lon * 1e6).astype("<i4"),
        "pointLat": np.round(point_lat * 1e6).astype("<i4"),
        "pointEleDm": z.astype("<i2"),
        "turns": turns(osm, ids, way, a, b),
    }


def turns(osm: Osm, node_ids: np.ndarray, way: np.ndarray, a: np.ndarray, b: np.ndarray) -> np.ndarray:
    """(edge, node, edge, 1 if it's the only turn allowed) per restriction whose two roads each meet the junction once."""
    junctions = np.flatnonzero(np.isin(node_ids, osm.restrictions[:, 1]))
    index = dict(zip(node_ids[junctions].tolist(), junctions.tolist()))
    touching: dict[tuple[int, int], list[int]] = {}
    for e in np.flatnonzero(np.isin(a, junctions) | np.isin(b, junctions)).tolist():
        for node in {int(a[e]), int(b[e])}:
            touching.setdefault((int(osm.way_ids[way[e]]), node), []).append(e)
    out = []
    for came_from, via, to, only in osm.restrictions.tolist():
        node = index.get(via)
        if node is None:
            continue
        before, after = touching.get((came_from, node), []), touching.get((to, node), [])
        if len(before) == len(after) == 1:
            out.append((before[0], node, after[0], only))
    return np.array(out, "<u4").reshape(-1, 4)


def write(path: str, arrays: dict[str, np.ndarray], bbox: tuple[float, ...], source_date: str) -> None:
    padded = lambda size: (size + 7) // 8 * 8
    listed, position = [], 0
    for name, values in arrays.items():
        listed.append({"name": name, "type": values.dtype.str.lstrip("<|"), "offset": position, "length": values.size})
        position += padded(values.nbytes)
    header = json.dumps({"version": VERSION, "bbox": bbox, "sourceDate": source_date, "classes": ROAD_CLASSES, "surfaces": SURFACES, "arrays": listed}).encode()
    start = len(MAGIC) + 4
    header = header.ljust(padded(start + len(header)) - start)
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    # Written aside first, so a stopped build never leaves half a file for the API to load.
    with open(f"{path}.part", "wb") as out:
        out.write(MAGIC + struct.pack("<I", len(header)) + header)
        for values in arrays.values():
            out.write(values.tobytes().ljust(padded(values.nbytes), b"\0"))
    os.replace(f"{path}.part", path)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--bbox", required=True, help="minLon,minLat,maxLon,maxLat")
    parser.add_argument("--out", required=True)
    parser.add_argument("--osm", default=OSM_EXTRACT, help="OpenStreetMap extract covering the area: a URL or a .osm.pbf file")
    parser.add_argument("--cache", default="cache", help="where the extract is downloaded, once")
    args = parser.parse_args()
    west, south, east, north = bbox = tuple(map(float, args.bbox.split(",")))

    extract = args.osm
    if extract.startswith("http"):
        os.makedirs(args.cache, exist_ok=True)
        extract = os.path.join(args.cache, os.path.basename(args.osm))
        if not os.path.exists(extract):
            print(f"downloading {args.osm}")
            urllib.request.urlretrieve(args.osm, f"{extract}.part")
            os.replace(f"{extract}.part", extract)
    print("downloading elevation")
    grid = download_grid(west - 0.02, south - 0.02, east + 0.02, north + 0.02)
    print("reading roads")
    osm = read_osm(extract)
    print(f"{len(osm.roads)} roads, {len(osm.restrictions)} turn restrictions")
    arrays = build(osm, grid, bbox)
    timestamp = osmium.io.Reader(extract, osmium.osm.osm_entity_bits.NOTHING).header().get("osmosis_replication_timestamp", "")
    write(args.out, arrays, bbox, timestamp)
    print(f"{len(arrays['nodeLon'])} junctions, {len(arrays['edgeFrom'])} edges, {len(arrays['turns'])} turns, {os.path.getsize(args.out) / 1e6:.0f} MB in {args.out}")


if __name__ == "__main__":
    main()
