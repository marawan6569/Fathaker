/**
 * Where the visitor's choice is kept on this device. Nothing here starts or stops anything.
 *
 * Storage can be full, blocked or broken. A grant only counts once it can be read back. A refusal has to
 * survive a restart even when it cannot be written, so it tries harder: it overwrites the grant, or removes it,
 * or leaves a cookie that outranks it.
 */
export type Consent = "granted" | "denied" | null;

/** Belongs to what the question names (`AnalyticsNotice.svelte`). `Analytics.java` holds the same number. */
export const CONSENT_CONTRACT = 3;
export const CONSENT_KEY = `fathaker-analytics-consent-${CONSENT_CONTRACT}`;
/** Answers to earlier questions, which named less. */
const OBSOLETE = ["fathaker-analytics-consent", "fathaker-analytics-consent-2"];
/** Only set when a refusal cannot be stored otherwise. It holds no identifier. */
const REFUSED = "fathaker-analytics-refused";

const attempt = (work: () => void): void => {
  try {
    work();
  } catch {
    /* The caller reads the result back. */
  }
};
const refusedCookie = (maxAge: number) =>
  attempt(() => {
    const secure = location.protocol === "https:" ? ";secure" : "";
    document.cookie = `${REFUSED}=1;path=/;samesite=strict;max-age=${maxAge}${secure}`;
  });

/** "unreadable" is not an answer: nothing may be sent, but the choice may still be there. */
export function readConsent(): Consent | "unreadable" {
  try {
    if (document.cookie.split("; ").includes(`${REFUSED}=1`)) return "denied";
    const value = localStorage.getItem(CONSENT_KEY);
    return value === "granted" || value === "denied" ? value : null;
  } catch {
    return "unreadable";
  }
}

/** True if the grant will be found again. Otherwise nothing of it stays behind. */
export function saveGrant(): boolean {
  attempt(() => localStorage.setItem(CONSENT_KEY, "granted"));
  refusedCookie(0);
  if (readConsent() === "granted") return true;
  attempt(() => localStorage.removeItem(CONSENT_KEY));
  return false;
}

/** True if the next start will not find a grant. */
export function saveDenial(): boolean {
  attempt(() => localStorage.setItem(CONSENT_KEY, "denied"));
  if (readConsent() === "denied") return true;
  forgetGrant();
  if (readConsent() === null) return true;
  refusedCookie(400 * 24 * 60 * 60);
  return readConsent() === "denied";
}

export const forgetGrant = (): void => attempt(() => localStorage.removeItem(CONSENT_KEY));
/** A tab that still runs an earlier version sees its answer disappear, and stops as well. */
export const forgetObsoleteAnswers = (): void => OBSOLETE.forEach((key) => attempt(() => localStorage.removeItem(key)));
