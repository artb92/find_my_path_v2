"""python -m unittest, from this folder. Builds a tiny network from hand-written OpenStreetMap data."""

import os
import tempfile
import unittest

import numpy as np

from build_roads import BACKWARD, CLASS_OF, CYCLE_LANE, CYCLE_ROUTE, FORWARD, GOOD_GRAVEL, GRID_DEG, PAVED, ROUGH, Grid, build, read_osm, read_road

BBOX = (2.0, 48.0, 2.1, 48.1)
# A square of four junctions (1 to 4), a road through 1-5-2 with a bend, and a dead-end one-way street 2-6.
OSM = """<osm version="0.6">
  <node id="1" version="1" lat="48.01" lon="2.01"/>
  <node id="2" version="1" lat="48.01" lon="2.02"><tag k="highway" v="traffic_signals"/></node>
  <node id="3" version="1" lat="48.02" lon="2.02"/>
  <node id="4" version="1" lat="48.02" lon="2.01"/>
  <node id="5" version="1" lat="48.011" lon="2.015"/>
  <node id="6" version="1" lat="48.01" lon="2.03"/>
  <way id="10" version="1"><nd ref="1"/><nd ref="5"/><nd ref="2"/><tag k="highway" v="secondary"/></way>
  <way id="11" version="1"><nd ref="2"/><nd ref="3"/><nd ref="4"/><tag k="highway" v="residential"/></way>
  <way id="12" version="1"><nd ref="4"/><nd ref="1"/><tag k="highway" v="track"/></way>
  <way id="13" version="1"><nd ref="2"/><nd ref="6"/><tag k="highway" v="residential"/><tag k="oneway" v="yes"/></way>
  <relation id="20" version="1"><member type="way" ref="10" role="from"/><member type="node" ref="2" role="via"/><member type="way" ref="11" role="to"/><tag k="type" v="restriction"/><tag k="restriction" v="no_left_turn"/></relation>
  <relation id="21" version="1"><member type="way" ref="12" role=""/><tag k="type" v="route"/><tag k="route" v="bicycle"/></relation>
</osm>"""


class ReadRoad(unittest.TestCase):
    def test_keeps_only_what_a_bike_can_ride(self):
        self.assertIsNone(read_road({"highway": "motorway"}))
        self.assertIsNone(read_road({"highway": "footway"}))
        self.assertIsNone(read_road({"highway": "service", "access": "private"}))
        self.assertIsNone(read_road({"highway": "primary", "bicycle": "use_sidepath"}))
        self.assertEqual(read_road({"highway": "footway", "bicycle": "yes"}).road_class, CLASS_OF["path"])
        self.assertEqual(read_road({"highway": "service", "access": "private", "bicycle": "yes"}).road_class, CLASS_OF["service"])

    def test_surface(self):
        self.assertEqual(read_road({"highway": "residential"}).surface, PAVED)
        self.assertEqual(read_road({"highway": "track"}).surface, ROUGH)
        self.assertEqual(read_road({"highway": "track", "tracktype": "grade2"}).surface, GOOD_GRAVEL)
        self.assertEqual(read_road({"highway": "tertiary", "surface": "mud"}).surface, ROUGH)

    def test_one_way_streets(self):
        both = FORWARD | BACKWARD
        self.assertEqual(read_road({"highway": "residential", "oneway": "yes"}).flags, FORWARD)
        self.assertEqual(read_road({"highway": "residential", "oneway": "-1"}).flags, BACKWARD)
        self.assertEqual(read_road({"highway": "residential", "junction": "roundabout"}).flags, FORWARD)
        self.assertEqual(read_road({"highway": "residential", "oneway": "yes", "oneway:bicycle": "no"}).flags, both)
        self.assertEqual(read_road({"highway": "residential", "oneway": "yes", "cycleway:left": "opposite_lane"}).flags, both | CYCLE_LANE)


class Build(unittest.TestCase):
    def setUp(self):
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "tiny.osm")
            with open(path, "w") as out:
                out.write(OSM)
            osm = read_osm(path)
        # The ground rises 1 m per grid cell towards the north.
        rows = round(0.1 / GRID_DEG)
        z = np.repeat(np.arange(rows, 0, -1, dtype="f4")[:, None], rows, axis=1)
        self.net = build(osm, Grid(2.0, 48.1, z), BBOX)

    def test_cuts_roads_at_junctions_and_drops_dead_ends(self):
        # Way 13 can't be ridden back, so its end is out of the network.
        self.assertEqual(len(self.net["nodeLon"]), 3)
        self.assertEqual(self.net["edgeClass"].tolist(), [CLASS_OF["secondary"], CLASS_OF["residential"], CLASS_OF["track"]])
        self.assertEqual(self.net["nodeFlags"].sum(), 1)

    def test_measures_length_and_climbing(self):
        length = self.net["edgeLengthM"][2]
        self.assertAlmostEqual(length, 0.01 * 111_195, delta=1)
        # Way 12 heads south from node 4 to node 1: 36 cells of 1 m, less the 1% that counts as flat.
        self.assertEqual(self.net["edgeUpDm"][2], 0)
        self.assertAlmostEqual(self.net["edgeDownDm"][2], 360 - 0.01 * length * 10, delta=2)
        first, last = self.net["edgePoints"][2], self.net["edgePoints"][3] - 1
        self.assertAlmostEqual(int(self.net["pointEleDm"][first]) - int(self.net["pointEleDm"][last]), 360, delta=2)

    def test_turns_and_cycle_routes(self):
        [[came_from, node, to, only]] = self.net["turns"].tolist()
        self.assertEqual((came_from, to, only), (0, 1, 0))
        self.assertEqual(self.net["nodeLon"][node], 2_020_000)
        self.assertEqual(self.net["edgeFlags"][2] & CYCLE_ROUTE, CYCLE_ROUTE)


if __name__ == "__main__":
    unittest.main()
