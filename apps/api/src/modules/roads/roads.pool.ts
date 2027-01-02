import { availableParallelism } from "node:os";
import { Worker } from "node:worker_threads";
import type { Bike, ErrorCode, LatLon } from "@find-my-path/shared";
import { DomainError } from "../../lib/errors";
import type { LoopRequest, NoGoZone, RoutedTrack, RoutingAdapter } from "../routing";
import { loadRoadNetwork, type RoadNetwork } from "./roads.file";
import { LOOP_PARTS } from "./roads.router";

export type Job =
  | { kind: "route"; points: LatLon[]; bike: Bike; avoid: NoGoZone[] }
  | { kind: "loops"; request: LoopRequest; avoid: NoGoZone[]; part: number };
export type Answer = { tracks: RoutedTrack[] } | { error: { code: ErrorCode; message: string } };

const CREDIT = "Roads © OpenStreetMap contributors. Elevation: IGN RGE ALTI";
/** Searches run at once: one processor is left for the rest of the app, and each thread takes about 150 MB. */
const THREADS = Math.min(4, Math.max(1, availableParallelism() - 1));
/** The build puts the worker next to the server; in development both are read as they're written. */
const WORKER_FILE = new URL(import.meta.url.endsWith(".ts") ? "./roads.worker.ts" : "./roads.worker.js", import.meta.url);

interface Waiting {
  job: Job;
  signal?: AbortSignal;
  resolve(tracks: RoutedTrack[]): void;
  reject(reason: unknown): void;
}

/** Runs searches on several threads, so one rider's long loop doesn't hold up the others. */
function createPool(net: RoadNetwork) {
  const queue: Waiting[] = [];
  const idle: Worker[] = [];

  function next() {
    while (idle.length && queue.length) {
      const waiting = queue.shift()!;
      if (waiting.signal?.aborted) waiting.reject(waiting.signal.reason);
      else run(idle.pop()!, waiting);
    }
  }

  function run(worker: Worker, { job, resolve, reject }: Waiting) {
    const done = () => {
      worker.off("message", onAnswer);
      worker.off("error", onCrash);
    };
    const onAnswer = (answer: Answer) => {
      done();
      if ("error" in answer) reject(new DomainError(answer.error.code, answer.error.message));
      else resolve(answer.tracks);
      idle.push(worker);
      next();
    };
    // A crashed thread is gone: the request fails, and a new thread takes its place.
    const onCrash = (err: Error) => {
      done();
      reject(err);
      start();
    };
    worker.on("message", onAnswer);
    worker.on("error", onCrash);
    worker.postMessage(job);
  }

  function start() {
    const worker = new Worker(WORKER_FILE, { workerData: net });
    worker.unref();
    idle.push(worker);
    next();
  }
  for (let i = 0; i < THREADS; i++) start();

  return (job: Job, signal?: AbortSignal) =>
    new Promise<RoutedTrack[]>((resolve, reject) => {
      // The thread finishes what it started, but the rider who left isn't kept waiting for it.
      signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
      queue.push({ job, signal, resolve, reject });
      next();
    });
}

/**
 * The router for a file tools/roads builds. Without the file the app still starts: route requests say
 * what's missing, and the first one after the file is built loads it.
 */
export async function openRoadRouter(path: string): Promise<RoutingAdapter> {
  let pool: Promise<ReturnType<typeof createPool>> | null = null;
  const open = () =>
    (pool ??= loadRoadNetwork(path)
      .then(createPool)
      .catch((err: NodeJS.ErrnoException) => {
        pool = null;
        if (err.code !== "ENOENT") throw err;
        console.warn(`No road map file at ${path}. Build it with: docker compose run --rm roads`);
        throw new DomainError("upstream_unavailable", "The road map file is missing. Build it with: docker compose run --rm roads");
      }));
  await open().catch((err) => {
    if (!(err instanceof DomainError)) throw err;
  });
  return {
    credit: CREDIT,
    async route(points, bike, { avoid = [], signal } = {}) {
      const run = await open();
      const [track] = await run({ kind: "route", points, bike, avoid }, signal);
      return track!;
    },
    async loops(request, { avoid = [], signal } = {}) {
      const run = await open();
      const parts = Array.from({ length: LOOP_PARTS }, (_, part) => run({ kind: "loops", request, avoid, part }, signal));
      return (await Promise.all(parts)).flat();
    },
  };
}
