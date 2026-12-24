/**
 * Where the visitor's choice is kept on this device, and which of two choices is the later one. Nothing here
 * starts or stops anything.
 *
 * Every choice has a revision: the time it was made, or one more than the highest that its page has come across, if
 * the clock says less. That includes choices which do not count there. Delayed messages and what is stored are
 * compared by it. It never leaves the device. A page that cannot read the storage does not know what a refusal has to
 * be later than. No number can stand for that, see `pending` in `index.ts`.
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
/** What is stored, as far as it can be read. */
export interface Stored extends Decision {
  /** False if a refusal may be there that cannot be read. The answer is then no grant, though one may be stored. */
  readonly certain: boolean;
  /** Not even the revision can be read, so there may be any grant. */
  readonly blind: boolean;
  /** A refusal of which only the cookie tells, which does not say when. The revision is that of a grant beside it, if any. */
  readonly undated: boolean;
}
/** `seen` is the highest revision known, `time` when the visitor chose. */
export const decide = (answer: Consent, seen: number, time = Date.now()): Decision => ({ answer, revision: Math.max(time, seen + 1) });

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

export function readDecision(): Stored {
  let { answer, revision } = UNANSWERED;
  let refused = false;
  const storage = attempt(() => ({ answer, revision } = parse(localStorage.getItem(CONSENT_KEY))));
  const cookies = attempt(() => (refused = document.cookie.split("; ").includes(REFUSED)));
  const certain = storage && cookies;
  const undated = refused && answer !== "denied";
  // The cookie overrules whatever could not be overwritten beside it.
  if (refused) [answer, revision] = ["denied", Math.max(revision, 0)];
  else if (answer === "granted" && !certain) answer = null;
  return { answer, revision, certain, blind: !storage, undated };
}

/** True if the next start will find this grant. Otherwise nothing of it stays behind. */
function saveGrant(text: string): boolean {
  let found: string | null = null;
  attempt(() => localStorage.setItem(CONSENT_KEY, text));
  const readable = attempt(() => (found = localStorage.getItem(CONSENT_KEY)));
  if (found === text) {
    refusedCookie(0); // not before: until here an earlier refusal may have nothing else
    if (readDecision().answer === "granted") return true;
  }
  if (found === text || !readable) forgetDecision();
  return false;
}

/**
 * True if the next start will not find a grant. A refusal made just now does not rely on a cookie that is already there:
 * another tab, in which it was allowed again, may be removing it.
 */
function saveDenial(text: string, chosen: boolean): boolean {
  const safe = () => {
    const { answer, certain, undated } = readDecision();
    return answer === "denied" ? !(undated && chosen) : certain && answer === null;
  };
  const written = attempt(() => localStorage.setItem(CONSENT_KEY, text));
  if (safe()) return true;
  if (!written || !readDecision().blind) forgetDecision(); // what was written, but cannot be read back, may be there
  if (safe()) return true;
  refusedCookie(400 * 24 * 60 * 60);
  return readDecision().answer === "denied";
}

/** `chosen`: the visitor has just answered. A grant is only ever stored then, never to restore one. */
export const saveDecision = ({ answer, revision }: Decision, chosen = false): boolean =>
  answer === "granted" ? saveGrant(`granted:${revision}`) : saveDenial(`denied:${Math.max(revision, 0)}`, chosen);

export const forgetDecision = (): void => void attempt(() => localStorage.removeItem(CONSENT_KEY));
/** A tab that still runs an earlier version sees its answer disappear, and stops as well. */
export const forgetObsoleteAnswers = (): void => OBSOLETE.forEach((key) => attempt(() => localStorage.removeItem(key)));
