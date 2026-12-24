/**
 * Decides on the device whether a search may be reported with its text. Google forbids personal data, and
 * names search boxes as a place where people type it: names, numbers, addresses, private stories.
 *
 * There is no list of allowed words. What is held back, whatever the search found:
 *  - anything that is not plain words: links, handles, tokens, codes, long, grouped or spelled-out numbers;
 *  - the name of a secret or of an account with anything beside it: "password", "verification code";
 *  - a postal address, and what reads like a person's full name. Without a result the name may be less clear.
 * And only without a result, because the Quran has such words too: someone writing about themselves, and long texts.
 * This lowers the risk. It cannot recognise every personal text, and nothing here claims that it does.
 * It changes nothing about the search itself.
 */
import { isPlainTerm, TERM_MAX, type EventParams } from "./events.ts";

/** Marks, invisible signs, tatweel and the small letters and signs of the Uthmani script. */
const ORNAMENT = /[\p{M}\p{Cf}\p{DI}\u0640\u06dd\u06de\u06e5\u06e6\u06e9]/gu;
/** Far more than a term with all its marks. What is longer is not looked at. */
const LONGEST = 20 * TERM_MAX;
/** Every check is made on this form, or on `tidy`, which only has no capitals. The letters stay as typed. */
const clean = (typed: string): string =>
  typed
    .slice(0, LONGEST)
    .normalize("NFKC")
    .replace(ORNAMENT, "")
    .replaceAll("ٱ", "ا")
    .replace(/[٠-٩۰-۹]/g, (digit) => String(digit.charCodeAt(0) & 15))
    .replace(/\s+/g, " ") // of any kind and number
    .trim();
/** As it is sent. Spelling mistakes can still be told apart in the reports. */
export const tidy = (typed: string): string => clean(typed).toLowerCase();

/** One spelling for letters that are often confused, or typed on a Persian or Urdu keyboard. Only for the lists below. */
const fold = (word: string) => word.replace(/[أإآ]/g, "ا").replace(/[ىیے]/g, "ي").replace(/[ةہھۀ]/g, "ه").replace(/[کڪ]/g, "ك");
const list = (words: string) => new Set(words.split(/\s+/).map(fold));

/** Given names that are hardly searched as words. Alone they may be sent; with another word they may be a full name. */
const NAMES = list(`أحمد محمود حامد خالد عمر حسين حسام سعود سلمان سامي سمير طارق عامر عثمان عصام عماد عمرو فارس فهد فيصل ماجد مازن
  مصطفى نايف وليد وائل ياسر أيمن أشرف أنس بلال تامر حاتم حمزة رامي زياد شادي عمار معاذ هاني هشام إيهاب مروان بندر تركي فاطمة عائشة خديجة
  زينب سارة أميرة أمينة حنان رانيا رحاب رشا ريم ريهام سلمى سمية سميرة شيماء عبير عفاف غادة لمياء ليلى مروة منال مها نادية نجلاء نهى
  نوال هالة هبة هند ياسمين يسرا ahmed ahmad mohamed mohammed muhammad mahmoud khaled omar ali hassan hussein sara sarah fatima aisha`);
/** Given names that are also ordinary words: على, حسن الظن, جمال الخلق. They count only after another name. */
const WORDS_AND_NAMES = list(`علي حسن حمد سعيد سعد صلاح شريف سيد عادل سالم ناصر منصور كريم كمال جمال رضا طه ياسين سلطان فرح وفاء صفاء منى ندى
  أمل إيمان أسماء جميلة دعاء هدى نور نورا دينا`);
/** People the Quran speaks of. Searched with other words, but hardly two in a row without "and". */
const QURAN_NAMES = list(`محمد موسى عيسى إبراهيم إسماعيل إسحاق يعقوب يوسف هارون داود سليمان أيوب يونس نوح آدم إدريس زكريا يحيى إلياس لوط
  هود صالح شعيب مريم لقمان عمران`);
