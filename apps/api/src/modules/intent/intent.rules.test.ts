import { describe, expect, it } from "vitest";
import { parseWithRules } from "./intent.rules";

const pins = [
  { label: "A", lat: 48.8, lon: 2.1 },
  { label: "B", lat: 48.7, lon: 2.2 },
];

describe("rules parser", () => {
  it.each([
    ["80 km loop From Eiffel Tower with around 500m elevation", { start: "Eiffel Tower", loop: true, distanceKm: 80, elevationGainM: 500 }],
    ["boucle de 80km depuis Versaille avec 500m D+", { start: "Versaille", loop: true, distanceKm: 80, elevationGainM: 500 }],
    ["A loop from Versailles of about 80 km", { start: "Versailles", loop: true, distanceKm: 80, elevationGainM: null }],
    ["From Paris to Versailles", { start: "Paris", end: "Versailles", loop: false, distanceKm: null }],
    ["de Paris à Rambouillet", { start: "Paris", end: "Rambouillet", loop: false }],
    ["Asnières-sur-Seine to Saint-Germain-en-Laye", { start: "Asnières-sur-Seine", end: "Saint-Germain-en-Laye", loop: false }],
    ["from 12 rue de Bretagne Asnières to Versailles", { start: "12 rue de Bretagne Asnières", end: "Versailles" }],
    ["gravel loop of 60 km from A", { start: "pin:A", bike: "gravel", distanceKm: 60 }],
    ["dénivelé de 1 200 m, 100 km au départ de Fontainebleau", { start: "Fontainebleau", distanceKm: 100, elevationGainM: 1200 }],
    ["Paris - Versailles", { start: "Paris", end: "Versailles" }],
    ["boucle de 100 km autour de Fontainebleau", { start: "Fontainebleau", loop: true, distanceKm: 100 }],
    ["aller-retour de Paris à Versailles", { start: "Paris", end: "Versailles", outAndBack: true }],
    ["boucle de 70 bornes depuis Rambouillet avec pas mal de dénivelé", { start: "Rambouillet", distanceKm: 70, elevationGainM: 490 }],
    ["hilly 60k loop from Chevreuse", { start: "Chevreuse", distanceKm: 60, elevationGainM: 420 }],
    ["flat 40 km ride from Paris", { start: "Paris", distanceKm: 40, elevationGainM: 120 }],
    ["40 miles loop from Versailles", { start: "Versailles", distanceKm: 64 }],
    ["je pars de Sèvres et je veux rouler 1h30", { start: "Sèvres", loop: true, distanceKm: 38 }],
    ["sortie d'une heure et demie en gravel depuis Poissy", { start: "Poissy", bike: "gravel", distanceKm: 27 }],
    ["create a loop from Eiffel Tower , going to Anneau de Longchamp and back", { start: "Eiffel Tower", loop: true, end: null, outAndBack: true, via: [{ place: "Anneau de Longchamp", kind: "point" }] }],
    ["loop from Paris to Saclay and Chevreuse, 90 km", { start: "Paris", end: null, distanceKm: 90, via: [{ place: "Saclay", kind: "point" }, { place: "Chevreuse", kind: "point" }] }],
    ["aller-retour de Paris au château de Versailles", { start: "Paris", end: "château de Versailles", outAndBack: true }],
    ["I'm going to ride 60 km from Paris", { start: "Paris", end: null, distanceKm: 60 }],
    ["Something quiet around Saint-Germain-en-Laye for a sunday morning, maybe 2 hours", { start: "Saint-Germain-en-Laye", distanceKm: 50 }],
  ])("reads %s", (query, expected) => {
    const result = parseWithRules(query, pins);
    expect(result?.complete).toBe(true);
    expect(result?.intent).toMatchObject(expected);
  });

  it.each([
    [
      "Build a  nice loop start and from Asnières, about 100km long,  going through Versailles",
      { start: "Asnières", loop: true, distanceKm: 100, via: [{ place: "Versailles", kind: "point" }] },
    ],
    [
      "build a route from Versailles to Paris, going through Poissy, avoiding Chatou",
      { start: "Versailles", end: "Paris", via: [{ place: "Poissy", kind: "point" }], avoid: ["Chatou"] },
    ],
    ["build a loop from Asnières, going towards south west", { start: "Asnières", loop: true, direction: "SW" }],
    ["boucle de 60 km depuis Versailles vers le sud-est en évitant Buc et Jouy-en-Josas", { start: "Versailles", direction: "SE", avoid: ["Buc", "Jouy-en-Josas"] }],
    ["loop from Paris heading north, avoiding Saint-Denis, 50 km", { start: "Paris", direction: "N", avoid: ["Saint-Denis"], distanceKm: 50 }],
    [
      "I want to generate a 100km route from Asnières, with 1500m of elevation, with multiple loops over Meudon climbs",
      { start: "Asnières", loop: true, distanceKm: 100, elevationGainM: 1500, via: [{ place: "Meudon", kind: "point" }] },
    ],
    ["80 km loop from Versailles with 1200 m, laps of the climbs of the vallée de Chevreuse", { via: [{ place: "vallée de Chevreuse", kind: "area" }] }],
    ["boucle de 60 km depuis Paris avec 900 m de D+, plusieurs tours sur les côtes de Meudon", { start: "Paris", via: [{ place: "Meudon", kind: "point" }] }],
    ["50 km loop from Sèvres with 1000 m of climbing, repeating the climbs", { start: "Sèvres", via: [], elevationGainM: 1000 }],
  ])("reads the harder request %s", (query, expected) => {
    const result = parseWithRules(query, pins);
    expect(result?.complete).toBe(true);
    expect(result?.intent).toMatchObject(expected);
  });

  it("keeps stops in order and tells areas from points", () => {
    const result = parseWithRules("From Paris to Rambouillet via Saclay and the forêt de Meudon", pins);
    expect(result?.complete).toBe(true);
    expect(result?.intent.via).toEqual([
      { place: "Saclay", kind: "point" },
      { place: "forêt de Meudon", kind: "area" },
    ]);
  });

  it("reads a loop through an area, in French", () => {
    const result = parseWithRules("boucle de 70 km depuis Versailles en passant par la vallée de Chevreuse", pins);
    expect(result?.intent).toMatchObject({ start: "Versailles", loop: true, via: [{ place: "la vallée de Chevreuse", kind: "area" }] });
  });

  it("maps pins used as stops", () => {
    expect(parseWithRules("from A to Paris via B", pins)?.intent).toMatchObject({ start: "pin:A", via: [{ place: "pin:B" }] });
  });

  it("flags words it didn't understand", () => {
    const result = parseWithRules("60 km loop from Annecy, avoid main roads, one big climb", pins);
    expect(result?.intent.start).toBe("Annecy");
    expect(result?.complete).toBe(false);
  });

  it("gives up without a start, or without anything route-like", () => {
    expect(parseWithRules("80 km with 500 m of climbing", pins)).toBeNull();
    expect(parseWithRules("hello there", pins)).toBeNull();
  });

  it("finds known places whatever the words around them", () => {
    const placeIn = (text: string) => /mont Valérien|côte des Gardes/.exec(text)?.[0] ?? null;
    const result = parseWithRules("50 km loop from Boulogne climbing the mont Valérien, with the côte des Gardes", [], placeIn);
    expect(result?.complete).toBe(true);
    expect(result?.intent).toMatchObject({
      start: "Boulogne",
      via: [
        { place: "mont Valérien", kind: "point" },
        { place: "côte des Gardes", kind: "point" },
      ],
    });
  });

  describe("laps and repeated climbs", () => {
    const known = /anneau de longchamp|longchamp|polygone de vincennes|mont valérien|côte des gardes/i;
    const placeIn = (text: string) => known.exec(text)?.[0] ?? null;

    it.each([
      ["create a loop from Eiffel Tower , going to Anneau de Longchamp for 3 laps and back", "Eiffel Tower", "Anneau de Longchamp", 3],
      ["do a route from Paris that goes 5 times through climb mont Valérien", "Paris", "mont Valérien", 5],
      ["60 km loop from Paris, climb mont Valérien three times", "Paris", "mont Valérien", 3],
      ["climb mont Valérien 3 times from Suresnes", "Suresnes", "mont Valérien", 3],
      ["5 hill repeats on the côte des Gardes from Sèvres, 30 km", "Sèvres", "côte des Gardes", 5],
      ["Longchamp x5 from Porte Maillot", "Porte Maillot", "Longchamp", 5],
      ["loop from Paris, Longchamp, 3 laps, 40 km", "Paris", "Longchamp", 3],
      ["start at Longchamp, 3 laps", "Longchamp", "Longchamp", 3],
      ["boucle depuis Paris, monter 4 fois la côte des Gardes", "Paris", "côte des Gardes", 4],
      ["boucle depuis Paris en passant deux fois par la côte des Gardes", "Paris", "côte des Gardes", 2],
      ["je veux faire le polygone de Vincennes 10 fois depuis Bastille", "Bastille", "polygone de Vincennes", 10],
      ["monter la côte des Gardes 3 fois au départ de Meudon", "Meudon", "côte des Gardes", 3],
      ["50 km loop from Sèvres with 3 loops over Chaville climbs", "Sèvres", "Chaville", 3],
    ])("reads %s", (query, start, place, times) => {
      const result = parseWithRules(query, [], placeIn);
      expect(result?.complete).toBe(true);
      expect(result?.intent).toMatchObject({ start, end: null });
      expect(result?.intent.via).toEqual([{ place, kind: "point", times }]);
    });

    it("keeps each count with its own place", () => {
      const result = parseWithRules("loop from Boulogne, 3 laps of Longchamp and climb côte des Gardes twice", [], placeIn);
      expect(result?.intent.via).toMatchObject([{ place: "Longchamp", times: 3 }, { place: "côte des Gardes", times: 2 }]);
    });

    it("starts at the climb when no start is given, and says so", () => {
      const result = parseWithRules("do a route that goes 4 times through climb côte des Gardes", [], placeIn);
      expect(result?.intent).toMatchObject({ start: "côte des Gardes", via: [{ place: "côte des Gardes", times: 4 }] });
      expect(result?.intent.notes[0]).toContain("No start given");
    });

    it("doesn't pretend to understand laps of nothing", () => {
      expect(parseWithRules("3 loops of 20 km from Paris", [], placeIn)?.complete).toBe(false);
    });
  });
});
