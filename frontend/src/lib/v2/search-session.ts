/**
 * What the search page shows, and the one answer it is waiting for.
 *
 * What is shown is one record, only ever replaced as a whole. The heading, the total, the rows and the next rows
 * therefore belong to the same search, also while another one runs or after that has failed. The form may already
 * say something else. An answer counts only if it is the awaited one: a new search, and clearing the page, give
 * up the one before.
 */
import { get, writable, type Readable } from "svelte/store";
import type { SearchQueryV2, SearchResultV2 } from "./search.ts";

export const BATCH = 12;

interface Request {
  /** Stays the same object for as long as this search is shown, so that it can be recognised. */
  readonly query: SearchQueryV2;
  readonly release: string;
  /** This many rows are shown already and stay. */
  readonly offset: number;
  readonly rows: number;
  readonly done?: (shown: ShownSearch) => void;
}
type Found = Pick<SearchResultV2, "total" | "hits" | "matchMode" | "profileMode" | "algorithmVersion">;
type Answer = { seq: number } & (({ kind: "result" } & Found) | { kind: "error"; error: string });
export type ShownSearch = Found & Pick<Request, "query" | "release"> & { readonly seq: number };
export interface SearchState {
  readonly shown?: ShownSearch;
  readonly awaited?: Request & { readonly seq: number };
  readonly failed?: Request & { readonly message: string };
}

export class SearchSession {
  readonly #state = writable<SearchState>({});
  readonly state: Readable<SearchState> = this.#state;
  readonly #createWorker: () => Worker;
  readonly #dbName: string;
  #worker: Worker | undefined;
  #workerRelease = "";
  #seq = 0;

  constructor(createWorker: () => Worker, dbName: string) {
    this.#createWorker = createWorker;
    this.#dbName = dbName;
  }

  /** Search for something else. `done` is called once its results are shown, which may never happen. */
  find(query: SearchQueryV2, release: string, rows = BATCH, done?: Request["done"]): void {
    this.#ask({ query, release, offset: 0, rows: Math.max(BATCH, rows), done });
  }

  /** The next rows of the search that is shown. Not while an answer is awaited, whichever it is. */
  more(release: string): void {
    const { shown, awaited } = get(this.#state);
    if (!shown || awaited || shown.hits.length >= shown.total) return;
    const { query, hits } = shown;
    // The rows of another release need not continue these. The list is then made again, and longer.
    if (release !== shown.release) this.#ask({ query, release, offset: 0, rows: hits.length + BATCH });
    else this.#ask({ query, release, offset: hits.length, rows: BATCH });
  }

  /** Show nothing and wait for nothing. */
  clear(): void {
    this.#state.set({});
  }

  /** What somebody who comes back to the page is to see: the latest search, but not one that failed beside another. */
  get last(): Pick<Request, "query" | "rows"> | undefined {
    const { shown, awaited, failed } = get(this.#state);
    if (awaited?.offset === 0) return awaited;
    return shown ? { query: shown.query, rows: shown.hits.length } : failed;
  }

  stop(): void {
    this.#worker?.terminate();
    this.#worker = undefined;
  }

  #ask(request: Request): void {
    const worker = this.#workerFor(request.release);
    const seq = ++this.#seq;
    const query = { ...request.query, offset: request.offset, limit: request.rows };
    worker.postMessage({ kind: "search", seq, dbName: this.#dbName, releaseId: request.release, query });
    // Only what was really asked for is waited for.
    this.#state.update(({ shown }) => ({ shown, awaited: { ...request, seq } }));
  }

  #workerFor(release: string): Worker {
    if (this.#worker && this.#workerRelease === release) return this.#worker;
    this.stop();
    const worker = this.#createWorker();
    worker.onmessage = ({ data }: MessageEvent<Answer>) => this.#answer(data);
    // It could not be loaded and will never answer. The next search tries it again.
    worker.onerror = () => {
      if (worker !== this.#worker) return;
      this.stop();
      const { awaited } = get(this.#state);
      if (awaited) this.#answer({ seq: awaited.seq, kind: "error", error: "" });
    };
    this.#workerRelease = release;
    return (this.#worker = worker);
  }

  #answer(answer: Answer): void {
    const { shown, awaited } = get(this.#state);
    if (!awaited || answer.seq !== awaited.seq) return;
    if (answer.kind === "error") {
      this.#state.set({ shown, failed: { ...awaited, message: answer.error || "تعذر تنفيذ البحث المحلي" } });
      return;
    }
    const { total, matchMode, profileMode, algorithmVersion } = answer;
    const { query, release, offset, seq, done } = awaited;
    // Whatever replaced or cleared the rows since they were asked for would have taken the place of this answer.
    const hits = offset && shown ? [...shown.hits, ...answer.hits] : answer.hits;
    const next = { query, release, seq, total, hits, matchMode, profileMode, algorithmVersion };
    this.#state.set({ shown: next });
    done?.(next);
  }
}
