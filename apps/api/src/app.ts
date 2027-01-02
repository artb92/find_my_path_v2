import { Hono } from "hono";
import type { Config } from "./config";
import { errorResponse } from "./lib/http-errors";
import { loadClimbIndex, type ClimbIndex } from "./modules/climbs";
import { createBanGeocoder, createGeocodingService, createPhotonGeocoder, loadPlaceIndex, type PlaceIndex } from "./modules/geocoding";
import {
  createClaudeIntentAdapter,
  createIntentService,
  createOllamaIntentAdapter,
  intentRoutes,
  type IntentLlmAdapter,
} from "./modules/intent";
import { createPlannerService, plannerRoutes } from "./modules/planner";
import { openRoadRouter } from "./modules/roads";
import { createBrouterAdapter, type RoutingAdapter } from "./modules/routing";

interface AppDeps {
  llm: IntentLlmAdapter | null;
  routing: RoutingAdapter;
  geocoding: ReturnType<typeof createGeocodingService>;
  climbs?: ClimbIndex;
  places?: PlaceIndex;
}

export function createApp({ llm, routing, geocoding, climbs, places }: AppDeps) {
  const app = new Hono();
  app.get("/health", (c) => c.json({ ok: true }));
  app.route("/", intentRoutes(createIntentService({ llm, placeIn: places?.mentionIn })));
  app.route("/", plannerRoutes(createPlannerService({ geocoding, routing, climbs })));
  app.onError(errorResponse);
  return app;
}

export async function createAppFromConfig(config: Config) {
  const climbs = await loadClimbIndex(config.CLIMBS_FILE);
  if (climbs.size === 0) console.warn(`No climbs in ${config.CLIMBS_FILE}: hilly loops won't target known climbs.`);
  const places = await loadPlaceIndex(config.PLACES_FILE);
  if (places.size === 0) console.warn(`No places in ${config.PLACES_FILE}: cycling places will only be looked up online.`);
  return createApp({
    climbs,
    places,
    llm: intentAdapter(config),
    routing: config.ROUTING_ENGINE === "memory" ? await openRoadRouter(config.ROADS_FILE) : createBrouterAdapter(config.BROUTER_URL),
    geocoding: createGeocodingService({
      ban: createBanGeocoder(config.GEOCODER_BAN_URL),
      photon: createPhotonGeocoder(config.GEOCODER_PHOTON_URL),
      places,
      serviceArea: { bbox: config.SERVICE_AREA_BBOX, name: config.SERVICE_AREA_NAME },
    }),
  });
}

function intentAdapter(config: Config): IntentLlmAdapter | null {
  const serviceAreaName = config.SERVICE_AREA_NAME;
  if (config.INTENT_PROVIDER === "ollama") {
    return createOllamaIntentAdapter({ baseUrl: config.OLLAMA_URL, model: config.OLLAMA_MODEL, serviceAreaName });
  }
  return config.ANTHROPIC_API_KEY
    ? createClaudeIntentAdapter({ apiKey: config.ANTHROPIC_API_KEY, model: config.INTENT_MODEL, serviceAreaName })
    : null;
}
