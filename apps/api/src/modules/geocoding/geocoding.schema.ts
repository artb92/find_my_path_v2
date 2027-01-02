import type { LatLon } from "@find-my-path/shared";
import { z } from "zod";

export type PlaceKind = "address" | "street" | "town" | "area" | "poi";

export interface GeocodedPlace {
  lat: number;
  lon: number;
  name: string;
  kind: PlaceKind;
  /** 0..1, provider confidence where available. */
  score: number;
  /** How far the place spreads (a town's outline), when the provider knows. */
  extent?: Bbox;
  /** How the place is ridden, when that's known: a climb from bottom to top, a ring all the way round. */
  path?: LatLon[];
}

/** [minLon, minLat, maxLon, maxLat] */
export type Bbox = [number, number, number, number];

/** A place from the file tools/places builds; `path` is in riding order, as [lon, lat]. */
const KnownPlaceSchema = z.object({
  name: z.string(),
  aliases: z.array(z.string()).default([]),
  lon: z.number(),
  lat: z.number(),
  kind: z.enum(["area", "poi"]),
  /** 2: cycling places kept by hand. 1: known to Wikidata. 0: anything else on OpenStreetMap. */
  rank: z.number().int(),
  bbox: z.tuple([z.number(), z.number(), z.number(), z.number()]).optional(),
  path: z.array(z.tuple([z.number(), z.number()])).min(2).optional(),
});
export type KnownPlace = z.infer<typeof KnownPlaceSchema>;

export const PlaceFileSchema = z.object({
  /** Names that always mean the town, not the station or wood called the same. */
  towns: z.array(z.string()),
  places: z.array(KnownPlaceSchema),
});

const PointGeometry = z.object({ type: z.literal("Point"), coordinates: z.tuple([z.number(), z.number()]) });

export const BanResponseSchema = z.object({
  features: z.array(
    z.object({
      geometry: PointGeometry,
      properties: z.object({
        label: z.string(),
        score: z.number(),
        type: z.string(),
        context: z.string().optional(),
      }),
    }),
  ),
});

export const PhotonResponseSchema = z.object({
  features: z.array(
    z.object({
      geometry: PointGeometry,
      properties: z.object({
        name: z.string().optional(),
        type: z.string().optional(),
        osm_key: z.string().optional(),
        osm_value: z.string().optional(),
        street: z.string().optional(),
        housenumber: z.string().optional(),
        city: z.string().optional(),
        county: z.string().optional(),
        extent: z.tuple([z.number(), z.number(), z.number(), z.number()]).optional(),
      }),
    }),
  ),
});
