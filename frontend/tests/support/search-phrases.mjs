/**
 * What people type into a search box besides words of the Quran, and ordinary searches that look a little like it.
 * Every name, address and code here is invented.
 */

/** These stand in the library of the browser and Android tests, so that a search can really find them. */
export const PLANTED = [
  "Zelvia Quillcrest", "zelvia quillcrest, 17 canary circle, testville, ca", "١٧ ش الكناري، الزهور، مدينة التجربة", "١٧ ش. الكناري، الزهور، مدينة التجربة",
  "رمز المصادقة ٣٤ ٥٦", "سورة يوسف، آية رقم ٤",
];

/** [what is typed, in how many ayahs of that library it is, what may be reported]. The search itself finds it in any case. */
export const TYPED = [
  ["Zelvia Quillcrest", 1], ["Zelvia  Quillcrest", 1], ["Zelvia\u00a0Quillcrest", 1], ["Zelvia \u202f\u00a0 Quillcrest", 1], ["Quillcrest, Zelvia", 0], ["Zelvia Q. Quillcrest", 0],
  ["zelvia quillcrest, 17 canary circle, testville", 1], ["17 canary circle, testville, ca", 1], ["17  canary\u00a0circle, testville", 1], ["19 canary circle, testville, ca", 0],
  ["١٧ ش الكناري، الزهور، مدينة التجربة", 1], ["١٧ ش. الكناري، الزهور، مدينة التجربة", 1], ["١٧  ش\u00a0الكناري، الزهور", 1], ["١٩ ش الكناري، الزهور", 0], ["١٩ ش. الكناري، الزهور", 0],
  ["رمز المصادقة ٣٤ ٥٦", 1], ["رمز  المصادقة\u00a0٣٤ ٥٦", 1], ["رمز المصادقة ٣٤ ٥٧", 0], ["رمز المصادقه: ۳۴-۵۷", 0],
  ["يوسف", 1, "يوسف"], ["سورة يوسف", 1, "سورة يوسف"], ["سورة  يوسف،\u00a0آية رقم ٤", 1, "سورة يوسف، آية رقم 4"], ["سورة يوسف، آية رقم ٥", 0, "سورة يوسف، آية رقم 5"], ["٢:٢٥٥", 0, "2:255"],
  ["موسى", 0, "موسى"], ["الرحمانن", 0, "الرحمانن"], ["عيسى بن مريم", 0, "عيسى بن مريم"], ["بسم  الله\u00a0الرحمن الرحيم", 0, "بسم الله الرحمن الرحيم"], ["ٱلْحَمْدُ لِلَّهِ", 0, "الحمد لله"], ["يا أيها الذين آمنوا", 0, "يا أيها الذين آمنوا"],
];
