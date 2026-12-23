/** Validation of live radio data, and how it combines with the signed catalog. No storage, no network. */
import type { RadioCatalogPackV2, RadioLiveCatalog } from "../contracts.v2.generated";
import { validRadioLiveCatalog } from "../validate.v2.generated.js";
import type { RadioState } from "./radioQueue.ts";
import type { LocalMediaCatalog, StationMediaEntry } from "./runtime.ts";

/** The catalog, or null if anything about it is wrong. A partly valid catalog is not used. */
export function parseLiveCatalog(text: string): RadioLiveCatalog | null {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (!validRadioLiveCatalog(data)) return null;
  const { stations, tags } = data as RadioLiveCatalog;
  const tagIds = new Set(tags.map((t) => t.id));
  const unique = (values: unknown[]) => new Set(values).size === values.length;
  return unique(stations.map((s) => s.id)) &&
    unique(stations.map((s) => s.slug)) &&
    tagIds.size === tags.length &&
    stations.every((s) => s.tagIds.every((id) => tagIds.has(id)))
    ? (data as RadioLiveCatalog)
    : null;
}

/**
 * What the pages show. The live catalog decides which stations exist and what they are called. The
 * signed catalog still provides categories and navigation, which the live one does not have. Bundled
 * artwork is used, also offline, for as long as the station still has the same image.
 */
export function mergeRadio(
  signed: RadioCatalogPackV2,
  media: LocalMediaCatalog,
  state: RadioState,
): { radio: RadioCatalogPackV2; media: LocalMediaCatalog } {
  const live = state.catalog?.data;
  const counted = <T extends { id: number; viewsCount: number; likesCount: number }>(s: T) => {
    const known = state.counters[s.id] ?? { views: s.viewsCount, likes: s.likesCount };
    const pending = state.pending[s.id];
    return { viewsCount: known.views + (pending?.views ?? 0), likesCount: known.likes + (pending?.likes ?? 0) };
  };
  if (!live) {
    return { radio: { ...signed, stations: signed.stations.map((s) => ({ ...s, ...counted(s) })) }, media };
  }
  const signedById = new Map(signed.stations.map((s) => [s.id, s]));
  const stations: Record<number, StationMediaEntry> = {};
  for (const s of live.stations) {
    const before = signedById.get(s.id);
    const bundled = s.image && before?.image === s.image ? media.stations[s.id] : undefined;
    stations[s.id] = {
      url: s.streamUrl ?? undefined,
      description: s.description,
      thumb: bundled?.thumb ?? s.thumbUrl ?? undefined,
      artwork: bundled?.artwork ?? s.artworkUrl ?? undefined,
    };
  }
  return {
    radio: {
      ...signed,
      stations: live.stations.map((s) => {
        // Used only when the server's counters are being held back (see saveCatalog).
        const base = signedById.get(s.id) ?? s;
        return {
          id: s.id,
          name: s.name,
          slug: s.slug,
          image: s.image,
          rank: s.rank,
          ...counted({ id: s.id, viewsCount: base.viewsCount, likesCount: base.likesCount }),
        };
      }),
      stationCategories: signed.stationCategories.filter((c) => stations[c.radioId]),
      tags: live.tags.map(({ id, name, slug }) => ({ id, name, slug })),
      stationTags: live.stations.flatMap((s) => s.tagIds.map((tagId) => ({ radioId: s.id, tagId }))),
    },
    media: { ...media, stations },
  };
}
