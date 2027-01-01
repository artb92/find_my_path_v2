import { afterEach, describe, expect, it, vi } from "vitest";
import { createBrouterAdapter, roadOf } from "./routing.adapter";

afterEach(() => vi.unstubAllGlobals());

describe("roads", () => {
  it.each([
    ["highway=primary surface=asphalt", { busy: true, unpaved: false }],
    ["highway=secondary_link", { busy: true, unpaved: false }],
    ["highway=secondary cycleway:right=lane", { busy: false, unpaved: false }],
    ["highway=secondary cycleway=no", { busy: true, unpaved: false }],
    ["highway=tertiary", { busy: false, unpaved: false }],
    ["highway=track", { busy: false, unpaved: true }],
    ["highway=track tracktype=grade1", { busy: false, unpaved: false }],
    ["highway=residential surface=gravel", { busy: false, unpaved: true }],
  ])("reads %s", (tags, road) => expect(roadOf(tags)).toEqual(road));

  it("gives each point the road leading to it", async () => {
    const coordinates = [[2.1, 48.8, 100], [2.11, 48.8, 100], [2.12, 48.8, 100], [2.13, 48.8, 100]];
    const messages = [
      ["Longitude", "Latitude", "WayTags", "NodeTags"],
      ["2120000", "48800000", "highway=primary", ""],
      ["2130000", "48800000", "highway=track", "highway=traffic_signals"],
    ];
    const body = { features: [{ geometry: { type: "LineString", coordinates }, properties: { messages } }] };
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify(body)));
    const routed = await createBrouterAdapter("http://brouter").route([], "road");
    expect(routed.roads.slice(1)).toEqual([
      { busy: true, unpaved: false },
      { busy: true, unpaved: false },
      { busy: false, unpaved: true },
    ]);
    expect(routed.trafficLights).toBe(1);
  });
});
