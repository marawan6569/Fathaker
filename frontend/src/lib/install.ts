import { checkReferences } from "./integrity";
import { active, activate, read, revision } from "./db";
import type { Library, Manifest } from "./contracts.generated";
import { validLibrary, validManifest } from "./validate.generated.js";

const options = {
  cache: "no-store",
  credentials: "omit",
  redirect: "error",
} as const;
async function fetchPart(path: string, signal: AbortSignal) {
  const response = await fetch("/content/" + path, { ...options, signal });
  if (!response.ok) throw Error("تعذر تنزيل المكتبة");
  return response;
}
export async function install(
  signal: AbortSignal,
  progress: (n: number, total: number) => void,
) {
  async function update() {
    const expected = await revision();
    if (await read("personal", "paused")) throw Error("التنزيل متوقف");
    const manifest: Manifest = await (
      await fetchPart("manifest.json", signal)
    ).json();
    if (!validManifest(manifest)) throw Error("إصدار غير متوافق");
    if (
      expected === manifest.sha256 &&
      (await active())?.manifest.sha256 === expected
    )
      return;
    const estimate = await navigator.storage?.estimate?.();
    if (estimate?.quota !== undefined && estimate.usage !== undefined &&
        estimate.quota - estimate.usage < manifest.bytes)
      throw new DOMException("Insufficient storage", "QuotaExceededError");
    progress(0, manifest.bytes);
    const response = await fetchPart(manifest.sha256 + ".json", signal);
    const reader = response.body!.getReader();
    const bytes = new Uint8Array(manifest.bytes);
    let offset = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (offset + value.length > bytes.length) {
        await reader.cancel();
        throw Error("حجم غير صالح");
      }
      bytes.set(value, offset);
      offset += value.length;
      progress(offset, bytes.length);
    }
    const digest = Array.from(
      new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
      (b) => b.toString(16).padStart(2, "0"),
    ).join("");
    if (offset !== manifest.bytes || digest !== manifest.sha256)
      throw Error("فشل التحقق من سلامة المحتوى");
    const library: Library = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    );
    if (!validLibrary(library) || library.verses.length !== manifest.verses)
      throw Error("محتوى غير متوافق");
    checkReferences(library);
    await activate({ manifest, library }, expected, signal);
  }
  if (navigator.locks)
    await navigator.locks.request(
      "fathaker-content-install",
      { signal },
      update,
    );
  else await update();
}
