import { readFile } from "node:fs/promises";
import type { LatLon } from "@find-my-path/shared";
import { PlaceFileSchema, type GeocodedPlace, type KnownPlace } from "./geocoding.schema";

/** Words that don't tell places apart: "the cycling ring of Longchamp" is "ring Longchamp". */
const IGNORED = new Set(
  "le la les l de du des d a au aux en sur the of in at on cyclable cycliste cycling bike velo piste domaniale departementale regionale".split(" "),
);
/** English and French words for the same thing, so either finds the French name. */
const SYNONYMS: Record<string, string> = {
  castle: "chateau",
  palace: "chateau",
  climb: "cote",
  forest: "foret",
  hill: "cote",
  lake: "lac",
  montee: "cote",
  park: "parc",
  pond: "etang",
  ring: "anneau",
  st: "saint",
  ste: "sainte",
  station: "gare",
  tower: "tour",
  valley: "vallee",
  velodrom: "velodrome",
  wood: "bois",
};
/** What people leave out: "Vaux-le-Vicomte" for its castle, "Louvre" for the museum. */
const OFTEN_LEFT_OUT = new Set("abbaye basilique cathedrale chateau domaine musee parc stade".split(" "));
const MAX_MENTION_WORDS = 8;
/** Shorter names are too easily one letter away from another. */
const MIN_FUZZY_LENGTH = 8;

const plain = (word: string) => word.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/œ/g, "oe");

/** What's left of a name once spelling and small words don't count. */
function wordsOf(name: string): string[] {
  const words = (plain(name).match(/[\p{L}\p{N}]+/gu) ?? [])
    .filter((w) => !IGNORED.has(w))
    .map((w) => (w.length > 3 ? w.replace(/s$/, "") : w))
    .map((w) => SYNONYMS[w] ?? w);
  return [...new Set(words)];
}

/** The same, when word order doesn't count either: "Longchamp ring" is "anneau Longchamp". */
const keyOf = (name: string) => wordsOf(name).sort().join(" ");

/** True when one typed, missing or extra letter separates the two. */
function oneLetterApart(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const restA = a.slice(i);
  const restB = b.slice(i);
  return restA.slice(1) === restB.slice(1) || restA.slice(1) === restB || restA === restB.slice(1);
}

function toGeocoded(p: KnownPlace): GeocodedPlace {
  return { lat: p.lat, lon: p.lon, name: p.name, kind: p.kind, score: 1, extent: p.bbox, path: p.path?.map(([lon, lat]) => ({ lat, lon })) };
}

/** Named places held in memory: cycling rings, climbs, parks, castles, stations. */
export function createPlaceIndex({ places, towns }: { places: KnownPlace[]; towns: string[] }) {
  const townKeys = new Set(towns.map(keyOf));
  const byKey = new Map<string, KnownPlace[]>();
  const byShortKey = new Map<string, KnownPlace[]>();
  const add = (index: typeof byKey, key: string, place: KnownPlace) => key && (place.rank === 2 || !townKeys.has(key)) && index.set(key, [...(index.get(key) ?? []), place]);
  for (const place of places) {
    for (const key of new Set([place.name, ...place.aliases].map(keyOf))) {
      add(byKey, key, place);
    }
    const [first, ...rest] = wordsOf(place.name);
    if (place.rank > 0 && OFTEN_LEFT_OUT.has(first!)) add(byShortKey, rest.sort().join(" "), place);
  }

  /** The name as written first ("forêt de Fontainebleau", not the station Fontainebleau-Forêt), then the best known, then the closest to the ride. */
  function best(found: KnownPlace[], text: string, near?: LatLon): GeocodedPlace | null {
    const asked = wordsOf(text).join(" ");
    const asWritten = (p: KnownPlace) => Number([p.name, ...p.aliases].some((n) => wordsOf(n).join(" ") === asked));
    const distance2 = (p: KnownPlace) => (near ? ((p.lon - near.lon) * 0.66) ** 2 + (p.lat - near.lat) ** 2 : 0);
    const [first] = [...found].sort((a, b) => asWritten(b) - asWritten(a) || b.rank - a.rank || distance2(a) - distance2(b));
    return first ? toGeocoded(first) : null;
  }

  return {
    size: places.length,

    find: (text: string, near?: LatLon) => best(byKey.get(keyOf(text)) ?? [], text, near),

    /** For names one letter off or cut short: only well-known places, and only once it's not a town. */
    findLoosely(text: string, near?: LatLon): GeocodedPlace | null {
      const key = keyOf(text);
      // "Saint-Maur" is short for the town, not for its abbey.
      const short = key.startsWith("saint") ? undefined : byShortKey.get(key);
      if (short) return best(short, text, near);
      if (key.length < MIN_FUZZY_LENGTH) return null;
      const found = [...byKey].filter(([k]) => oneLetterApart(k, key)).flatMap(([, p]) => p);
      return best(found.filter((p) => p.rank > 0), text, near);
    },

    /** The first known place named in a sentence, as written there, or null. Longer names win: "côte des Gardes", not "Gardes". */
    mentionIn(text: string): string | null {
      const words = [...text.matchAll(/[\p{L}\p{N}]+/gu)];
      for (let from = 0; from < words.length; from++) {
        if (IGNORED.has(plain(words[from]![0]))) continue;
        for (let to = Math.min(words.length, from + MAX_MENTION_WORDS); to > from; to--) {
          const last = words[to - 1]!;
          if (IGNORED.has(plain(last[0]))) continue;
          const phrase = text.slice(words[from]!.index, last.index + last[0].length);
          const key = keyOf(phrase);
          // One ordinary word is often the name of a station or a park too.
          if (byKey.get(key)?.some((p) => p.rank === 2 || (p.rank === 1 && key.includes(" ")))) return phrase;
        }
      }
      return null;
    },
  };
}

export type PlaceIndex = ReturnType<typeof createPlaceIndex>;

/** Reads the file tools/places builds; without it, every place is looked up online. */
export async function loadPlaceIndex(path: string): Promise<PlaceIndex> {
  const text = await readFile(path, "utf8").catch((err: NodeJS.ErrnoException) => {
    if (err.code === "ENOENT") return null;
    throw err;
  });
  return createPlaceIndex(text === null ? { places: [], towns: [] } : PlaceFileSchema.parse(JSON.parse(text)));
}
