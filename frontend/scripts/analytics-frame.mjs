/**
 * The hidden page in which the website runs Google's tag. `src/lib/analytics/web.ts` says why it exists and
 * opens it, only after the visitor has agreed.
 *
 * It is the only page that may contact Google, so the policy of all other pages does not change. The host
 * must allow it to be framed by the site itself (`X-Frame-Options: SAMEORIGIN` for this one address).
 */

export const FRAME_PATHS = ["analytics/frame.html", "analytics/frame.js"];
export const usesFrame = (config) => config?.target === "web";

// The hosts of https://developers.google.com/tag-platform/security/guides/csp for Analytics without
// advertising. Google picks a regional collection host, which is why it documents its subdomains.
const TAG = "https://www.googletagmanager.com";
const COLLECT = "https://*.google-analytics.com https://*.analytics.google.com";
const POLICY = [
  "default-src 'none'",
  `script-src 'self' ${TAG}`,
  `connect-src ${TAG} ${COLLECT}`,
  `img-src ${TAG} ${COLLECT}`,
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

const HTML = `<!doctype html><html lang="ar"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${POLICY}"><meta name="referrer" content="no-referrer"><meta name="robots" content="noindex"><title>Fathaker</title><script src="/analytics/frame.js"></script></head><body></body></html>\n`;

/** Kept as text: it runs in the frame, not in the build. `config` is replaced by the build's configuration. */
function frame(config) {
  const failed = () => window.frameElement?.dispatchEvent(new Event("analytics-failed"));
  // Opened by itself or from another origin, this page does nothing.
  if (window.parent === window || !config.origins.includes(location.origin)) return;
  document.documentElement.style.height = "100000px"; // see web.ts: this page is never at its end

  const layer = (window.dataLayer = []);
  function gtag() {
    layer.push(arguments);
  }
  let ready = false;
  let stopped = false;
  let early = 0;

  gtag("consent", "default", { analytics_storage: "granted", ad_storage: "denied", ad_user_data: "denied", ad_personalization: "denied" });
  gtag("js", new Date());
  gtag("set", {
    page_location: `${location.origin}/`,
    page_referrer: "",
    page_title: "Fathaker",
    allow_google_signals: false,
    allow_ad_personalization_signals: false,
  });
  gtag("config", config.id, {
    send_page_view: false,
    ignore_referrer: true,
    cookie_expires: 395 * 24 * 60 * 60,
    // A staging site below fathaker.com must not share the visitor ID of the live site.
    ...(config.environment === "staging" ? { cookie_domain: "none", debug_mode: true } : {}),
  });

  window.fathakerAnalytics = {
    send(name, params) {
      if (stopped || (!ready && ++early > 50)) return;
      if (name !== "page_view") return gtag("event", name, params);
      const { route, ...rest } = params;
      // The title is the name of the Android screen, so that GA4 shows both platforms in one row.
      const page = { page_location: location.origin + route, page_title: route, page_referrer: "" };
      gtag("set", page);
      gtag("event", name, { ...rest, ...page });
    },
    stop() {
      stopped = true;
      window[`ga-disable-${config.id}`] = true;
      layer.length = 0;
    },
  };

  const tag = document.createElement("script");
  tag.async = true;
  tag.src = `https://www.googletagmanager.com/gtag/js?id=${config.id}`;
  tag.onload = () => (ready = true);
  tag.onerror = failed;
  document.head.append(tag);
}

/** The files of the frame, by their path in the site. None unless the website reports to GA4. */
export function frameFiles(config) {
  if (!usesFrame(config)) return {};
  return { [FRAME_PATHS[0]]: HTML, [FRAME_PATHS[1]]: `(${frame})(${JSON.stringify(config)});\n` };
}
