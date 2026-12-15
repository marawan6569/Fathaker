/**
 * Schema-V2 Offline Search Web Worker.
 *
 * Pins ONE immutable release snapshot from IndexedDB on load (never mixing packs across
 * concurrent background release activations) and executes full Quran searches completely offline.
 */

import type {
  MushafLayoutPackV2,
  MutashabihatPackV2,
  QuranCorePackV2,
  QuranScriptPackV2,
  QuranSearchPackV2,
} from "../contracts.v2.generated";
import {
  buildPreparedReleaseIndexes,
  DEFAULT_V2_DB_NAME,
  getMeta,
  getRelease,
  loadVerifiedReleasePack,
} from "./db.ts";
import { sha256Hex, validateManifestForClient, type ClientMode } from "./integrity.ts";
import { searchV2Corpus, type SearchDatasetV2, type SearchQueryV2 } from "./search.ts";
import { canonicalJsonBytesStrict, verifyDetachedSignature, type TrustRootKey } from "./signing.ts";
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

export async function loadVerifiedSearchDataset(
  dbName: string,
  requestedReleaseId?: string,
  options: { clientMode?: ClientMode; trustRoots?: readonly TrustRootKey[] } = {},
): Promise<SearchDatasetV2> {
  const clientMode = options.clientMode ?? WORKER_CLIENT_MODE;
  const trustRoots = options.trustRoots ?? getPinnedTrustRoots(clientMode);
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
    expectedTrustDomain: clientMode,
    expectedArtifactType: "manifest",
    expectedSubject: `releases/${releaseId}/manifest.json`,
    trustRoots,
  });
  const verifiedManifest = await validateManifestForClient(rel.manifest, {
    clientMode,
    expectedReleaseId: releaseId,
  });

  // Single-read verification-to-use: each pack is read ONCE from IndexedDB, cryptographically
  // verified against the authenticated manifest, and consumed directly in memory with ZERO
  // unverified secondary reads.
  const [core, hafs, search, layout, mutashabihat] = await Promise.all([
    loadVerifiedReleasePack<QuranCorePackV2>(verifiedManifest, "quran-core", { dbName }),
    loadVerifiedReleasePack<QuranScriptPackV2>(verifiedManifest, "quran-script-qpc-hafs", { dbName }),
    loadVerifiedReleasePack<QuranSearchPackV2>(verifiedManifest, "quran-search", { dbName }),
    loadVerifiedReleasePack<MushafLayoutPackV2>(verifiedManifest, "mushaf-layout-1421h", { dbName }),
    loadVerifiedReleasePack<MutashabihatPackV2>(verifiedManifest, "mutashabihat", { dbName }),
  ]);
  const indexes = buildPreparedReleaseIndexes(releaseId, core, layout, mutashabihat);
  return { releaseId, core, hafs, search, mutashabihat, indexes };
}

if (typeof self !== "undefined") {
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
        cachedDataset = loadVerifiedSearchDataset(dbName, msg.releaseId);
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
}
