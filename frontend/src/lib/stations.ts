import { permit, track } from "./analytics";
import { android } from "./platform";
import { writable } from "svelte/store";
import { openLibrary } from "./db";
import { play } from "./playback";
import type { Catalog, Station } from "./catalog";
import {
  IS_V2_PRODUCT,
  loadV2FavoriteStations,
  toggleV2FavoriteStation,
} from "./v2/runtime";
export const favorites = writable<number[]>([]);
export async function loadFavorites(stations: Station[]) {
  if (IS_V2_PRODUCT) {
    favorites.set(await loadV2FavoriteStations(stations));
    return;
  }
  if (!stations.length) return;
  let old: unknown;
  try {
    old = JSON.parse(localStorage.getItem("fathaker_liked_radios") ?? "[]");
  } catch {
    old = [];
  }
  const slugs = new Set(Array.isArray(old) ? old : []);
  const db = await openLibrary();
  try {
    const tx = db.transaction("personal", "readwrite"),
      store = tx.objectStore("personal");
    const request = store.get("favorite-stations");
    request.onsuccess = () => {
      const ids =
        request.result ??
        stations.filter((s) => slugs.has(s.slug)).map((s) => s.id);
      if (request.result === undefined) store.put(ids, "favorite-stations");
      tx.oncomplete = () => favorites.set(ids);
    };
  } finally {
    db.close();
  }
}
export async function favorite({ id }: Station) {
  if (IS_V2_PRODUCT) {
    const since = permit();
    const ids = await toggleV2FavoriteStation(id);
    favorites.set(ids);
    track("radio_favorite", { station_id: id, change: ids.includes(id) ? "added" : "removed" }, { permit: since });
    return;
  }
  const db = await openLibrary();
  try {
    const tx = db.transaction("personal", "readwrite"),
      store = tx.objectStore("personal");
    const req = store.get("favorite-stations");
    let ids: number[] = [];
    req.onsuccess = () => {
      const old: number[] = req.result ?? [];
      ids = old.includes(id) ? old.filter((i) => i !== id) : [...old, id];
      store.put(ids, "favorite-stations");
    };
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
    favorites.set(ids);
  } finally {
    db.close();
  }
}
export const stationPath = (s: Station) =>
  "/radio/" + encodeURIComponent(s.slug) + "/";
export async function shareStation(s: Station) {
  const native = android();
  const url = new URL(stationPath(s), native ? "https://fathaker.com" : location.origin).href;
  try {
    if (native) await native.Plugins.FathakerDevice.share({url});
    else if (navigator.share) await navigator.share({ title: s.name, url });
    else {
      await navigator.clipboard.writeText(url);
      return "تم نسخ الرابط";
    }
  } catch (e) {
    if (!(e instanceof DOMException && e.name === "AbortError"))
      return "تعذرت مشاركة الرابط";
  }
  return "";
}
export function tune(book: Catalog, station: Station) {
  const url = book.media.stations[station.id]?.url;
  play([{mode:"live",artwork:book.media.stations[station.id]?.thumb,key: "radio-" + station.id, title: station.name, url }]);
}
