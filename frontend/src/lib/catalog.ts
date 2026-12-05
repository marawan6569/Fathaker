import { derived } from "svelte/store";
import type { Library } from "./contracts.generated";
import { active } from "./db";
import { state } from "./offline";

type StationMedia = {
  url?: string;
  description?: string;
  thumb?: string;
  artwork?: string;
};
type Media = {
  revision: string | null;
  audio: Record<number, string>;
  stations: Record<number, StationMedia>;
};
const empty: Media = { revision: null, audio: {}, stations: {} };
export type Verse = Library["verses"][number];
export type Station = Library["stations"][number];
export class Catalog {
  constructor(
    readonly data: Library,
    readonly media: Media,
  ) {
    this.verses = new Map(data.verses.map((v) => [v.id, v]));
    this.surahs = new Map(data.surahs.map((s) => [s.id, s.name]));
  }
  verses: Map<number, Verse>;
  surahs: Map<number, string>;
  firstAudio = new Map<number, string>();
  stationTags = new Map<number, string[]>();
  index() {
    const tagNames = new Map(this.data.tags.map((t) => [t.id, t.name]));
    for (const r of this.data.station_tags) {
      const tags = this.stationTags.get(r.object_id) ?? [];
      tags.push(tagNames.get(r.tag_id)!);
      this.stationTags.set(r.object_id, tags);
    }
    for (const link of this.data.verse_audio) {
      const url = this.media.audio[link.audio_id];
      if (url && !this.firstAudio.has(link.verse_id))
        this.firstAudio.set(link.verse_id, url);
    }
    return this;
  }
}
const version = derived(state, (s) => s.version);
export const catalog = derived<typeof version, Catalog | undefined>(
  version,
  (rev, set) => {
    let current = true;
    if (!rev) {
      set(undefined);
      return;
    }
    async function open() {
      const pack = await active();
      if (!pack || pack.manifest.sha256 !== rev) return;
      let media = empty;
      try {
        const response = await fetch("/local-media/catalog.json", {
          credentials: "omit",
        });
        if (response.ok) {
          const candidate = (await response.json()) as Media;
          if (candidate.revision === rev) media = candidate;
        }
      } catch {
        /* Reading and search also work without optional media. */
      }
      if (current) set(new Catalog(pack.library, media).index());
    }
    void open();
    return () => {
      current = false;
    };
  },
);
