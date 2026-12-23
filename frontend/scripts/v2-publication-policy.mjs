/**
 * Publication rules a signed schema-v2 release must satisfy before it is packaged.
 *
 * The accepted states live in `shared/contracts/v2/publication-policy.json`. The backend tests
 * assert that file against the models and against a release written by the real publisher, so this
 * module never keeps its own copy of the policy. Everything here is read from the records
 * themselves. Summary fields are only compared with what the records add up to.
 */

import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

export const PUBLICATION_POLICY = Object.freeze(
  JSON.parse(
    fs.readFileSync(
      path.resolve(import.meta.dirname, "../../shared/contracts/v2/publication-policy.json"),
      "utf8",
    ),
  ),
);

const CLEARED_RIGHTS = new Set(PUBLICATION_POLICY.clearedRightsStatuses);
const APPROVAL_SOURCES = new Set(PUBLICATION_POLICY.approvedProvenanceSources);
const APPROVED = PUBLICATION_POLICY.approvedReviewStatus;
const REAL_RESTRICTED_PROVIDER_RE = /(?:qul|kfgqpc|tarteel|quran\.com|digital[ _-]?khatt)/i;

function reject(code, message) {
  throw new Error(`${code}: ${message}`);
}

/** True for a JSON object or array, whatever the file is called. */
export function isJsonDocument(bytes) {
  try {
    const parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    return parsed !== null && typeof parsed === "object";
  } catch {
    return false;
  }
}

/** A cached binary asset is never schema-checked by a client, so JSON must not travel as one. */
export function assertBinaryAsset(packId, artifact, bytes) {
  if (isJsonDocument(bytes)) {
    reject("CACHE_ASSET_CONTAINS_JSON", `Artifact '${artifact.path}' in cache-assets pack '${packId}' is JSON.`);
  }
}

/** Pack identity checks that apply in both modes. */
export function assertPackIdentity(manifest, pack, decoded) {
  if (decoded.packId !== pack.id) {
    reject("PACK_ID_MISMATCH", `Pack '${pack.id}' artifact declares packId='${decoded.packId}'.`);
  }
  if ("releaseId" in decoded && decoded.releaseId !== manifest.releaseId) {
    reject(
      "PACK_RELEASE_ID_MISMATCH",
      `Pack '${pack.id}' declares releaseId='${decoded.releaseId}' != manifest '${manifest.releaseId}'.`,
    );
  }
  const corpusCode = decoded.corpusCode ?? decoded.corpus?.code;
  if (corpusCode !== undefined && corpusCode !== manifest.corpusCode) {
    reject(
      "PACK_CORPUS_MISMATCH",
      `Pack '${pack.id}' declares corpus '${corpusCode}' != manifest '${manifest.corpusCode}'.`,
    );
  }
}

function assertMutashabihat(manifest, pack, canonicalJson, production) {
  const occurrenceCount = pack.phrases.reduce((sum, phrase) => sum + phrase.occs.length, 0);
  const digest = createHash("sha256").update(canonicalJson(pack.phrases)).digest("hex");
  if (
    pack.datasetStatus !== manifest.mutashabihatStatus ||
    pack.containsPrivatePreviewData !== manifest.containsPrivatePreviewData
  ) {
    reject(
      "MUTASHABIHAT_STATUS_MISMATCH",
      `Pack status '${pack.datasetStatus}' (private=${pack.containsPrivatePreviewData}) != manifest '${manifest.mutashabihatStatus}' (private=${manifest.containsPrivatePreviewData}).`,
    );
  }
  if (pack.includedPhraseCount !== pack.phrases.length || pack.includedOccurrenceCount !== occurrenceCount) {
    reject(
      "MUTASHABIHAT_TOTALS_MISMATCH",
      `Declared ${pack.includedPhraseCount} phrases / ${pack.includedOccurrenceCount} occurrences, found ${pack.phrases.length} / ${occurrenceCount}.`,
    );
  }
  if (pack.relationshipSha256 !== digest) {
    reject("MUTASHABIHAT_DIGEST_MISMATCH", "relationshipSha256 does not match the phrase records.");
  }
  if (!production) return;

  if (pack.visibility !== "public_eligible" || pack.containsPrivatePreviewData) {
    reject(
      "INELIGIBLE_MUTASHABIHAT_PACK",
      `Production refused visibility='${pack.visibility}' containsPrivatePreviewData=${pack.containsPrivatePreviewData}.`,
    );
  }
  const expectedStatus = pack.phrases.length > 0 ? "approved_complete" : "empty_pending_scholarly_approval";
  if (pack.datasetStatus !== expectedStatus || pack.quarantined.length > 0) {
    reject(
      "CONTRADICTORY_MUTASHABIHAT_PACK",
      `Status '${pack.datasetStatus}' does not fit ${pack.phrases.length} phrases and ${pack.quarantined.length} quarantined entries.`,
    );
  }

  const phraseIds = new Set();
  const occurrenceIds = new Set();
  for (const phrase of pack.phrases) {
    if (phraseIds.has(phrase.id)) reject("DUPLICATE_MUTASHABIHAT_RECORD", `Phrase ${phrase.id} appears twice.`);
    phraseIds.add(phrase.id);
    if (
      phrase.status !== APPROVED ||
      !phrase.isApproved ||
      !APPROVAL_SOURCES.has(phrase.approval) ||
      !phrase.srcValid ||
      phrase.srcBlocked
    ) {
      reject(
        "UNAPPROVED_MUTASHABIHAT_PHRASE",
        `Phrase ${phrase.id} has status='${phrase.status}' approval='${phrase.approval}' isApproved=${phrase.isApproved} srcValid=${phrase.srcValid} srcBlocked=${phrase.srcBlocked}.`,
      );
    }
    if (phrase.occs.length < PUBLICATION_POLICY.minimumPhraseOccurrences) {
      reject("INSUFFICIENT_MUTASHABIHAT_OCCURRENCES", `Phrase ${phrase.id} has ${phrase.occs.length} occurrence(s).`);
    }
    const ranges = new Set();
    for (const [occId, ayah, wordFrom, wordTo, startToken, endToken, status, approval] of phrase.occs) {
      if (status !== APPROVED || !APPROVAL_SOURCES.has(approval)) {
        reject(
          "UNAPPROVED_MUTASHABIHAT_OCCURRENCE",
          `Occurrence '${occId}' of phrase ${phrase.id} has status='${status}' approval='${approval}'.`,
        );
      }
      if (startToken === null || endToken === null || startToken > endToken || wordFrom > wordTo) {
        reject("INVALID_MUTASHABIHAT_OCCURRENCE", `Occurrence '${occId}' of phrase ${phrase.id} has no valid token range.`);
      }
      const range = `${ayah}:${wordFrom}-${wordTo}`;
      if (occurrenceIds.has(occId) || ranges.has(range)) {
        reject("DUPLICATE_MUTASHABIHAT_RECORD", `Occurrence '${occId}' of phrase ${phrase.id} is a duplicate.`);
      }
      occurrenceIds.add(occId);
      ranges.add(range);
    }
  }
  if (pack.approvedPhraseCount !== pack.phrases.length || pack.approvedOccurrenceCount !== occurrenceCount) {
    reject(
      "MUTASHABIHAT_TOTALS_MISMATCH",
      `Declared ${pack.approvedPhraseCount} approved phrases / ${pack.approvedOccurrenceCount} approved occurrences, found ${pack.phrases.length} / ${occurrenceCount}.`,
    );
  }
}