/** Someone writing about themselves, or about how to reach a person. One of these words alone says nothing. */
const PRIVATE = list(`اسمي اسمه اسمها جوالي هاتفي موبايلي تليفوني تلفوني محمولي واتساب واتس ايميل ايميلي بريدي عنواني جيميل
  ساكن ساكنة أسكن شارع عمارة شقة حسابي هويتي بطاقتي باسورد الباسورد زوجي زوجتي طليقي طليقتي خطيبي خطيبتي ابني ابنتي بنتي أختي أخي أمي أبي
  والدتي والدي جاري مديري مرضي مريض مريضة عندي عمري my name password passcode pin login email mail gmail hotmail yahoo outlook phone mobile address dot`);
const NUMBERS = list(`صفر واحد اثنان اثنين اتنين ثلاثة تلاتة أربعة خمسة ستة سبعة ثمانية تمانية تسعة
  zero one two three four five six seven eight nine`);
/** A story takes more words than a phrase someone looks for. */
const MAX_WORDS_WITHOUT_RESULT = 8;

/** Arabic words may begin with "and", "with", "for" and "the", and end with whose it is. */
const THE = "(?:[وفبكل]?(?:ال)?|لل)";
const MY = "(?:ي|ك|ه|ها|نا|كم|هم)?";
const phrase = (pattern: string) => new RegExp(` (?:${pattern})(?= )`, "u");
/** With a number this is a code, whatever kind of code it is called. */
const CODE = phrase(`${THE}(?:رمز|رموز|كود|اكواد|شفره|شيفره)${MY}|codes?|passcode`);
/** With a number in groups so are these, unless they say where something is in the Quran. */
const NUMBER = phrase(`${THE}(?:رقم|ارقام)${MY}`);
const CHECK = phrase(`${THE}(?:تحقق|مصادقه|تفعيل)|verification|authentication`);
/** Where something is in the Quran. */
const REFERENCES = "surah?|surat|ayah?|ayat|verses?|chapter|juz|hizb|page";
const REFERENCE = phrase(`${THE}(?:سوره|سور|ايه|ايات|صفحه|صفحات|جزء|حزب|ربع)|${REFERENCES}`);
/** What a secret or an account is called. Somebody who types more than this may type the secret itself. */
const SECRET = phrase(`${THE}(?:كلمه|كلمات|كلمت)${MY} ?${THE}(?:مرور|سر|سريه|دخول|عبور)${MY}
  |${THE}(?:رمز|رموز|كود|اكواد|شفره|شيفره|رقم|ارقام)${MY} ?${THE}(?:سر|سري|سريه|مرور|دخول|تحقق|تفعيل|تاكيد|مصادقه|توثيق|امان|حمايه|استرداد|تعريف
    |بطاقه|بطاقت|حساب|هويه|هويت|جواز|اقامه|اقامت|هاتف|تليفون|تلفون|جوال|موبايل|محمول|واتس|واتساب|قومي|وطني|ضريبي)${MY}
  |${THE}(?:باس ?و+رد|باس ?و+رت|بن كود|يوزر ?نيم|ايبان)${MY}
  |pass ?(?:word|code|phrase|key)s?|passwd|pwd|pin|otp|cvv2?|cvc|iban|ssn|credentials?|user ?name|token
  |(?:verification|security|access|secret|activation|confirmation|login|sms|auth|authentication|recovery|backup|reset) (?:code|key|number)
  |(?:api|private) ?key|(?:card|account|phone|mobile|passport|id) (?:number|no)|(?:secret|key) \\d+`.replace(/\n\s*/g, ""));
/** Written together with what follows, or as a header is. */
const SECRET_START = / (?:و?(?:ال)?باسو+رد|password)\p{L}| bearer \S+ $/u;

/** Hardly a word of the Quran, or in it only with "the". */
const HOUSE = "شارع|عنوان|بنايه|عماره|شقه|فيلا|بلوك|طابق|ميدان|كمبوند|كومباوند|street|avenue|ave|boulevard|blvd|lane|apartment|apt|highway|postcode";
/** Ordinary words: the way, the house, the city. */
const PLACE = "طريق|بيت|منزل|دار|برج|دور|حي|مدينه|قريه|حاره|محافظه|منطقه|قطعه|مبني";
const IN_ENGLISH = phrase(`road|rd|st|dr|drive|ln|court|ct|circle|cir|way|loop|trail|alley|place|pl|plaza|square|sq|close|crescent|terrace|grove|mews|quay
  |parkway|building|bldg|block|house|floor|flat|suite|unit|villa`.replace(/\n\s*/g, ""));
