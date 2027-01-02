import { open } from "node:fs/promises";
import type { z } from "zod";
import { ROAD_ARRAYS, RoadHeaderSchema, viewOf, type RoadArrays } from "./roads.schema";

const MAGIC = "FMPROADS";
const PREFIX_BYTES = MAGIC.length + 4;

export type RoadNetwork = RoadArrays & Omit<z.infer<typeof RoadHeaderSchema>, "version" | "arrays">;

/** Loads the file tools/roads builds. The arrays are views on one buffer, so nothing is copied or parsed, and threads share it. */
export async function loadRoadNetwork(path: string): Promise<RoadNetwork> {
  const file = await open(path);
  try {
    const { size } = await file.stat();
    const buffer = new SharedArrayBuffer(size);
    const bytes = Buffer.from(buffer);
    for (let at = 0; at < size; ) {
      const { bytesRead } = await file.read(bytes, at, size - at, at);
      if (bytesRead === 0) break;
      at += bytesRead;
    }
    if (size < PREFIX_BYTES || bytes.toString("latin1", 0, MAGIC.length) !== MAGIC) throw new Error(`${path} is not a road network file.`);
    const start = PREFIX_BYTES + bytes.readUInt32LE(MAGIC.length);
    const { arrays, bbox, sourceDate, classes, surfaces } = RoadHeaderSchema.parse(JSON.parse(bytes.toString("utf8", PREFIX_BYTES, start)));
    const views = Object.entries(ROAD_ARRAYS).map(([name, type]) => {
      const listed = arrays.find((a) => a.name === name);
      if (listed?.type !== type) throw new Error(`${path} has no ${type} array named ${name}. Rebuild it with tools/roads.`);
      return [name, viewOf(type, buffer, start + listed.offset, listed.length)];
    });
    return { bbox, sourceDate, classes, surfaces, ...(Object.fromEntries(views) as RoadArrays) };
  } finally {
    await file.close();
  }
}