function assertRights(manifest, attribution, production, syntheticPackagingTest) {
  const resources = new Map();
  for (const res of attribution.resources) {
    if (resources.has(res.id)) reject("DUPLICATE_ATTRIBUTION_ID", `Duplicate resource id '${res.id}'.`);
    resources.set(res.id, res);
    if (!production) continue;
    if (syntheticPackagingTest) {
      const realProvider = REAL_RESTRICTED_PROVIDER_RE.test(`${res.provider} ${res.id}`);
      if (realProvider || (!res.isFirstParty && !/^synthetic\b/i.test(res.provider))) {
        reject(
          "SYNTHETIC_TEST_GUARD",
          `Refusing non-synthetic resource '${res.id}' (provider='${res.provider}') under synthetic test trust roots.`,
        );
      }
    }
    // The publisher refuses a public release unless every pinned source is cleared, whether or not
    // an artifact cites it.
    if (!res.distributionEligible) {
      reject(
        "INELIGIBLE_RIGHTS_SOURCE",
        `Resource '${res.id}' has distributionEligible=false (rightsStatus='${res.rightsStatus}').`,
      );
    }
    if (!CLEARED_RIGHTS.has(res.rightsStatus)) {
      reject(
        "CONTRADICTORY_RIGHTS_METADATA",
        `Resource '${res.id}' declares distributionEligible=true with rightsStatus='${res.rightsStatus}'.`,
      );
    }
    if (!res.licenseName.trim() || !res.requiredAttribution.trim() || !res.originalAuthors.trim()) {
      reject("INCOMPLETE_ATTRIBUTION", `Resource '${res.id}' lacks licence, author or attribution text.`);
    }
    if (!res.isFirstParty && (!res.officialUrl.trim() || !res.licenseUrl.trim())) {
      reject("INCOMPLETE_ATTRIBUTION_URLS", `Third-party resource '${res.id}' lacks officialUrl or licenseUrl.`);
    }
  }
  for (const pack of manifest.packs) {
    for (const art of pack.artifacts) {
      for (const ref of art.attributionRefs) {
        if (!resources.has(ref)) {
          reject("MISSING_ATTRIBUTION_REF", `Artifact '${art.path}' cites unknown resource '${ref}'.`);
        }
      }
    }
  }
  return resources;
}

/**
 * Check a complete, already authenticated release. `packs` maps pack ID to its decoded JSON.
 */
export function assertPublicationPolicy(manifest, packs, { production, syntheticPackagingTest, canonicalJson }) {
  const present = new Set(manifest.packs.map((pack) => pack.id));
  for (const id of Object.keys(PUBLICATION_POLICY.corePacks)) {
    if (!present.has(id)) reject("MISSING_CORE_PACK", `Release '${manifest.releaseId}' has no '${id}' pack.`);
  }
  const resources = assertRights(manifest, packs.get("source-attribution"), production, syntheticPackagingTest);
  const mutashabihat = packs.get("mutashabihat");
  assertMutashabihat(manifest, mutashabihat, canonicalJson, production);
  if (!production) return;

  if (mutashabihat.phrases.length > 0) {
    const refs = manifest.packs.find((pack) => pack.id === "mutashabihat").artifacts[0].attributionRefs;
    if (!refs.some((ref) => resources.get(ref).resourceKind === "mutashabihat")) {
      reject("MISSING_MUTASHABIHAT_PROVENANCE", "Approved phrases do not cite a mutashabihat source.");
    }
  }
  for (const profile of packs.get("render-profiles").profiles) {
    if (!profile.distributionEligible || profile.isPrivateResearchOnly) {
      reject("INELIGIBLE_RENDER_PROFILE", `Render profile '${profile.code}' is not distribution eligible.`);
    }
  }
}
