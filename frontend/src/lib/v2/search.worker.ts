/**
 * Schema-V2 Offline Search Web Worker.
 *
 * Pins ONE immutable release snapshot from IndexedDB on load (never mixing packs across
 * concurrent background release activations) and executes full Quran searches completely offline.
 */

import type {
  MutashabihatPackV2,
  QuranCorePackV2,
  QuranScriptPackV2,
  QuranSearchPackV2,
} from "../contracts.v2.generated";
import {
  DEFAULT_V2_DB_NAME,
  getMeta,
  getPack,
  getPreparedIndexes,
  getRelease,
  inspectStoredPack,
} from "./db.ts";
import { sha256Hex, validateManifestForClient, type ClientMode } from "./integrity.ts";
import { searchV2Corpus, type SearchDatasetV2, type SearchQueryV2 } from "./search.ts";
import { canonicalJsonBytesStrict, verifyDetachedSignature } from "./signing.ts";
import { getPinnedTrustRoots } from "./trustRoots.ts";

declare const __FATHAKER_CLIENT_MODE__: string;
const WORKER_CLIENT_MODE: ClientMode =
  typeof __FATHAKER_CLIENT_MODE__ !== "undefined" && __FATHAKER_CLIENT_MODE__ === "private_development"
    ? "private_development"
    : "production";

interface WorkerSearchRequest {
  kind: "search" | "reload";
  seq: number;
  dbName?: string;
  releaseId?: string;
  query?: SearchQueryV2;
}

let cachedDataset: Promise<SearchDatasetV2> | null = null;
let cachedKey = "";
let latestSeq = 0;

async function loadDataset(dbName: string, requestedReleaseId?: string): Promise<SearchDatasetV2> {
  const releaseId = requestedReleaseId ?? (await getMeta<string>("activeReleaseId", dbName));
  if (!releaseId) {
    throw new Error("No active schema-v2 release installed in IndexedDB.");
  }
  const rel = await getRelease(releaseId, dbName);
  if (!rel) throw new Error(`Release '${releaseId}' not found in IndexedDB.`);
  if (!rel.manifestSignature) {
    throw new Error(`Release '${releaseId}' is missing its detached Ed25519 signature.`);
  }
  const canonicalManifestBytes = canonicalJsonBytesStrict(rel.manifest);
  if ((await sha256Hex(canonicalManifestBytes)) !== rel.manifestSha256) {
    throw new Error(`Stored manifest digest mismatch for release '${releaseId}'.`);
  }
  await verifyDetachedSignature(canonicalManifestBytes, rel.manifestSignature, {
    expectedTrustDomain: WORKER_CLIENT_MODE,
    expectedArtifactType: "manifest",
    expectedSubject: `releases/${releaseId}/manifest.json`,
    trustRoots: getPinnedTrustRoots(WORKER_CLIENT_MODE),
  });
  await validateManifestForClient(rel.manifest, {
    clientMode: WORKER_CLIENT_MODE,
    expectedReleaseId: releaseId,
  });

  const packById = new Map(rel.manifest.packs.map((p) => [p.id, p]));
  const load = async <T>(id: string): Promise<T> => {
    const p = packById.get(id);
    if (!p) throw new Error(`Missing pack '${id}' in release '${releaseId}'.`);
    const art = p.artifacts[0];
    if (art) {
      const status = await inspectStoredPack(
        p.packSha256,
        { packId: p.id, decodedSha256: art.decodedSha256, decodedBytes: art.decodedBytes },
        { dbName, deepVerify: true },
      );
      if (status !== "ok") {
        throw new Error(`Stored search pack '${id}' failed cryptographic integrity verification (${status}).`);
      }
    }
    const rec = await getPack(p.packSha256, dbName);
    if (!rec) throw new Error(`Missing pack '${id}' payload in IndexedDB.`);
    return rec.data as T;
  };
  const [core, hafs, search, mutashabihat, indexes] = await Promise.all([
    load<QuranCorePackV2>("quran-core"),
    load<QuranScriptPackV2>("quran-script-qpc-hafs"),
    load<QuranSearchPackV2>("quran-search"),
    load<MutashabihatPackV2>("mutashabihat"),
    getPreparedIndexes(releaseId, dbName),
  ]);
  if (!indexes) throw new Error(`Missing prepared indexes for release '${releaseId}'.`);
  return { releaseId, core, hafs, search, mutashabihat, indexes };
}

self.onmessage = async (event: MessageEvent<WorkerSearchRequest>) => {
  const msg = event.data;
  const dbName = msg.dbName ?? DEFAULT_V2_DB_NAME;

  if (msg.kind === "reload") {
    cachedDataset = null;
    cachedKey = "";
    self.postMessage({ seq: msg.seq, kind: "reloaded", ok: true });
    return;
  }

  latestSeq = msg.seq;
  try {
    const desiredKey = `${dbName}::${msg.releaseId ?? "pinned"}`;
    if (!cachedDataset || (msg.releaseId && cachedKey !== desiredKey)) {
      cachedKey = desiredKey;
      cachedDataset = loadDataset(dbName, msg.releaseId);
    }
    const dataset = await cachedDataset;
    if (msg.seq !== latestSeq) return;
    const result = searchV2Corpus(dataset, msg.query ?? {});
    const idsBuffer = Uint32Array.from(result.allNumberInCorpus);
    self.postMessage(
      {
        seq: msg.seq,
        kind: "result",
        releaseId: result.releaseId,
        algorithmVersion: result.algorithmVersion,
        profileMode: result.profileMode,
        matchMode: result.matchMode,
        total: result.total,
        offset: result.offset,
        hits: result.hits,
        ids: idsBuffer,
        elapsedMs: result.elapsedMs,
        mutashabihatStatus: result.mutashabihatStatus,
      },
      { transfer: [idsBuffer.buffer] },
    );
  } catch (err) {
    cachedDataset = null;
    cachedKey = "";
    self.postMessage({
      seq: msg.seq,
      kind: "error",
      error: err instanceof Error ? err.message : String(err),
    });
  }
};
