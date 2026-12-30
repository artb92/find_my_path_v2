/**
 * Requests the app can't read in full yet: the target for smarter reading. The acceptance run counts
 * them without failing. Once every ask of one is supported, it moves to queries.ts.
 */
import type { AcceptanceCase } from "./queries";

export interface NewRequest {
  query: string;
  /** What must be read correctly with today's settings. */
  reads: NonNullable<AcceptanceCase["reads"]>;
  /** What the rider also asked for and no setting can hold yet: the app must at least warn. */
  asks?: string[];
}

export const NEW_REQUESTS: NewRequest[] = [
  // Climbs: how many, how big, how steep, where in the ride.
  { query: "60 km gravel loop from Rambouillet, avoid main roads, one big climb", reads: { start: "Rambouillet", distanceKm: 60, bike: "gravel" }, asks: ["one big climb"] },
  { query: "sortie de 100 km depuis Versailles avec 3 grosses côtes", reads: { start: "Versailles", distanceKm: 100 }, asks: ["3 big climbs"] },
  { query: "50 km loop from Sèvres avoiding climbs steeper than 8%", reads: { start: "Sèvres", distanceKm: 50 }, asks: ["no grade over 8%"] },
  { query: "boucle de 70 km depuis Chevreuse, pas de pente à plus de 10%", reads: { start: "Chevreuse", distanceKm: 70 }, asks: ["no grade over 10%"] },
  { query: "100 km loop from Paris with the climbs at the end", reads: { start: "Paris", distanceKm: 100 }, asks: ["climbs in the last part"] },
  { query: "40 km from Meudon with short steep climbs", reads: { start: "Meudon", distanceKm: 40 }, asks: ["short steep climbs"] },
  { query: "60 km loop from Saint-Rémy-lès-Chevreuse with at least 5 climbs", reads: { start: "Saint-Rémy-lès-Chevreuse", distanceKm: 60 }, asks: ["at least 5 climbs"] },

  // Limits and ranges instead of targets.
  { query: "80 km loop from Versailles, no more than 600 m of climbing", reads: { start: "Versailles", distanceKm: 80, elevationGainM: null }, asks: ["at most 600 m"] },
  { query: "at least 1000 m of climbing in under 80 km from Versailles", reads: { start: "Versailles" }, asks: ["at least 1000 m", "at most 80 km"] },
  { query: "between 60 and 80 km from Rambouillet", reads: { start: "Rambouillet" }, asks: ["60 to 80 km"] },
  { query: "entre 40 et 50 km depuis Orsay avec moins de 300 m de D+", reads: { start: "Orsay" }, asks: ["40 to 50 km", "at most 300 m"] },
  { query: "70 km maximum depuis Fontainebleau", reads: { start: "Fontainebleau" }, asks: ["at most 70 km"] },
  { query: "loop from Versailles, not too hilly, 60 km", reads: { start: "Versailles", distanceKm: 60 }, asks: ["not too hilly"] },
  { query: "2 to 3 hours from Vincennes", reads: { start: "Vincennes" }, asks: ["2 to 3 hours"] },

  // Quiet roads and traffic.
  { query: "70 km loop from Versailles on quiet roads only", reads: { start: "Versailles", distanceKm: 70 } },
  { query: "Boucle de 60 km depuis Orsay, routes tranquilles, sans repasser par les mêmes routes", reads: { start: "Orsay", distanceKm: 60, via: [] } },
  { query: "50 km from Paris using cycle paths as much as possible", reads: { start: "Paris", distanceKm: 50 }, asks: ["cycle paths"] },
  { query: "boucle de 45 km depuis Saint-Denis sur pistes cyclables", reads: { start: "Saint-Denis", distanceKm: 45 }, asks: ["cycle paths"] },
  { query: "40 km loop from Boulogne with as few traffic lights as possible", reads: { start: "Boulogne", distanceKm: 40 }, asks: ["few traffic lights"] },
  { query: "60 km from Paris, get out of the city as fast as possible", reads: { start: "Paris", distanceKm: 60 }, asks: ["leave the city quickly"] },

  // Surface.
  { query: "50 km gravel loop from Fontainebleau, mostly forest tracks", reads: { start: "Fontainebleau", distanceKm: 50, bike: "gravel" }, asks: ["mostly forest tracks"] },
  { query: "boucle de 90 km depuis Paris en évitant les pavés", reads: { start: "Paris", distanceKm: 90 }, asks: ["no cobbles"] },
  { query: "80 km loop from Meaux, smooth asphalt only", reads: { start: "Meaux", distanceKm: 80 }, asks: ["smooth asphalt"] },
  { query: "gravel depuis Rambouillet, 40 km, 70% de chemins", reads: { start: "Rambouillet", distanceKm: 40, bike: "gravel" }, asks: ["70% unpaved"] },
  { query: "50 km loop from Melun, no gravel and no mud", reads: { start: "Melun", distanceKm: 50, bike: "road" }, asks: ["paved only"] },

  // Shape: other roads back, along something, finish elsewhere.
  { query: "80 km loop from Versailles through Rambouillet and back by a different way", reads: { start: "Versailles", via: ["Rambouillet"], distanceKm: 80, outAndBack: false } },
  { query: "Boucle de 80 km depuis Versailles par Dourdan, retour par un autre chemin", reads: { start: "Versailles", via: ["Dourdan"], distanceKm: 80, outAndBack: false } },
  { query: "ride along the Seine from Paris, 50 km", reads: { start: "Paris", distanceKm: 50 }, asks: ["along the Seine"] },
  { query: "40 km loop from Vincennes along the Marne", reads: { start: "Vincennes", distanceKm: 40 }, asks: ["along the Marne"] },
  { query: "30 km le long du canal de l'Ourcq depuis Pantin", reads: { start: "Pantin", distanceKm: 30 }, asks: ["along the canal de l'Ourcq"] },
  { query: "70 km from Paris, finish at a train station", reads: { start: "Paris", distanceKm: 70, end: null }, asks: ["finish at a station"] },
  { query: "figure of eight from Versailles, 90 km, passing home halfway", reads: { start: "Versailles", distanceKm: 90 }, asks: ["figure of eight"] },
  { query: "60 km loop from Rambouillet, clockwise", reads: { start: "Rambouillet", distanceKm: 60 }, asks: ["clockwise"] },

  // Stops, views, weather.
  { query: "60 km loop from Versailles with a coffee stop in Chevreuse", reads: { start: "Versailles", distanceKm: 60, via: ["Chevreuse"] } },
  { query: "90 km depuis Paris avec un arrêt boulangerie à mi-parcours", reads: { start: "Paris", distanceKm: 90 }, asks: ["bakery halfway"] },
  { query: "scenic 50 km loop from Provins with nice views", reads: { start: "Provins", distanceKm: 50 }, asks: ["views"] },
  { query: "120 km depuis Meaux, plat, avec vent de dos au retour", reads: { start: "Meaux", distanceKm: 120, elevationGainM: 360 }, asks: ["tailwind home"] },
  { query: "60 km loop from Pontoise with water fountains on the way", reads: { start: "Pontoise", distanceKm: 60 }, asks: ["water on the way"] },

  // Everyday wording.
  { query: "Saturday ride with friends, start Versailles, 70k, nothing crazy", reads: { start: "Versailles", distanceKm: 70 }, asks: ["easy ride"] },
  { query: "fais-moi un tour sympa de 55 km au départ d'Étampes, je débute", reads: { start: "Étampes", distanceKm: 55 }, asks: ["beginner friendly"] },
];
