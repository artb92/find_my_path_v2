import { parentPort, workerData } from "node:worker_threads";
import { DomainError } from "../../lib/errors";
import type { RoadNetwork } from "./roads.file";
import type { Answer, Job } from "./roads.pool";
import { createRoadRouter } from "./roads.router";

/** One thread of the pool: its own search memory, on the road network all of them share. */
const router = createRoadRouter(workerData as RoadNetwork);

parentPort!.on("message", (job: Job) => {
  const answer = (): Answer => {
    try {
      return { tracks: job.kind === "route" ? [router.route(job.points, job.bike, job.avoid)] : router.loops(job.request, job.avoid, job.part) };
    } catch (err) {
      if (err instanceof DomainError) return { error: { code: err.code, message: err.message } };
      throw err;
    }
  };
  parentPort!.postMessage(answer());
});
