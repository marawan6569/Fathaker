/**
 * Every analytics event the application can send, with every value it can carry.
 *
 * A value is one of a fixed list, a whole number up to a limit, or the number of a station, surah or ayah.
 * There is no kind for free text, so a search query, the text of a verse or an error message has no way in.
 * `docs/v2/phase6e2-unified-analytics.md` describes each event, and a test keeps the two in step.
 */
import { SEARCH_TERM_NAMES } from "./search-terms.ts";

type Spec =
  | { kind: "choice"; values: readonly string[] }
  | { kind: "number"; max: number }
  /** Sent with its prefix, as `station_30` or `surah_002`: GA4 would add plain numbers up. */
  | { kind: "label"; prefix: string; min: number; max: number; digits: number };

const choice = <const V extends readonly string[]>(...values: V) => ({ kind: "choice", values }) as const;
const number = (max: number) => ({ kind: "number", max }) as const;
const label = (prefix: string, min: number, max: number, digits = 1) => ({ kind: "label", prefix, min, max, digits }) as const;
const station = label("station", 0, 2 ** 31);
const surah = label("surah", 1, 114, 3);
/** Within its surah. Apart from the surah, so that neither has more values than GA4 reports well. */
const ayah = label("ayah", 1, 286, 3);

/** The pages, by a fixed name. An address may hold a query, a verse or a page number, and is never sent. */
export const ROUTES = {
  "/": "/",
  "/radio": "/radio/",
  "/radio/[slug]": "/radio/station/",
  "/verses/mushaf": "/verses/mushaf/",
  "/verses/search": "/verses/search/",
  "/verses/mutashabihat": "/verses/mutashabihat/",
  "/المكتبة": "/library/",
  "/المصادر": "/sources/",
} as const;
export type RouteLabel = (typeof ROUTES)[keyof typeof ROUTES] | "/other/";
export const routeLabel = (routeId: string | null | undefined): RouteLabel =>
  Object.hasOwn(ROUTES, routeId ?? "") ? ROUTES[routeId as keyof typeof ROUTES] : "/other/";

const change = choice("added", "removed");
const readingMode = choice("printed", "flexible");

export const EVENTS = {
  page_view: {
    route: choice(...(Object.values(ROUTES) as [RouteLabel, ...RouteLabel[]]), "/other/"),
    app_mode: choice("browser", "installed", "android"),
  },
  app_ready: {
    startup_time: choice("under_1s", "1_3s", "3_10s", "over_10s"),
    network: choice("online", "offline"),
  },
  /** How it is now. Not that anything was installed. */
  library_status: { library: choice("ready", "not_ready") },
  pwa_install: {},
  connection_restored: { offline_time: choice("under_1m", "1_10m", "10_60m", "over_60m") },

  radio_open: { station_id: station },
  radio_favorite: { station_id: station, change },
  radio_request: { station_id: station },
  radio_play: { station_id: station, wait_time: choice("under_1s", "1_3s", "3_10s", "over_10s") },
  radio_resume: { station_id: station },
  radio_error: { station_id: station, error_type: choice("offline", "missing", "source", "interrupted") },
  radio_listen: {
    station_id: station,
    listen_seconds: number(3600),
    background_seconds: number(3600),
    listen_end: choice("paused", "switched", "stopped", "ended", "error", "interval", "page_closed"),
  },

  mushaf_open: { reading_mode: readingMode },
  /** Chosen in the list of surahs. A page that shows several, or a turned page, opens none. */
  surah_open: { surah_id: surah },
  mushaf_mode: { reading_mode: readingMode },
  mushaf_immersive: { immersive: choice("entered", "exited") },
  mushaf_reading: {
    reading_seconds: number(3600),
    page_turns: choice("0", "1", "2_5", "6_20", "over_20"),
    reading_mode: readingMode,
  },

  quran_search: {
    match_mode: choice("contains", "prefix", "suffix", "exact"),
    match_style: choice("default", "imlaei", "strict_no_tashkeel", "broad_hamza"),
    search_scope: choice("text", "filters", "text_and_filters"),
    results: choice("1", "2_10", "11_50", "51_200", "over_200"),
    quran_term: choice(...SEARCH_TERM_NAMES, "unlisted", "no_text"),
  },
  quran_search_empty: {
    match_mode: choice("contains", "prefix", "suffix", "exact"),
    query_length: choice("0", "1_5", "6_15", "16_40", "over_40"),
  },
  search_result_open: { surah_id: surah, ayah_number: ayah, selection: choice("first", "further") },
  mutashabihat_open: { open_source: choice("search", "mushaf"), surah_id: surah },

  bookmark: { change },
  ayah_favorite: { change },

  library_install: {
    install_kind: choice("first", "update"),
    install_result: choice("started", "completed", "network", "storage", "verification", "incompatible"),
  },
  library_action: {
    library_action: choice("pause", "resume", "verify", "rollback", "apply_update"),
    action_result: choice("done", "failed"),
  },
} as const satisfies Record<string, Record<string, Spec>>;

export type EventName = keyof typeof EVENTS;
type Value<S> = S extends { kind: "choice"; values: readonly (infer V)[] } ? V : number;
export type EventParams<N extends EventName> = { [K in keyof (typeof EVENTS)[N]]: Value<(typeof EVENTS)[N][K]> };
export type WireParams = Record<string, string | number>;

/** What is sent for an event, or null unless it is exactly as the catalog says. */
export function wireParams(name: string, params: Record<string, unknown>): WireParams | null {
  if (!Object.hasOwn(EVENTS, name)) return null;
  const specs: Record<string, Spec> = EVENTS[name as EventName];
  if (Object.keys(params).some((key) => !Object.hasOwn(specs, key))) return null;
  const out: WireParams = {};
  for (const [key, spec] of Object.entries(specs)) {
    const value = params[key];
    if (spec.kind === "choice") {
      if (typeof value !== "string" || !spec.values.includes(value)) return null;
      out[key] = value;
    } else {
      const min = spec.kind === "label" ? spec.min : 0;
      if (!Number.isInteger(value) || (value as number) < min || (value as number) > spec.max) return null;
      out[key] = spec.kind === "label" ? `${spec.prefix}_${String(value).padStart(spec.digits, "0")}` : (value as number);
    }
  }
  return out;
}

/** The name of the first step that the value stays under, or the last name. */
const step = <const N extends string>(value: number, limits: number[], names: readonly [N, ...N[]]): N => {
  const index = limits.findIndex((limit) => value < limit);
  return names[index < 0 ? names.length - 1 : index]!;
};
export const waitBucket = (ms: number) =>
  step(ms, [1_000, 3_000, 10_000], ["under_1s", "1_3s", "3_10s", "over_10s"]);
export const offlineBucket = (ms: number) =>
  step(ms, [60_000, 600_000, 3_600_000], ["under_1m", "1_10m", "10_60m", "over_60m"]);
export const turnsBucket = (n: number) => step(n, [1, 2, 6, 21], ["0", "1", "2_5", "6_20", "over_20"]);
export const resultsBucket = (n: number) =>
  step(n, [2, 11, 51, 201], ["1", "2_10", "11_50", "51_200", "over_200"]);
export const lengthBucket = (n: number) => step(n, [1, 6, 16, 41], ["0", "1_5", "6_15", "16_40", "over_40"]);