const ADDRESS = [
  phrase(`و?شارع|عنوان(?:ي|ه|ها|نا)|${THE}عنوان ${THE}(?:منزل|بيت|سكن|شقه|عمل|شركه|مكتب|بريد)${MY}|(?:home|my|mailing|postal) address`),
  phrase(`${THE}صندوق ${THE}بريد|${THE}رمز ${THE}بريدي|ص ب \\d+|p ?o box|zip ?code|(?:${HOUSE.slice(HOUSE.indexOf("street"))})`),
  phrase(`(?:${PLACE.replace("|حي", "")})(?: رقم)? \\d+|\\d+ (?:${PLACE.replace("|حي", "")})`),
];
const PLACES = new RegExp(` ${THE}(${HOUSE}|${PLACE})${MY}(?= )`, "gu");
const HOUSES = phrase(`${THE}(?:${HOUSE})${MY}`);
const PLACE_NAME = phrase(`${THE}(?:${HOUSE}|${PLACE})${MY}`);
const CONTACT = phrase(`${THE}(?:هاتف|تليفون|تلفون|جوال|موبايل|محمول|واتس|واتساب|ايميل)${MY}|e ?mail|phone|mobile|whats ?app`);
const isName = (word: string) => NAMES.has(word) || /^عبدال./.test(word);

/** The words of a text between single spaces, with a space at both ends, and one spelling for each letter. */
const plain = (term: string) =>
  ` ${fold(term).replace(/(^| )عبد (?=ال)/g, "$1عبد").split(/[^\p{L}\p{Nd}]+/u).filter(Boolean).join(" ")} `
    .replace(/(?<= )(?:\p{L} ){3,}\p{L}(?= )/gu, (spelled) => spelled.replaceAll(" ", "")); // p a s s w o r d

/** The name of a thing alone says nothing. With a number, or with other words beside it, it may. */
const names = (text: string, pattern: RegExp) => {
  const found = pattern.exec(text)?.[0].trim();
  return found !== undefined && (found !== text.trim() || /\d/.test(found));
};

/** How to reach somebody. */
function isAddress(term: string, words: string): boolean {
  const number = /\d/.test(words);
  const parts = term.split(/[,،;؛]| - /).filter((part) => /[\p{L}\d]/u.test(part));
  if (!REFERENCE.test(words)) {
    // The number of a house, a street of two words, and beside them a place: whatever their names are.
    if (parts.some((part) => /^\P{L}*\d+ \p{L}+ \p{L}/u.test(part)) && parts.some((part) => !/\d/.test(part))) return true;
    // 17 ش الكناري. But "and" is one letter too, and so are the names of three surahs.
    if (/ \d+ (?![وصقن])\p{Script=Arabic} \p{L}{2}/u.test(words)) return true;
  }
  // With a point, a number or another place this letter is a street. Otherwise it may be a piece of a word.
  const isStreet = number || PLACE_NAME.test(words) || /(?<!\p{L})ش[.:]/u.test(term) || (parts.length > 1 && parts.some((part) => /^ ?ش \p{L}{2}/u.test(part)));
  const text = isStreet ? words.replace(/ ش (?=\p{L}{2}|\d)/gu, " شارع ") : words;
  if (ADDRESS.some((pattern) => names(text, pattern))) return true;
  // An ordinary word needs its number right beside it, as above. With these it may stand anywhere.
  if (number && (IN_ENGLISH.test(text) || (HOUSES.test(text) && !REFERENCE.test(text)))) return true;
  const named = text.split(" ").some(isName);
  if ((CONTACT.test(text) && (number || named)) || (HOUSES.test(text) && named)) return true;
  const places = new Set([...text.matchAll(PLACES)].map(([, place]) => place)).size;
  return places > 2 || (places === 2 && (number || HOUSES.test(text)));
}

