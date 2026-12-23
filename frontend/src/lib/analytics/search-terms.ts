/**
 * The only searches of which analytics may learn the words: a short list, proposed to the owner for approval.
 *
 * What someone typed is compared here, on the device, and only the name on the left can be sent. Everything
 * else is reported as `unlisted`. Rules for a new entry, of which a test checks the first two:
 * - It stands in the verified text of the Quran.
 * - It is no first name. Where the plain word is one, only the form with the article is listed.
 * - It does not point to someone's own situation, such as illness, marriage, divorce, debt or a death.
 */

export const SEARCH_TERMS = {
  allah: ["الله"],
  rahman: ["الرحمن"],
  rahim: ["الرحيم"],
  mercy: ["الرحمة"],
  forgiveness: ["مغفرة", "المغفرة"],
  repentance: ["توبة", "التوبة"],
  patience: ["الصبر", "صبر", "الصابرين"],
  supplication: ["الدعاء"],
  remembrance: ["ذكر", "الذكر"],
  prayer: ["صلاة", "الصلاة"],
  zakah: ["زكاة", "الزكاة"],
  charity: ["صدقة", "الصدقات"],
  fasting: ["صيام", "الصيام"],
  hajj: ["الحج"],
  quran: ["قرآن", "القرآن"],
  book: ["كتاب", "الكتاب"],
  paradise: ["الجنة", "جنات", "الفردوس"],
  fire: ["نار", "النار", "جهنم"],
  resurrection: ["القيامة", "يوم القيامة"],
  hereafter: ["الآخرة"],
  worldly_life: ["الدنيا", "الحياة الدنيا"],
  reckoning: ["حساب", "الحساب"],
  balance: ["الميزان"],
  light: ["النور"],
  guidance: ["الهدى"],
  path: ["صراط", "الصراط", "الصراط المستقيم"],
  knowledge: ["علم", "العلم"],
  wisdom: ["الحكمة"],
  heart: ["قلب", "القلوب"],
  piety: ["التقوى", "المتقين"],
  faith: ["الإيمان"],
  believers: ["المؤمنين"],
  islam: ["الإسلام"],
  truth: ["الحق"],
  justice: ["عدل", "القسط"],
  righteousness: ["البر"],
  good: ["خير", "الخير"],
  provision: ["رزق", "الرزق"],
  tranquility: ["السكينة"],
  peace: ["السلام"],
  victory: ["النصر", "الفتح"],
  sky: ["السماء", "السماوات"],
  earth: ["الأرض"],
  sun: ["الشمس"],
  moon: ["القمر"],
  night: ["الليل"],
  day: ["النهار"],
  dawn: ["الفجر"],
  sea: ["البحر"],
  mountains: ["الجبال"],
  angels: ["الملائكة"],
  satan: ["الشيطان"],
  parents: ["الوالدين", "بالوالدين"],
  night_of_decree: ["ليلة القدر"],
  month_of_ramadan: ["شهر رمضان"],

  phrase_basmala: ["بسم الله الرحمن الرحيم"],
  phrase_praise: ["الحمد لله", "الحمد لله رب العالمين"],
  phrase_you_alone_we_worship: ["إياك نعبد وإياك نستعين"],
  phrase_say_he_is_one: ["قل هو الله أحد"],
  phrase_no_god_but_he: ["لا إله إلا هو"],
  phrase_throne_verse: ["الله لا إله إلا هو الحي القيوم"],
  phrase_o_believers: ["يا أيها الذين آمنوا"],
  phrase_o_people: ["يا أيها الناس"],
  phrase_with_the_patient: ["إن الله مع الصابرين"],
  phrase_with_hardship_ease: ["إن مع العسر يسرا", "فإن مع العسر يسرا"],
  phrase_increase_me_in_knowledge: ["رب زدني علما"],
  phrase_remember_me: ["فاذكروني أذكركم"],
  phrase_call_upon_me: ["ادعوني أستجب لكم"],
  phrase_god_suffices_us: ["حسبنا الله ونعم الوكيل"],
  phrase_good_in_this_world: ["ربنا آتنا في الدنيا حسنة"],
  phrase_no_soul_burdened: ["لا يكلف الله نفسا إلا وسعها"],
  phrase_forgiving_merciful: ["غفور رحيم"],
  phrase_able_to_do_all: ["على كل شيء قدير"],
  phrase_glory_to_god: ["سبحان الله"],
} as const satisfies Record<string, readonly string[]>;

export type SearchTerm = keyof typeof SEARCH_TERMS;
export const SEARCH_TERM_NAMES = Object.keys(SEARCH_TERMS) as [SearchTerm, ...SearchTerm[]];

let byText: Map<string, SearchTerm> | undefined;

/**
 * The name of a listed search, or `unlisted`. `normalize` is the search's own rule for vowel signs and spelling
 * variants. It is passed in, so that the first page of the app does not have to load the search.
 */
export function searchTerm(typed: string, normalize: (text: string) => string): SearchTerm | "unlisted" | "no_text" {
  if (!typed.trim()) return "no_text";
  byText ??= new Map(
    SEARCH_TERM_NAMES.flatMap((name) => SEARCH_TERMS[name].map((form) => [normalize(form), name] as const)),
  );
  return byText.get(normalize(typed)) ?? "unlisted";
}
