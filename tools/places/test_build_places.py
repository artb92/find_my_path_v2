"""python -m unittest, from this folder. Builds a few places from hand-written OpenStreetMap data."""

import os
import tempfile
import unittest

from build_places import build

OSM = """<osm version="0.6">
  <node id="1" version="1" lat="48.01" lon="2.01"/>
  <node id="2" version="1" lat="48.01" lon="2.02"/>
  <node id="3" version="1" lat="48.02" lon="2.02"/>
  <node id="4" version="1" lat="48.05" lon="2.05"/>
  <node id="5" version="1" lat="48.055" lon="2.05"/>
  <node id="6" version="1" lat="48.06" lon="2.05"/>
  <node id="7" version="1" lat="48.1" lon="2.1"><tag k="place" v="town"/><tag k="name" v="Bourg"/></node>
  <node id="8" version="1" lat="48.011" lon="2.015"><tag k="leisure" v="park"/><tag k="name" v="Parc du Lac"/></node>
  <node id="9" version="1" lat="48.1" lon="2.1"><tag k="railway" v="station"/><tag k="name" v="Bourg Centre"/></node>
  <node id="10" version="1" lat="48.1" lon="2.1"><tag k="tourism" v="museum"/><tag k="name" v="Petit Musée"/></node>
  <way id="20" version="1"><nd ref="1"/><nd ref="2"/><nd ref="3"/><nd ref="1"/><tag k="leisure" v="park"/><tag k="name" v="Parc du Lac"/></way>
  <way id="21" version="1"><nd ref="5"/><nd ref="6"/><tag k="highway" v="tertiary"/><tag k="name" v="Côte du Bourg"/></way>
  <way id="22" version="1"><nd ref="4"/><nd ref="5"/><tag k="highway" v="tertiary"/><tag k="name" v="Côte du Bourg"/></way>
</osm>"""
RING = {"name": "Anneau", "aliases": ["Le rond"], "path": [[2.0, 48.0], [2.1, 48.0], [2.0, 48.0]]}
CLIMBS = [{"path": [[2.05, 48.05], [2.05, 48.061]]}, {"path": [[2.0, 48.0], [2.05, 48.05]]}]


class Build(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "area.osm")
            with open(path, "w", encoding="utf8") as f:
                f.write(OSM)
            places, cls.towns = build(path, [RING], CLIMBS)
        cls.places = {p["name"]: p for p in places}
        cls.count = len(places)

    def test_lists_cycling_places_first_class(self):
        self.assertEqual((self.places["Anneau"]["rank"], self.places["Anneau"]["path"]), (2, RING["path"]))

    def test_keeps_one_entry_for_a_park_mapped_twice(self):
        self.assertEqual(self.count, 4)
        self.assertEqual(self.places["Parc du Lac"]["bbox"], [2.01, 48.01, 2.02, 48.02])

    def test_puts_places_on_the_nearest_road(self):
        self.assertEqual((self.places["Parc du Lac"]["lon"], self.places["Parc du Lac"]["lat"]), (2.05, 48.05))

    def test_rides_a_named_climb_from_bottom_to_top(self):
        self.assertEqual(self.places["Côte du Bourg"]["path"], [[2.05, 48.05], [2.05, 48.061]])

    def test_finds_stations_by_both_names_and_leaves_out_unknown_museums(self):
        self.assertEqual(self.places["Bourg Centre"]["aliases"], ["Gare de Bourg Centre"])
        self.assertNotIn("Petit Musée", self.places)

    def test_lists_towns(self):
        self.assertEqual(self.towns, ["Bourg"])


if __name__ == "__main__":
    unittest.main()
