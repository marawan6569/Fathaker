/**
 * Every analytics event the application can send, with every value it can carry.
 *
 * A value is one of a fixed list, a whole number up to a limit, or the number of a station, surah or ayah.
 * Only `search_term` is text. `search-term.ts` decides whether it may be sent, and `isPlainTerm` below is
 * checked again here and in the Android app. `docs/v2/phase6e2-unified-analytics.md` describes each event,
 * `AnalyticsCatalog.java` holds the same list for Android, and a test keeps the three in step.
 */
type Spec =
  | { kind: "choice"; values: readonly string[] }
  | { kind: "number"; max: number }
  /** Sent with its prefix, as `station_30` or `surah_002`: GA4 would add plain numbers up. */
  | { kind: "label"; prefix: string; min: number; max: number; digits: number }
  /** May be missing. */
  | { kind: "term" };

const choice = <const V extends readonly string[]>(...values: V) => ({ kind: "choice", values }) as const;
const number = (max: number) => ({ kind: "number", max }) as const;
const label = (prefix: string, min: number, max: number, digits = 1) => ({ kind: "label", prefix, min, max, digits }) as const;
const station = label("station", 0, 2 ** 31 - 1);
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
  "/الخصوصية": "/privacy/",
} as const;
export type RouteLabel = (typeof ROUTES)[keyof typeof ROUTES] | "/other/";
export const routeLabel = (routeId: string | null | undefined): RouteLabel =>
  Object.hasOwn(ROUTES, routeId ?? "") ? ROUTES[routeId as keyof typeof ROUTES] : "/other/";

/** Sent with every event: the page it happened on, and where the app runs. */
export const CONTEXT = {
  /** `/background/` is the radio of the Android app after its page is gone. */
  route: choice(...(Object.values(ROUTES) as [RouteLabel, ...RouteLabel[]]), "/other/", "/background/"),
  app_mode: choice("browser", "installed", "android"),
} as const;
export interface EventContext {
  route: RouteLabel;
  app_mode: (typeof CONTEXT)["app_mode"]["values"][number];
}

const change = choice("added", "removed");
const readingMode = choice("printed", "flexible");

export const EVENTS = {
  page_view: {},
  app_ready: {
    startup_time: choice("under_1s", "1_3s", "3_10s", "over_10s"),
    network: choice("online", "offline"),
  },
  /** How it is now. Not that anything was installed. */
  library_status: { library: choice("ready", "not_ready", "unknown") },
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
    reading_seconds: number(14_400),
    page_turns: choice("0", "1", "2_5", "6_20", "over_20"),
    reading_mode: readingMode,
  },

  /** One completed search, whether it found something or not. Name and `search_term` are GA4's own. */
  search: {
    search_term: { kind: "term" },
    term_status: choice("sent", "withheld", "too_long", "no_text"),
    results: choice("0", "1", "2_10", "11_50", "51_200", "over_200"),
    match_mode: choice("contains", "prefix", "suffix", "exact"),
    match_style: choice("default", "imlaei", "strict_no_tashkeel", "broad_hamza"),
    search_scope: choice("text", "filters", "text_and_filters"),
    search_step: choice("first", "new_text", "new_options", "repeated"),
  },
  search_result_open: { surah_id: surah, ayah_number: ayah, selection: choice("first", "further", "uncounted") },
  mutashabihat_open: { open_source: choice("search", "mushaf"), surah_id: surah },

  bookmark: { change },
  ayah_favorite: { change },

  library_install: {
    install_kind: choice("first", "update"),
    install_result: choice("started", "completed", "network", "storage", "verification", "incompatible"),
  },
  library_action: {
    library_action: choice("pause", "resume", "check_update", "verify", "rollback", "apply_update"),
    action_result: choice("done", "failed"),
  },
} as const satisfies Record<string, Record<string, Spec>>;

export type EventName = keyof typeof EVENTS;
type Value<S> = S extends { kind: "choice"; values: readonly (infer V)[] } ? V : S extends { kind: "term" } ? string : number;
type Params<S> = { [K in keyof S as S[K] extends { kind: "term" } ? never : K]: Value<S[K]> } & {
  [K in keyof S as S[K] extends { kind: "term" } ? K : never]?: Value<S[K]>;
};
export type EventParams<N extends EventName> = Params<(typeof EVENTS)[N]>;
export type WireParams = Record<string, string | number>;

/** GA4's limit. A longer text could arrive cut off and look like another search, so it is not sent at all. */
export const TERM_MAX = 100;
/**
 * Words with ordinary punctuation, and numbers like those of a surah and an ayah. Nothing that an address, a
 * link, a handle, a code or a telephone number needs.
 */
export const isPlainTerm = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length <= TERM_MAX &&
  /^[\p{L}\p{Nd} .,:;!?'"()،؛؟«»…-]+$/u.test(value) &&
  !/\p{L}\.\p{L}|\p{Nd}{4}/u.test(value) &&
  (value.match(/\p{Nd}/gu)?.length ?? 0) <= 4;

/** What is sent for an event, or null unless it is exactly as the catalog says. */
export function wireParams(name: string, params: Record<string, unknown>, context: EventContext): WireParams | null {
  if (!Object.hasOwn(EVENTS, name)) return null;
  const specs: Record<string, Spec> = { ...EVENTS[name as EventName], ...CONTEXT };
  const given: Record<string, unknown> = { ...params, ...context };
  if (Object.keys(given).some((key) => !Object.hasOwn(specs, key))) return null;
  const out: WireParams = {};
  for (const [key, spec] of Object.entries(specs)) {
    const value = given[key];
    if (spec.kind === "choice") {
      if (typeof value !== "string" || !spec.values.includes(value)) return null;
      out[key] = value;
    } else if (spec.kind === "term") {
      if ((value !== undefined) !== (given.term_status === "sent")) return null;
      if (value === undefined) continue;
      if (!isPlainTerm(value)) return null;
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
  step(n, [1, 2, 11, 51, 201], ["0", "1", "2_10", "11_50", "51_200", "over_200"]);
