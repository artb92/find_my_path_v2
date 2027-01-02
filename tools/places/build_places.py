"""Builds the list of named places the app finds without asking an online service.

Two sources, in order of trust: cycling.json next to this script, the rings and climbs cyclists know by name,
kept by hand; then OpenStreetMap's parks, forests, lakes, castles, monuments, museums, stations and roads
named "Côte de ...". A `path` is how the place is ridden: a climb from bottom to top, a ring all the way round.

Usage: python build_places.py --osm ile-de-france.osm.pbf --climbs climbs.json --out places.json
"""

from __future__ import annotations

import argparse
import json
import math
import os
import re
import urllib.request
from collections import defaultdict
from collections.abc import Mapping

import numpy as np
import osmium
from scipy.spatial import cKDTree

OSM_EXTRACT = "https://download.openstreetmap.fr/extracts/europe/france/ile_de_france-latest.osm.pbf"

# Kinds of places a rider names, and whether they count without being in Wikidata.
WANTED: dict[str, dict[str, bool]] = {
    "leisure": {"park": True, "nature_reserve": True, "stadium": True, "marina": True, "garden": False, "track": False, "golf_course": False, "sports_centre": False, "water_park": True},
    "natural": {"water": True, "peak": True, "wood": True, "beach": True, "cliff": True, "cave_entrance": False},
    "landuse": {"forest": True},
    "boundary": {"forest": True, "protected_area": True},
    "tourism": {"attraction": False, "museum": False, "viewpoint": True, "theme_park": True, "zoo": True},
    "historic": {"castle": True, "monument": True, "fort": True, "abbey": True, "monastery": True, "ruins": False, "manor": False, "aqueduct": False},
    "man_made": {"tower": False, "bridge": False, "windmill": True, "observatory": True},
    "amenity": {"place_of_worship": False, "theatre": False, "university": False},
    "railway": {"station": True, "halt": True},
    "aeroway": {"aerodrome": True},
    "place": {"suburb": False, "quarter": False, "neighbourhood": False, "island": False, "square": False},
}
AREA_KEYS = ("leisure", "natural", "landuse", "boundary")
TOWNS = {"city", "town", "village", "municipality"}
OTHER_NAMES = ("alt_name", "short_name", "official_name", "loc_name", "name:en", "name:fr")
CLIMB_ROAD = re.compile(r"^(c[ôo]te|mont[ée]e|raidillon) ", re.IGNORECASE)

# Where a rider can stop at a place: the middle of a lake or a courtyard is out of reach.
REACHABLE = {"primary", "secondary", "tertiary", "unclassified", "residential", "living_street", "cycleway"}

SAME_PLACE_M = 400
SAME_ROAD_M = 1500
ON_ROAD_M = 60

Point = tuple[float, float]  # lon, lat


def distance_m(a: Point, b: Point) -> float:
    return math.hypot((a[0] - b[0]) * 111_320 * math.cos(math.radians(a[1])), (a[1] - b[1]) * 110_540)


def kind_of(tags: Mapping[str, str]) -> tuple[str, bool] | None:
    """("area" or "poi", known to Wikidata) for a place worth listing, else None."""
    known = "wikidata" in tags or "wikipedia" in tags
    for key, values in WANTED.items():
        enough = values.get(tags.get(key, ""))
        if enough or (enough is False and known):
            return "area" if key in AREA_KEYS else "poi", known
    return None


def other_names(tags: Mapping[str, str]) -> list[str]:
    names = {n.strip() for key in OTHER_NAMES for n in tags.get(key, "").split(";")}
    if tags.get("railway") in ("station", "halt"):
        names.add(f"Gare de {tags['name']}")
    return sorted(names - {"", tags["name"]})


def climb_path(road: list[Point], climbs: list[dict]) -> list[Point] | None:
    """Bottom and top of the climb that runs along most of this road."""
    best, best_share = None, 0.5
    for climb in climbs:
        path = climb["path"]
        if min(distance_m(road[0], tuple(p)) for p in path) > 5000:
            continue
        share = sum(near_line(p, path) for p in road) / len(road)
        if share > best_share:
            best, best_share = [tuple(path[0]), tuple(path[-1])], share
    return best


def near_line(p: Point, line: list[Point]) -> bool:
    for a, b in zip(line, line[1:]):
        ab, ap = distance_m(a, b) or 1.0, distance_m(a, p)
        along = max(0.0, min(1.0, (ap**2 + ab**2 - distance_m(b, p) ** 2) / (2 * ab**2)))
        if distance_m(p, (a[0] + along * (b[0] - a[0]), a[1] + along * (b[1] - a[1]))) < ON_ROAD_M:
            return True
    return False


def read_osm(path: str) -> tuple[list[dict], set[str], dict[str, list[list[Point]]], list[Point]]:
    places: list[dict] = []
    towns: set[str] = set()
    roads: dict[str, list[list[Point]]] = defaultdict(list)
    reachable: list[Point] = []
    objects = osmium.FileProcessor(path).with_areas().with_filter(osmium.filter.KeyFilter("name", "highway"))
    for obj in objects:
        tags = dict(obj.tags)
        if obj.is_way() and tags.get("highway") in REACHABLE and not {tags.get("access"), tags.get("bicycle")} & {"no", "private"}:
            reachable += [(n.lon, n.lat) for n in obj.nodes if n.location.valid()]
        name = tags.get("name")
        if not name:
            continue
        if obj.is_way() and "highway" in tags and CLIMB_ROAD.match(name):
            line = [(n.lon, n.lat) for n in obj.nodes if n.location.valid()]
            if line:
                roads[name].append(line)
        if obj.is_node() and tags.get("place") in TOWNS:
            towns.add(name)
        # Closed ways and multipolygons come again as areas.
        if not (obj.is_node() or obj.is_area()) or not (kind := kind_of(tags)):
            continue
        if obj.is_node():
            lon, lat, bbox = obj.lon, obj.lat, None
        else:
            ring = [(n.lon, n.lat) for outer in obj.outer_rings() for n in outer]
            west, south, east, north = (f(p[i] for p in ring) for f, i in ((min, 0), (min, 1), (max, 0), (max, 1)))
            lon, lat, bbox = (west + east) / 2, (south + north) / 2, [west, south, east, north]
        area, known = kind
        places.append({"name": name, "aliases": other_names(tags), "lon": lon, "lat": lat, "kind": area, "known": known, **({"bbox": bbox} if bbox else {})})
    return places, towns, roads, reachable


