import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadRoadNetwork, openRoadRouter } from "./index";
import { ROAD_ARRAYS } from "./roads.schema";

const SIZES = { u1: 1, u2: 2, u4: 4, i2: 2, i4: 4, f4: 4 };

/** The layout tools/roads writes, with every array holding [1, 2, 3]. */
function fileBytes(names = Object.keys(ROAD_ARRAYS) as (keyof typeof ROAD_ARRAYS)[]) {
  const arrays = names.map((name, i) => ({ name, type: ROAD_ARRAYS[name], offset: 16 * i, length: 3 }));
  const json = JSON.stringify({ version: 1, bbox: [1, 48, 3, 49], sourceDate: "2026-12-17", classes: ["primary"], surfaces: ["paved"], arrays });
  const header = json.padEnd(Math.ceil((12 + json.length) / 8) * 8 - 12);
  const data = Buffer.alloc(16 * names.length);
  for (const { type, offset } of arrays) {
    for (const [i, value] of [1, 2, 3].entries()) {
      const at = offset + i * SIZES[type];
      if (type === "f4") data.writeFloatLE(value, at);
      else data.writeUIntLE(value, at, SIZES[type]);
    }
  }
  const size = Buffer.alloc(4);
  size.writeUInt32LE(header.length);
  return Buffer.concat([Buffer.from("FMPROADS"), size, Buffer.from(header), data]);
}

describe("loadRoadNetwork", () => {
  let folder: string;
  beforeAll(async () => void (folder = await mkdtemp(join(tmpdir(), "roads-"))));
  afterAll(() => rm(folder, { recursive: true }));
  const load = async (bytes: Buffer) => {
    const path = join(folder, "roads.bin");
    await writeFile(path, bytes);
    return loadRoadNetwork(path);
  };

  it("reads the header and every array", async () => {
    const roads = await load(fileBytes());
    expect(roads.classes).toEqual(["primary"]);
    for (const name of Object.keys(ROAD_ARRAYS) as (keyof typeof ROAD_ARRAYS)[]) expect([...roads[name]], name).toEqual([1, 2, 3]);
  });

  it("starts without the file and says how to build it", async () => {
    const router = await openRoadRouter(join(folder, "missing.bin"));
    await expect(router.route([], "road")).rejects.toMatchObject({ code: "upstream_unavailable", message: expect.stringContaining("docker compose run --rm roads") });
  });

  it("refuses a file that isn't a road network, or misses an array", async () => {
    await expect(load(Buffer.from("<html>not found</html>"))).rejects.toThrow("not a road network");
    await expect(load(fileBytes(["nodeLon"]))).rejects.toThrow("nodeLat");
  });
});