/** Two capitalised words with nothing but spaces, signs or initials between them. */
const CAPITALISED = /\p{Lu}\p{L}+(?:[^\p{L}\d]+\p{Lu})*[^\p{L}\d]+\p{Lu}\p{L}+/u;
/** With a capital, but no part of a name: Al-Baqarah, Al-'Asr, Aal-Imran, Ya-Sin, Ayah 5. */
const NO_NAME = new RegExp(`(?<!\\p{L})(?:(?:a?a[ln]|a[drstz]h?|el|[ty]a)-\\P{L}?|(?:${REFERENCES})(?!\\p{L}))`, "giu");

function isFullName(cased: string, text: string, found: number): boolean {
  if (CAPITALISED.test(cased.replace(NO_NAME, "")) && !/^ (?:surah?|surat|ayah?|ayat|juz|quran) /.test(text)) return true;
  // In the Quran, but also with another spelling of "son" and "daughter".
  const list = text.replace(/ عيسي (?:بن|ابن) مريم | مريم (?:بنت|ابنه|ابنت) عمران /g, " ").split(" ").filter(Boolean);
  const known = (word: string) => isName(word) || WORDS_AND_NAMES.has(word) || QURAN_NAMES.has(word);
  return list.slice(1).some((word, i) => {
    const before = list[i]!;
    // A phrase of the Quran can have two of these words side by side, but not with a name that it does not know.
    if (found > 0) return (isName(before) && known(word)) || (isName(word) && known(before));
    return (
      isName(before) || word === "بن" || word === "بنت" ||
      (isName(word) && (WORDS_AND_NAMES.has(before) || QURAN_NAMES.has(before) || before === "ابو" || before === "ام")) ||
      (QURAN_NAMES.has(word) && (QURAN_NAMES.has(before) || before === "ابو" || before === "ام")) ||
      (WORDS_AND_NAMES.has(word) && QURAN_NAMES.has(before))
    );
  });
}

function isPrivateStory(text: string): boolean {
  const list = text.trim().split(" ");
  if (list.length < 2) return false;
  return list.length > MAX_WORDS_WITHOUT_RESULT || list.some((word) => PRIVATE.has(word)) || (NUMBER.test(text) && !REFERENCE.test(text));
}

function isCode(cased: string, term: string, text: string): boolean {
  const words = term.split(" ");
  return (
    (/\d/.test(text) && CODE.test(text)) ||
    (/ \d+ \d+ /.test(text) && (NUMBER.test(text) || CHECK.test(text)) && !REFERENCE.test(text)) ||
    /\p{Ll}\p{Lu}/u.test(cased) || // capitals inside a word
    words.some((word) => /\p{L}/u.test(word) && /\p{Nd}/u.test(word)) || // letters and digits in one word
    words.some((word) => word.length > 20) ||
    words.filter((word) => NUMBERS.has(fold(word))).length > 4 || // a number read aloud
    // A surah with an ayah is two groups of digits, and no number in the Quran is above that of its last page.
    /\d+[^\p{L}\d]+\d+[^\p{L}\d]+\d/u.test(term) || (term.match(/\d+/g) ?? []).some((number) => Number(number) > 604) ||
    /[^\P{Nd}0-9]/u.test(term) || // digits of a script that is not expected here
    words.some((word) => /\p{Script=Latin}/u.test(word) && /[\p{Script=Cyrillic}\p{Script=Greek}]/u.test(word)) // look-alikes
  );
}

/** `typed` is what was searched for, `found` the number of results. */
export function searchTerm(typed: string, found: number): Pick<EventParams<"search">, "search_term" | "term_status"> {
  if (!typed.trim()) return { term_status: "no_text" };
  const cased = clean(typed);
  const term = cased.toLowerCase();
  if (typed.length > LONGEST || term.length > TERM_MAX) return { term_status: "too_long" };
  const text = plain(term);
  const safe =
    isPlainTerm(term) && !isCode(cased, term, text) && !names(text, SECRET) && !SECRET_START.test(text) &&
    !isAddress(term, text) && !isFullName(cased, text, found) && (found > 0 || !isPrivateStory(text));
  return safe ? { search_term: term, term_status: "sent" } : { term_status: "withheld" };
}
