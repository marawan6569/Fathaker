/**
 * Where the visitor's choice is kept on this device, and which of two choices is the later one. Nothing here
 * starts or stops anything.
 *
 * Every choice has a revision: the time it was made, or one more than the latest known if the clock says less.
 * Tabs, delayed messages and repeated attempts to store are all compared by it. It never leaves the device.
 *
 * Storage can be full, blocked or broken. A grant only counts once it can be read back. A refusal has to
 * survive a restart even when it cannot be written, so it tries harder: it overwrites the grant, or removes it,
 * or leaves a cookie that outranks it.
 */
export type Consent = "granted" | "denied" | null;
export interface Decision {
  readonly answer: Consent;
  readonly revision: number;
}

/** Belongs to what the question names (`AnalyticsNotice.svelte`). `Analytics.java` holds the same number. */
export const CONSENT_CONTRACT = 3;
export const CONSENT_KEY = `fathaker-analytics-consent-${CONSENT_CONTRACT}`;
/** Answers to earlier questions, which named less. */
const OBSOLETE = ["fathaker-analytics-consent", "fathaker-analytics-consent-2"];
/** Only set when a refusal cannot be stored otherwise. The website's server sees it, so it holds nothing but this. */
const REFUSED = "fathaker-analytics-refused=1";

export const UNANSWERED: Decision = { answer: null, revision: -1 };
export const decide = (answer: Consent, latest: Decision): Decision => ({
  answer,
  revision: Math.max(Date.now(), latest.revision + 1),
});
/** Two choices of the same moment: the refusal counts. */
export const supersedes = (a: Decision, b: Decision): boolean =>
  a.revision > b.revision || (a.revision === b.revision && a.answer === "denied" && b.answer !== "denied");

/** Without a revision it was stored by an earlier version, and anything later replaces it. */
const parse = (text: string | null): Decision => {
  const [, answer, revision = "0"] = /^(granted|denied)(?::(\d{1,15}))?$/.exec(text ?? "") ?? [];
  return answer ? { answer: answer as Consent, revision: Number(revision) } : UNANSWERED;
};
/** False if it threw. */
function attempt(work: () => void): boolean {
  try {
    work();
    return true;
  } catch {
    return false;
  }
}
const refusedCookie = (maxAge: number) =>
  attempt(() => {
    const secure = location.protocol === "https:" ? ";secure" : "";
    document.cookie = `${REFUSED};path=/;samesite=strict;max-age=${maxAge}${secure}`;
  });

/** "unreadable" is not an answer: nothing may be sent, but the choice may still be there. */
export function readDecision(): Decision | "unreadable" {
  let kept = UNANSWERED;
  let refused = false;
  const storage = attempt(() => (kept = parse(localStorage.getItem(CONSENT_KEY))));
  const cookies = attempt(() => (refused = document.cookie.split("; ").includes(REFUSED)));
  // The cookie overrules whatever could not be overwritten beside it.
  if (refused) return { answer: "denied", revision: Math.max(kept.revision, 0) };
  return (storage && cookies) || kept.answer === "denied" ? kept : "unreadable";
}

/** True if the next start will find this grant. Otherwise nothing of it stays behind. */
function saveGrant(text: string): boolean {
  let found: string | null = null;
  attempt(() => localStorage.setItem(CONSENT_KEY, text));
  const readable = attempt(() => (found = localStorage.getItem(CONSENT_KEY)));
  if (found === text) {
    refusedCookie(0); // not before: until here an earlier refusal may have nothing else
    const kept = readDecision();
    if (kept !== "unreadable" && kept.answer === "granted") return true;
  }
  if (found === text || !readable) forgetDecision();
  return false;
}

/** True if the next start will not find a grant. */
function saveDenial(text: string): boolean {
  const safe = () => {
    const kept = readDecision();
    return kept !== "unreadable" && kept.answer !== "granted";
  };
  attempt(() => localStorage.setItem(CONSENT_KEY, text));
  if (safe()) return true;
  forgetDecision();
  if (safe()) return true;
  refusedCookie(400 * 24 * 60 * 60);
  return safe();
}

/** Whoever calls this knows of no later choice. */
export const saveDecision = ({ answer, revision }: Decision): boolean =>
  (answer === "granted" ? saveGrant : saveDenial)(`${answer}:${revision}`);

export const forgetDecision = (): void => void attempt(() => localStorage.removeItem(CONSENT_KEY));
/** A tab that still runs an earlier version sees its answer disappear, and stops as well. */
export const forgetObsoleteAnswers = (): void => OBSOLETE.forEach((key) => attempt(() => localStorage.removeItem(key)));
