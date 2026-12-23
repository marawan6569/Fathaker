/**
 * Where a build finds the live radio API (`/radio/api/…`).
 *
 *   off (or unset)        no live radio: the signed catalog only, and nothing is recorded or sent
 *   same-origin           the website and Django share one origin
 *   https://host[:port]   another origin, as the packaged Android app needs
 *
 * Plain http is accepted for a loopback server in private development only.
 */
export function radioApiBase(value, clientMode) {
  if (!value || value === "off") return "";
  if (value === "same-origin") return "/radio/api/";
  let url = null;
  try {
    url = new URL(value);
  } catch {
    /* refused below */
  }
  const loopback = url?.protocol === "http:" && ["127.0.0.1", "localhost"].includes(url.hostname);
  // The host check matters: `https://*` is a valid URL, and the origin becomes part of the page's CSP.
  if (url?.origin !== value || !/^[a-z0-9.-]+$/.test(url.hostname) || !(url.protocol === "https:" || (loopback && clientMode === "private_development"))) {
    throw new Error(
      `RADIO_API_INVALID: FATHAKER_RADIO_API must be off, same-origin or an exact https origin, not '${value}'.`,
    );
  }
  return `${url.origin}/radio/api/`;
}
