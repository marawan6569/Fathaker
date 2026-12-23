/**
 * Writes the event list of `src/lib/analytics/events.ts` into the Android app:  node scripts/android-catalog.mjs
 * A test fails if the two differ.
 */
import fs from "node:fs";
import path from "node:path";
import { CONTEXT, EVENTS } from "../src/lib/analytics/events.ts";

const FILE = path.resolve(import.meta.dirname, "../android/app/src/main/java/com/fathaker/app/AnalyticsCatalog.java");

const describe = ([key, spec]) =>
  `${key}=` +
  (spec.kind === "choice" ? spec.values.join("|")
  : spec.kind === "number" ? `#${spec.max}`
  : spec.kind === "label" ? `${spec.prefix}_#${spec.min}-${spec.max}/${spec.digits}`
  : "?");
const lines = [["*", CONTEXT], ...Object.entries(EVENTS)].map(
  ([name, specs]) => `        "${[name, ...Object.entries(specs).map(describe)].join(" ")}",`,
);

/** The Java source with the list replaced. */
export function withCatalog(source) {
  const [start, end] = ["    static final String[] EVENTS = {\n", "    };\n"];
  const from = source.indexOf(start) + start.length;
  return source.slice(0, from) + lines.join("\n") + "\n" + source.slice(source.indexOf(end, from));
}
export const readCatalog = () => fs.readFileSync(FILE, "utf8");

if (process.argv[1] === import.meta.filename) fs.writeFileSync(FILE, withCatalog(readCatalog()));