def join_roads(roads: dict[str, list[list[Point]]]) -> list[tuple[str, list[Point]]]:
    """OpenStreetMap cuts a road into many ways: pieces with one name, close together, are one road."""
    out = []
    for name, pieces in roads.items():
        groups: list[list[Point]] = []
        for piece in pieces:
            group = next((g for g in groups if distance_m(g[0], piece[0]) < SAME_ROAD_M), None)
            group.extend(piece) if group else groups.append(list(piece))
        out += [(name, g) for g in groups]
    return out


def move_to_road(places: list[dict], reachable: list[Point]) -> None:
    flat = np.array([math.cos(math.radians(reachable[0][1])), 1.0])
    nearest = cKDTree(np.array(reachable) * flat).query(np.array([(p["lon"], p["lat"]) for p in places]) * flat)[1]
    for place, i in zip(places, nearest):
        place["lon"], place["lat"] = reachable[i]


def size(place: dict) -> float:
    box = place.get("bbox")
    return distance_m((box[0], box[1]), (box[2], box[3])) if box else 0.0


def without_repeats(places: list[dict]) -> list[dict]:
    """One entry per name and spot, the best known and largest: a castle is often mapped as point, building and park."""
    kept: dict[str, list[dict]] = defaultdict(list)
    for place in sorted(places, key=lambda p: (not p["known"], -size(p))):
        twins = kept[place["name"].casefold()]
        if all(distance_m((t["lon"], t["lat"]), (place["lon"], place["lat"])) > max(SAME_PLACE_M, size(t)) for t in twins):
            twins.append(place)
    return [p for twins in kept.values() for p in twins]


def rounded(values: list[float]) -> list[float]:
    return [round(v, 5) for v in values]


def build(osm: str, cycling: list[dict], climbs: list[dict]) -> tuple[list[dict], list[str]]:
    places, towns, roads, reachable = read_osm(osm)
    # "Parc" or "Château" alone names nothing.
    places = [p for p in without_repeats(places) if p["known"] or " " in p["name"]]
    move_to_road(places, reachable)
    for name, road in join_roads(roads):
        path = climb_path(road, climbs)
        lon, lat = path[-1] if path else road[len(road) // 2]
        places.append({"name": name, "aliases": [], "lon": lon, "lat": lat, "kind": "poi", "known": False, **({"path": path} if path else {})})

    out = []
    for p in cycling:
        lon, lat = p["path"][-1]
        ridden = {"path": p["path"]} if len(p["path"]) > 1 else {}
        out.append({"name": p["name"], "aliases": p["aliases"], "lon": lon, "lat": lat, "kind": p.get("kind", "poi"), "rank": 2, **({"bbox": p["bbox"]} if "bbox" in p else {}), **ridden})
    for p in sorted(places, key=lambda p: (p["name"], p["lon"])):
        place = {"name": p["name"], "lon": round(p["lon"], 5), "lat": round(p["lat"], 5), "kind": p["kind"], "rank": int(p["known"])}
        if p["aliases"]:
            place["aliases"] = p["aliases"]
        if "bbox" in p and size(p) > 600:
            place["bbox"] = rounded(p["bbox"])
        if "path" in p:
            place["path"] = [rounded(q) for q in p["path"]]
        out.append(place)
    return out, sorted(towns)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--osm", default=OSM_EXTRACT, help="OpenStreetMap extract covering the area: a URL or a .osm.pbf file")
    parser.add_argument("--climbs", required=True, help="the climb index tools/climbs builds")
    parser.add_argument("--out", required=True)
    parser.add_argument("--cache", default="cache", help="where the extract is downloaded, once")
    args = parser.parse_args()

    extract = args.osm
    if extract.startswith("http"):
        os.makedirs(args.cache, exist_ok=True)
        extract = os.path.join(args.cache, os.path.basename(args.osm))
        if not os.path.exists(extract):
            print(f"downloading {args.osm}")
            urllib.request.urlretrieve(args.osm, f"{extract}.part")
            os.replace(f"{extract}.part", extract)

    with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "cycling.json"), encoding="utf8") as f:
        cycling = json.load(f)
    with open(args.climbs, encoding="utf8") as f:
        climbs = json.load(f)["climbs"]
    places, towns = build(extract, cycling, climbs)
    with open(args.out, "w", encoding="utf8") as f:
        f.write('{"source": "© OpenStreetMap contributors (ODbL)",\n')
        f.write(f'"towns": {json.dumps(towns, ensure_ascii=False)},\n"places": [\n')
        f.write(",\n".join(json.dumps(p, ensure_ascii=False, separators=(",", ":")) for p in places))
        f.write("\n]}\n")
    print(f"{len(places)} places, {len(cycling)} of them cycling places")


if __name__ == "__main__":
    main()
