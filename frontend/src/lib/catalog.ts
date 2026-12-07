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
  navigation?: Record<number,string>;
  audio: Record<number, string>;
  stations: Record<number, StationMedia>;
};
const empty: Media = { revision: null, audio: {}, stations: {} };
export type Verse = Library["verses"][number];
export type Station = Library["stations"][number];
type Link = { name: string; href: string; type: string };
declare const __NAVIGATION__: Link[];
const hosts = new Set(["github.com","www.linkedin.com","www.facebook.com","blog.marwanfazora.com","marwanfazora.com"]);
function validLink(link: Link) {
  if (["/radio/","/verses/search/","/verses/mushaf/"].includes(link.href)) return true;
  try {
    const url = new URL(link.href);
    return url.protocol === "https:" && hosts.has(url.host) && !url.username && !url.password;
  } catch { return false; }
}
export const staticNavigation = __NAVIGATION__.filter(validLink);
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
  stationCategories = new Map<number, number[]>();
  navigation: {name:string;href:string;type:string}[] = [];
  confirmed = new Set<number>();
  phraseVerses = new Set<number>();
  index() {
    const phraseText = new Map(this.data.phrases.map(p=>[p.id, this.words(p.source_verse_id,p.source_word_from,p.source_word_to)]));
    for(const o of this.data.occurrences){
      this.phraseVerses.add(o.verse_id);
      const source=phraseText.get(o.phrase_id);
      if(source && source===this.words(o.verse_id,o.word_from,o.word_to)) this.confirmed.add(o.id);
    }
    this.navigation = this.data.navigation.map(link => ({
      name: link.display_name, href: this.media.navigation?.[link.id] ?? "", type: link.link_type
    })).filter(validLink);
    for (const rel of this.data.station_categories) {
      const ids = this.stationCategories.get(rel.radio_id) ?? [];
      ids.push(rel.category_id);
      this.stationCategories.set(rel.radio_id,ids);
    }
    const tagNames = new Map(this.data.tags.map((t) => [t.id, t.name]));
    for (const r of this.data.station_tags) {
      const tags = this.stationTags.get(r.object_id) ?? [];
      tags.push(tagNames.get(r.tag_id)!);
      this.stationTags.set(r.object_id, tags);
    }
    const seen = new Set<number>();
    for (const link of this.data.verse_audio) {
      if (seen.has(link.verse_id)) continue;
      seen.add(link.verse_id);
      const url = this.media.audio[link.audio_id];
      if (url)
        this.firstAudio.set(link.verse_id, url);
    }
    return this;
  }
  private words(id:number,from:number,to:number){
    const tokens=this.verses.get(id)?.verse.split(" ");
    if(!tokens || from<1 || to<from || to>tokens.length) return;
    return tokens.slice(from-1,to).join(" ").replace(/\p{M}/gu,"");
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
