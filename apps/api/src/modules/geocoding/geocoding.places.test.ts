import { describe, expect, it } from "vitest";
import { createFakeGeocoder } from "./geocoding.adapter";
import { createPlaceIndex } from "./geocoding.places";
import type { KnownPlace } from "./geocoding.schema";
import { createGeocodingService } from "./geocoding.service";

const known = (name: string, over: Partial<KnownPlace> = {}): KnownPlace => ({ name, aliases: [], lat: 48.8, lon: 2.2, kind: "poi", rank: 1, ...over });
const index = createPlaceIndex({
  towns: ["Bois-d'Arcy", "Meudon"],
  places: [
    known("Anneau de Longchamp", { rank: 2, aliases: ["Longchamp"], path: [[2.236, 48.851], [2.229, 48.856], [2.236, 48.851]] }),
    known("Côte des 17 Tournants", { rank: 2, aliases: ["17 Tournants"] }),
    known("Tour Eiffel", { aliases: ["Eiffel Tower"] }),
    known("Stade Roland-Garros"),
    known("Château de Meudon"),
    known("Le Bois de l'Arcy"),
    known("Fontainebleau-Forêt", { aliases: ["Gare de Fontainebleau-Forêt"] }),
    known("Forêt domaniale de Fontainebleau", { rank: 0 }),
    known("Côte de Bellevue", { rank: 0, lat: 49.14, lon: 2.48 }),
    known("Côte de Bellevue", { rank: 0, lat: 48.82, lon: 2.23 }),
  ],
});

describe("known places", () => {
  it.each([
    ["anneau de longchamp", "Anneau de Longchamp"],
    ["the Longchamp cycling ring", "Anneau de Longchamp"],
    ["Eiffel tower", "Tour Eiffel"],
    ["les 17 tournants climb", "Côte des 17 Tournants"],
    ["forêt de Fontainebleau", "Forêt domaniale de Fontainebleau"],
  ])("finds %s", (text, name) => {
    expect(index.find(text)?.name).toBe(name);
  });

  it("gives the way round a ring", () => {
    expect(index.find("Longchamp")?.path).toHaveLength(3);
  });

  it("leaves town names to the address search", () => {
    expect(index.find("Bois-d'Arcy")).toBeNull();
    expect(index.findLoosely("Meudon")).toBeNull();
  });

  it("picks the closest of two places with the same name", () => {
    expect(index.find("côte de Bellevue", { lat: 48.85, lon: 2.35 })?.lat).toBe(48.82);
  });

  it("accepts a typo or a name cut short", () => {
    expect(index.findLoosely("anneau de lonchamp")?.name).toBe("Anneau de Longchamp");
    expect(index.findLoosely("Roland Garros")?.name).toBe("Stade Roland-Garros");
  });

  it("spots a known place in a sentence, not ordinary words", () => {
    expect(index.mentionIn("and up the 17 tournants please")).toBe("17 tournants");
    expect(index.mentionIn("with a nice view")).toBeNull();
  });

  it("is asked before the online services, which take places for streets", async () => {
    const street = { name: "Rue Longchamp", lat: 48.9, lon: 2.3, kind: "street" as const, score: 0.9 };
    const service = createGeocodingService({
      ban: createFakeGeocoder({ longchamp: street }),
      photon: createFakeGeocoder({}),
      places: index,
      serviceArea: { bbox: [1.44, 48.12, 3.56, 49.24], name: "Île-de-France" },
    });
    expect((await service.resolve("Longchamp")).name).toBe("Anneau de Longchamp");
    expect((await service.resolve("rue de Longchamp")).name).toBe("Rue Longchamp");
  });
});
