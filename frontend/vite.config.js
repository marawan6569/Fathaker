import { sveltekit } from "@sveltejs/kit/vite";
import adapter from "@sveltejs/adapter-static";
import { analyticsConfig } from "./scripts/analytics-config.mjs";

const v2ContentBase = process.env.FATHAKER_V2_CONTENT_BASE || "/content-v2";
// build-v2-product.mjs derives and checks this from FATHAKER_RADIO_API. Empty: no live radio.
const radioApiBase = process.env.FATHAKER_RADIO_API_BASE || "";
const clientMode = process.env.FATHAKER_CLIENT_MODE || "production";
// Checked here as well, so that no way of building can pass by the rules. Schema v1 never has analytics.
const analytics = process.env.FATHAKER_CONTENT_SCHEMA === "v2" ? analyticsConfig(process.env, clientMode) : null;
const connectSrc = ["self"];
for (const base of [v2ContentBase, radioApiBase]) {
  if (!/^https?:\/\//.test(base)) continue;
  try {
    const origin = new URL(base).origin;
    if (!connectSrc.includes(origin)) connectSrc.push(origin);
  } catch {
    /* Invalid URL ignored; strict 'self' remains. */
  }
}

export default {
  build: { cssTarget: "chrome91" },
  define: {
    __STATIONS__: process.env.FATHAKER_STATION_ENTRIES || "[]",
    __NAVIGATION__: process.env.FATHAKER_NAVIGATION || "[]",
    __FATHAKER_CONTENT_SCHEMA__: JSON.stringify(process.env.FATHAKER_CONTENT_SCHEMA || "v1"),
    __FATHAKER_CLIENT_MODE__: JSON.stringify(clientMode),
    __FATHAKER_V2_CHANNEL__: JSON.stringify(process.env.FATHAKER_V2_CHANNEL || "channels/public.json"),
    __FATHAKER_V2_MANIFEST__: JSON.stringify(process.env.FATHAKER_V2_MANIFEST || ""),
    __FATHAKER_V2_CONTENT_BASE__: JSON.stringify(v2ContentBase),
    __FATHAKER_V2_BUNDLED_CONTENT__: JSON.stringify(process.env.FATHAKER_BUNDLE_V2_CONTENT === "1"),
    __FATHAKER_V2_DB_NAME__: JSON.stringify(process.env.FATHAKER_V2_DB_NAME || "fathaker-product-v2"),
    __FATHAKER_V2_ASSET_CACHE__: JSON.stringify(process.env.FATHAKER_V2_ASSET_CACHE || "fathaker-product-v2-assets"),
    __FATHAKER_RADIO_API_BASE__: JSON.stringify(radioApiBase),
    __FATHAKER_ANALYTICS__: JSON.stringify(analytics),
    __FATHAKER_V2_TRUST_ROOTS__: process.env.FATHAKER_V2_TRUST_ROOTS_JSON || "undefined",
  },
  plugins: [
    sveltekit({
      adapter: adapter({
        pages: process.env.FATHAKER_BUILD_DIR ?? "build",
        // Opens stations that were added after this build, for which no page was generated.
        fallback: process.env.FATHAKER_CONTENT_SCHEMA === "v2" ? "station-shell.html" : undefined,
      }),
      version: { name: process.env.FATHAKER_APP_VERSION ?? "development" },
      serviceWorker: { register: false },
      csp: {
        mode: "hash",
        directives: {
          "default-src": ["self"],
          "script-src": ["self"],
          "style-src": ["self", "unsafe-inline"],
          "img-src": ["self", "data:", "https:"],
          "font-src": ["self", "data:"],
          "worker-src": ["self", "blob:"],
          "connect-src": connectSrc,
          "media-src": ["self", "https:", "blob:"],
          "object-src": ["none"],
          "base-uri": ["self"],
          "form-action": ["self"],
        },
      },
      prerender: {
        entries: [
          "/",
          "/radio/",
          "/verses/mushaf/",
          "/verses/search/",
          "/verses/mutashabihat/",
          "/المكتبة/",
          "/المصادر/",
          "/الخصوصية/",
        ],
        handleUnseenRoutes({ routes, message }) {
          // The neutral catalog intentionally contains zero stations.
          if (
            routes.length === 1 &&
            routes[0] === "/radio/[slug]" &&
            !JSON.parse(process.env.FATHAKER_STATION_ENTRIES || "[]").length
          )
            return;
          throw Error(message);
        },
      },
    }),
  ],
};
