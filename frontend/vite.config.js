import { sveltekit } from "@sveltejs/kit/vite";
import adapter from "@sveltejs/adapter-static";

export default {
  build: { cssTarget: "chrome91" },
  define: { __STATIONS__: process.env.FATHAKER_STATION_ENTRIES || "[]", __NAVIGATION__: process.env.FATHAKER_NAVIGATION || "[]" },
  plugins: [
    sveltekit({
      adapter: adapter({ pages: process.env.FATHAKER_BUILD_DIR ?? "build" }),
      version: { name: process.env.FATHAKER_APP_VERSION ?? "development" },
      serviceWorker: { register: false },
      prerender: {
        entries: [
          "/",
          "/radio/",
          "/verses/mushaf/",
          "/verses/search/",
          "/المكتبة/",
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
