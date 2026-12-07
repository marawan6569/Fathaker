// These functions also run inside the packaged Android WebView.
export const verifyPages = async (verses, interval = 0) => {
  const wait = () => new Promise((r) => requestAnimationFrame(r));
  let total = 0,
    headings = 0;
  for (let i = verses[0].page; i <= verses[verses.length - 1].page; i++) {
    if (interval) await new Promise(resolve => setTimeout(resolve, interval));
    const rows = verses.filter((v) => v.page === i);
    const input = document.querySelector("#page-input");
    input.value = i;
    input.dispatchEvent(new Event("change", { bubbles: true }));
    const started = performance.now();
    while (!document.getElementById(rows[0].verse_pk)) {
      if (performance.now() - started > 3000)
        throw Error("Navigation timeout on " + i);
      await wait();
    }
    const elements = [...document.querySelectorAll(".mushaf-verse-text")];
    if (
      elements.length !== rows.length ||
      elements.some(
        (e, j) =>
          e.id !== rows[j].verse_pk ||
          Number(e.dataset.verse) !== rows[j].id ||
          e.textContent !== rows[j].verse,
      )
    )
      throw Error("Verse mismatch on " + i);
    const banners = document.querySelectorAll(
      ".mushaf-surah-name-banner",
    ).length;
    if (banners !== rows.filter((v) => v.number_in_surah === 1).length)
      throw Error("Heading mismatch on " + i);
    total += elements.length;
    headings += banners;
  }
  return {
    pages: verses[verses.length - 1].page - verses[0].page + 1,
    verses: total,
    surahHeadings: headings,
  };
};

export const verifyQueries = async ({ url, cases }) => {
  const worker = new Worker(url, { type: "module" });
  try {
    for (const [seq, { query, ids }] of cases.entries()) {
      const result = await new Promise((resolve, reject) => {
        worker.onmessage = ({ data }) => resolve(data);
        worker.onerror = (e) => reject(Error(e.message));
        worker.postMessage({ seq, query });
      });
      if (
        result.seq !== seq ||
        result.ids.length !== ids.length ||
        result.ids.some((v, i) => v !== ids[i])
      )
        throw Error("Offline oracle " + seq);
    }
    return cases.length;
  } finally {
    worker.terminate();
  }
};
