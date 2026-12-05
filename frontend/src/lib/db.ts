import type { Library, Manifest } from "./contracts.generated";

export type Active = { manifest: Manifest; library: Library };
export const dbName = "fathaker-library-v1";
export function openLibrary(): Promise<IDBDatabase> {
  const req = indexedDB.open(dbName, 1);
  req.onupgradeneeded = () => {
    req.result.createObjectStore("content");
    req.result.createObjectStore("personal");
  };
  return result(req);
}
function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
export async function read<T>(
  store: "personal" | "content",
  key: string,
): Promise<T | undefined> {
  const db = await openLibrary();
  try {
    return await result(db.transaction(store).objectStore(store).get(key));
  } finally {
    db.close();
  }
}
export async function preference(key: string, value: unknown) {
  const db = await openLibrary();
  try {
    const tx = db.transaction("personal", "readwrite", {
      durability: "strict",
    });
    tx.objectStore("personal").put(value, key);
    await complete(tx);
  } finally {
    db.close();
  }
}
function complete(tx: IDBTransaction) {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () =>
      reject(tx.error ?? Error("Installation superseded or paused"));
  });
}
export const active = () => read<Active>("content", "active");
export const revision = () => read<string>("content", "revision");

// Overlapping writers serialize on these stores even when Web Locks is unavailable.
export async function activate(
  candidate: Active,
  expected: string | undefined,
  signal: AbortSignal,
) {
  const db = await openLibrary();
  try {
    const tx = db.transaction(["content", "personal"], "readwrite", {
      durability: "strict",
    });
    const done = complete(tx);
    const content = tx.objectStore("content");
    const paused = tx.objectStore("personal").get("paused");
    const current = content.get("revision");
    current.onsuccess = () => {
      if (paused.result || signal.aborted) {
        tx.abort();
        return;
      }
      if (current.result !== expected) {
        if (current.result !== candidate.manifest.sha256) tx.abort();
        return;
      }
      content.put(candidate, "active");
      content.put(candidate.manifest.sha256, "revision");
    };
    await done;
  } finally {
    db.close();
  }
}
