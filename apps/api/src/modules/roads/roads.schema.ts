import { z } from "zod";

const ARRAY_TYPES = { u1: Uint8Array, u2: Uint16Array, u4: Uint32Array, i2: Int16Array, i4: Int32Array, f4: Float32Array } as const;

/** Every array of the file, with the type tools/roads writes it in. */
export const ROAD_ARRAYS = {
  /** Junctions, in millionths of a degree. */
  nodeLon: "i4",
  nodeLat: "i4",
  /** 1: traffic lights. */
  nodeFlags: "u1",
  edgeFrom: "u4",
  edgeTo: "u4",
  edgeLengthM: "f4",
  /** Climbing and descent from `edgeFrom` to `edgeTo`, in tenths of a metre, without slopes under 1%. */
  edgeUpDm: "u2",
  edgeDownDm: "u2",
  /** Index in the header's `classes`. */
  edgeClass: "u1",
  /** Index in the header's `surfaces`. */
  edgeSurface: "u1",
  /** km/h, 0 when unknown. */
  edgeSpeedLimit: "u1",
  /** 1: rideable forwards, 2: backwards, 4: cycle lane, 8: on a cycle route. */
  edgeFlags: "u1",
  /** Edge i is drawn by points edgePoints[i] to edgePoints[i + 1], both ends included. */
  edgePoints: "u4",
  pointLon: "i4",
  pointLat: "i4",
  pointEleDm: "i2",
  /** Four values per turn restriction: edge, junction, edge, and 1 when it's the only turn allowed there. */
  turns: "u4",
} as const satisfies Record<string, keyof typeof ARRAY_TYPES>;

export type RoadArrays = { readonly [K in keyof typeof ROAD_ARRAYS]: InstanceType<(typeof ARRAY_TYPES)[(typeof ROAD_ARRAYS)[K]]> };

export const RoadHeaderSchema = z.object({
  version: z.literal(1),
  bbox: z.tuple([z.number(), z.number(), z.number(), z.number()]),
  /** When the OpenStreetMap data was extracted. */
  sourceDate: z.string(),
  classes: z.array(z.string()),
  surfaces: z.array(z.string()),
  arrays: z.array(z.object({ name: z.string(), type: z.string(), offset: z.number().int().multipleOf(8), length: z.number().int() })),
});

export const viewOf = (type: keyof typeof ARRAY_TYPES, buffer: ArrayBufferLike, offset: number, length: number) =>
  new (ARRAY_TYPES[type] as new (buffer: ArrayBufferLike, offset: number, length: number) => InstanceType<(typeof ARRAY_TYPES)[typeof type]>)(buffer, offset, length);
