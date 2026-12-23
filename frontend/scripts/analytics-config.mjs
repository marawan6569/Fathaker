/**
 * Whether a build has usage statistics, and where they may go.
 *
 *   FATHAKER_ANALYTICS         off (or unset)   no analytics: nothing of it is in the build
 *                              debug            kept in memory and printed in the console, never sent
 *                              staging          the separate GA4 staging property
 *                              production       the live property, for the public website only
 *   FATHAKER_ANALYTICS_TARGET  web | android    required for staging and production
 *   FATHAKER_ANALYTICS_ID      G-…              the web stream; staging only, production has a fixed one
 *   FATHAKER_ANALYTICS_ORIGIN  https://…        the only origin that may report; staging only
 *
 * An unknown, missing or contradictory setting fails the build. An app never carries a web stream: its
 * native module gets its own configuration from Gradle.
 */

/** The live property of the V1 website. Only a production website may name it. */
export const PRODUCTION_WEB_ID = "G-6NHQ4PT7XH";
export const PRODUCTION_ORIGINS = ["https://fathaker.com", "https://www.fathaker.com"];
/** The names the V1 website already uses, so that a returning visitor is not counted twice. */
const PRODUCTION_COOKIES = { prefix: "", domain: "fathaker.com" };
/** Other names and this host only: cookies of a parent domain are visible here and must be neither read nor changed. */
const STAGING_COOKIES = { prefix: "fathaker_staging", domain: "none" };

const SETTINGS = ["FATHAKER_ANALYTICS_TARGET", "FATHAKER_ANALYTICS_ID", "FATHAKER_ANALYTICS_ORIGIN"];

function reject(message) {
  throw new Error(`ANALYTICS_CONFIG_INVALID: ${message}`);
}

/** Null without analytics. `clientMode` is that of the build. */
export function analyticsConfig(env, clientMode) {
  const environment = env.FATHAKER_ANALYTICS || "off";
  const [target, id, origin] = SETTINGS.map((name) => env[name] || "");
  const unused = (...names) => {
    const set = names.find((name) => env[name]);
    if (set) reject(`${set} has no meaning with FATHAKER_ANALYTICS=${environment}${target ? ` for ${target}` : ""}.`);
  };
  if (environment === "off") {
    unused(...SETTINGS);
    return null;
  }
  if (environment === "debug") {
    unused(...SETTINGS);
    if (clientMode !== "private_development") reject("debug is for private development builds.");
    return { environment };
  }
  if (environment !== "staging" && environment !== "production") {
    reject(`FATHAKER_ANALYTICS must be off, debug, staging or production, not '${environment}'.`);
  }
  if (environment === "production" && clientMode !== "production") {
    reject("a private development build must not report to the live property.");
  }
  if (target === "android") {
    unused("FATHAKER_ANALYTICS_ID", "FATHAKER_ANALYTICS_ORIGIN");
    return { environment, target };
  }
  if (target !== "web") reject(`FATHAKER_ANALYTICS_TARGET must be web or android, not '${target}'.`);
  if (environment === "production") {
    if (id && id !== PRODUCTION_WEB_ID) reject(`the live property is ${PRODUCTION_WEB_ID}, not '${id}'.`);
    unused("FATHAKER_ANALYTICS_ORIGIN");
    return { environment, target, id: PRODUCTION_WEB_ID, origins: PRODUCTION_ORIGINS, cookies: PRODUCTION_COOKIES };
  }
  if (!/^G-[A-Z0-9]{6,12}$/.test(id)) reject("staging needs the measurement ID of its own web stream.");
  if (id === PRODUCTION_WEB_ID) reject("staging must not report to the live property.");
  let url = null;
  try {
    url = new URL(origin);
  } catch {
    /* refused below */
  }
  const loopback = url?.protocol === "http:" && ["127.0.0.1", "localhost"].includes(url.hostname);
  if (
    url?.origin !== origin ||
    !/^[a-z0-9.-]+$/.test(url.hostname) ||
    !(url.protocol === "https:" || (loopback && clientMode === "private_development"))
  ) {
    reject(`staging needs the exact https origin of its website, not '${origin}'.`);
  }
  if (/(^|\.)fathaker\.com$/.test(url.hostname)) reject(`${origin} belongs to the live website.`);
  return { environment, target, id, origins: [origin], cookies: STAGING_COOKIES };
}
