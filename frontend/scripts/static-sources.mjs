/**
 * What `static/` may hold. Vite copies all of it into every site, so without this check a stray file
 * could ship under a name like that of a generated one, such as `_app/immutable/x.js`, which the path
 * policy for finished sites has to allow.
 */

import fs from "node:fs";
import path from "node:path";
import { isJsonDocument } from "./v2-publication-policy.mjs";

/** The app's own assets. Adding a new kind of static file means adding it here. */
export const STATIC_ASSET_PATHS = [
  /^(?:manifest\.webmanifest|tone\.wav)$/,
  /^brand\/[\w./-]+\.(?:css|svg|png|webp|woff2|ttf|txt)$/,
];
const NEUTRAL_CORPUS_PATH = /^content\/(?:manifest|[0-9a-f]{64})\.json$/; // written by prepare.mjs

export function assertStaticSources(staticDir) {
  for (const entry of fs.readdirSync(staticDir, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue;
    const file = path.join(entry.parentPath, entry.name);
    const rel = path.relative(staticDir, file).replace(/\\/g, "/");
    const isCorpus = NEUTRAL_CORPUS_PATH.test(rel);
    if (!entry.isFile() || !(isCorpus || STATIC_ASSET_PATHS.some((re) => re.test(rel)))) {
      throw new Error(`UNEXPECTED_STATIC_FILE: 'static/${rel}' is not one of the app's own assets.`);
    }
    // Library data is JSON, whatever a file is called.
    if (!isCorpus && rel !== "manifest.webmanifest" && isJsonDocument(fs.readFileSync(file))) {
      throw new Error(`UNEXPECTED_STATIC_FILE: 'static/${rel}' holds JSON data under the name of an asset.`);
    }
  }
}
