/**
 * Decides on the device whether a search may be reported with its text. Google forbids personal data, and
 * names search boxes as a place where people type it: names, numbers, addresses, private stories.
 *
 * There is no list of allowed words. What is held back:
 *  - anything that is not plain words: addresses, links, handles, tokens, codes, long or spelled-out numbers;
 *  - a text without a result that reads like a person's full name, or like someone writing about themselves.
 *    With a result, these words stand in the Quran.
 * This lowers the risk. It cannot recognise every personal text, and nothing here claims that it does.
 * It changes nothing about the search itself.
 */
import { isPlainTerm, TERM_MAX, type EventParams } from "./events.ts";

/** Marks, invisible signs, tatweel and the small letters and signs of the Uthmani script. */
const ORNAMENT = /[\p{M}\p{Cf}\u0640\u06dd\u06de\u06e5\u06e6\u06e9]/gu;
/** The letters stay as typed, so that spelling mistakes can be told apart in the reports. */
export const tidy = (typed: string): string =>
  typed
    .normalize("NFKC")
    .replace(ORNAMENT, "")
    .replaceAll("ٱ", "ا")
    .replace(/[٠-٩۰-۹]/g, (digit) => String(digit.charCodeAt(0) & 15))
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

/** One spelling for letters that are often confused. Only for the lists below. */
const fold = (word: string) => word.replace(/[أإآ]/g, "ا").replaceAll("ى", "ي").replaceAll("ة", "ه");
const list = (words: string) => new Set(words.split(/\s+/).map(fold));

/** Given names that are hardly searched as words. Alone they may be sent; with another word they may be a full name. */
const NAMES = list(`أحمد محمود حامد خالد عمر حسين حسام سعود سلمان سامي سمير طارق عامر عثمان عصام عماد عمرو فارس فهد فيصل ماجد مازن
  مصطفى نايف وليد وائل ياسر أيمن أشرف أنس بلال تامر حاتم حمزة رامي زياد شادي عمار معاذ هاني هشام إيهاب مروان بندر تركي فاطمة عائشة خديجة
  زينب سارة أميرة أمينة حنان دينا رانيا رحاب رشا ريم ريهام سلمى سمية سميرة شيماء عبير عفاف غادة لمياء ليلى مروة منال مها نادية نجلاء نهى
  نورا نوال هالة هبة هند ياسمين يسرا ahmed ahmad mohamed mohammed muhammad mahmoud khaled omar ali hassan hussein sara sarah fatima aisha`);
/** Given names that are also ordinary words: على, حسن الظن, جمال الخلق. They count only after another name. */
const WORDS_AND_NAMES = list(`علي حسن حمد سعيد سعد صلاح شريف سيد عادل سالم ناصر منصور كريم كمال جمال رضا طه ياسين سلطان فرح وفاء صفاء منى ندى
  أمل إيمان أسماء جميلة دعاء هدى نور`);
/** People the Quran speaks of. Searched with other words, but hardly two in a row without "and". */
const QURAN_NAMES = list(`محمد موسى عيسى إبراهيم إسماعيل إسحاق يعقوب يوسف هارون داود سليمان أيوب يونس نوح آدم إدريس زكريا يحيى إلياس لوط
  هود صالح شعيب مريم لقمان عمران`);
/** Someone writing about themselves, or about how to reach a person. One of these words alone says nothing. */
const PRIVATE = list(`اسمي اسمه اسمها رقم رقمي رقمه جوالي هاتفي موبايلي تليفوني تلفوني محمولي واتساب واتس ايميل ايميلي بريدي عنواني جيميل
  ساكن ساكنة أسكن شارع عمارة شقة حسابي هويتي بطاقتي باسورد الباسورد زوجي زوجتي طليقي طليقتي خطيبي خطيبتي ابني ابنتي بنتي أختي أخي أمي أبي
  والدتي والدي جاري مديري مرضي مريض مريضة عندي عمري my name password passcode pin login email mail gmail hotmail yahoo outlook phone mobile address dot`);
const NUMBERS = list(`صفر واحد اثنان اثنين اتنين ثلاثة تلاتة أربعة خمسة ستة سبعة ثمانية تمانية تسعة
  zero one two three four five six seven eight nine`);
/** A story takes more words than a phrase someone looks for. */
const MAX_WORDS_WITHOUT_RESULT = 8;

const wordsOf = (term: string) =>
  fold(term).replace(/(^| )عبد (?=ال)/g, "$1عبد").split(/[^\p{L}\p{Nd}]+/u).filter(Boolean);

function looksPersonal(typed: string, term: string): boolean {
  const words = wordsOf(term);
  if (words.length < 2) return false;
  if (words.length > MAX_WORDS_WITHOUT_RESULT || words.some((word) => PRIVATE.has(word))) return true;
  if (/^\s*\p{Lu}\p{Ll}+(?: \p{Lu}\p{Ll}+)+\s*$/u.test(typed)) return true; // Jane Doe
  // In the Quran, but with another spelling of "son" and "daughter".
  if (/^(?:عيسي (?:بن|ابن) مريم|مريم (?:بنت|ابنه|ابنت) عمران)$/.test(words.join(" "))) return false;
  const name = (word: string) => NAMES.has(word) || /^عبدال./.test(word);
  return words.slice(1).some((word, i) => {
    const before = words[i]!;
    return (
      name(before) || word === "بن" || word === "بنت" ||
      (name(word) && (WORDS_AND_NAMES.has(before) || QURAN_NAMES.has(before) || before === "ابو" || before === "ام")) ||
      (QURAN_NAMES.has(word) && (QURAN_NAMES.has(before) || before === "ابو" || before === "ام")) ||
      (WORDS_AND_NAMES.has(word) && QURAN_NAMES.has(before))
    );
  });
}

function isCode(typed: string, words: string[]): boolean {
  return (
    /\p{Ll}\p{Lu}/u.test(typed) || // capitals inside a word
    words.some((word) => /\p{L}/u.test(word) && /\p{Nd}/u.test(word)) || // letters and digits in one word
    words.some((word) => word.length > 20) ||
    words.filter((word) => NUMBERS.has(fold(word))).length > 4 // a number read aloud
  );
}

/** `typed` is what was searched for, `found` the number of results. */
export function searchTerm(typed: string, found: number): Pick<EventParams<"search">, "search_term" | "term_status"> {
  if (!typed.trim()) return { term_status: "no_text" };
  const term = tidy(typed);
  if (term.length > TERM_MAX) return { term_status: "too_long" };
  const safe = isPlainTerm(term) && !isCode(typed, term.split(" ")) && (found > 0 || !looksPersonal(typed, term));
  return safe ? { search_term: term, term_status: "sent" } : { term_status: "withheld" };
}
